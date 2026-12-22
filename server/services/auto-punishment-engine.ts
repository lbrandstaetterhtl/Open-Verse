import { db } from "../db";
import { users, bans, autoPunishmentRules, autoPunishmentExecutions, anomalyEvents, activityLogs } from "@shared/schema";
import { eq, and, gte, count, isNull, inArray, or, gt } from "drizzle-orm";
import { notificationService } from "./notification-service";
import { apLogger } from "../logger/service-loggers";
import { logger } from "../logger";
import { isStaffUser } from "../middleware/auth";
import { withKeyedLock } from "../security/keyed-lock";
import { parseJsonObject, sourceKeyOf } from "../security/anomaly-subject";

export interface AnomalyContext {
  id?: number;
  userId?: number | null;
  anomalyType: string;
  severity: string;
  evidence: Record<string, unknown>;
  ipAddress?: string | null;
  deviceFingerprint?: string | null;
}

/**
 * Who a rule acts on (SEC-001): an account for anomalies about what the account did itself, or the source
 * (address / device) for anomalies anyone can trigger about any account (failed logins). Account actions are
 * never applied to source anomalies, so a third party cannot get an account punished.
 */
type Subject =
  | { kind: "account"; key: string; userId: number }
  | { kind: "source"; key: string; ip?: string; deviceId?: string };

const ACCOUNT_ACTIONS = new Set(["warn", "freeze", "shadow_ban", "temp_ban", "permanent_ban"]);
const SOURCE_ACTIONS = new Set(["ip_ban", "hardware_ban"]);

// Anomaly severities, and the rule thresholds the schema allows (low/medium/high/critical) on the same scale
// (SEC-046: low/medium used to fall back to "warning").
const ANOMALY_SEVERITY: Record<string, number> = { debug: 0, info: 1, warning: 2, high: 3, critical: 4 };
const RULE_THRESHOLD: Record<string, number> = { low: 1, info: 1, medium: 2, warning: 2, high: 3, critical: 4 };
// An address a staff account signed in from within this time is never banned automatically.
const STAFF_ADDRESS_MEMORY_MS = 30 * 24 * 3600 * 1000;
// Upper bound for rows scanned when matching source anomalies / executions by their stored source key
const MAX_SOURCE_ROWS = 2000;

function subjectOf(anomaly: AnomalyContext): Subject | null {
  if (anomaly.userId) return { kind: "account", key: `user:${anomaly.userId}`, userId: anomaly.userId };
  const key = sourceKeyOf({ ip: anomaly.ipAddress, deviceId: anomaly.deviceFingerprint });
  if (!key) return null;
  return { kind: "source", key, ip: anomaly.ipAddress ?? undefined, deviceId: anomaly.deviceFingerprint ?? undefined };
}

const userIdOf = (subject: Subject) => (subject.kind === "account" ? subject.userId : undefined);

class AutoPunishmentEngine {
  // Punishes only when explicitly switched on (AUTO_PUNISHMENT_DRY_RUN=false, as documented in .env.example and
  // DEPLOYMENT.md); a missing variable means "only log" (SEC-001).
  private readonly DRY_RUN = process.env.AUTO_PUNISHMENT_DRY_RUN !== 'false';
  private readonly WHITELIST = (process.env.AUTO_PUNISHMENT_WHITELIST || '').split(',').map(Number).filter(n => !isNaN(n));

  async evaluate(anomaly: AnomalyContext): Promise<void> {
    const subject = subjectOf(anomaly);
    if (!subject) return;

    try {
      if (subject.kind === "account") {
        // APE-FIX [BUG-012]: Whitelist protection
        if (this.WHITELIST.includes(subject.userId)) {
          apLogger.ruleEvaluated('WHITELIST', subject.userId, 'skip', 'User is whitelisted');
          return;
        }
        // Staff accounts (admins, owners) are never punished automatically, whatever a rule says (SEC-001):
        // the anomaly stays open for a human to look at.
        if (await this.isStaffAccount(subject.userId)) {
          apLogger.ruleEvaluated('STAFF', subject.userId, 'skip', 'Staff accounts are never punished automatically');
          return;
        }
      }

      const rules = await db.select()
        .from(autoPunishmentRules)
        .where(and(
          eq(autoPunishmentRules.anomalyType, anomaly.anomalyType),
          eq(autoPunishmentRules.isActive, 1)
        ))
        .execute();

      for (const rule of rules) {
        await this.evaluateRule(rule, anomaly, subject);
      }
    } catch (error) {
      logger.error('security', 'AutoPunishment evaluation failed', error, { anomalyType: anomaly.anomalyType, subject: subject.key });
    }
  }

  private async isStaffAccount(userId: number): Promise<boolean> {
    const [user] = await db.select({ role: users.role, isAdmin: users.isAdmin }).from(users).where(eq(users.id, userId)).limit(1);
    return !!user && (isStaffUser(user) || user.isAdmin === 1);
  }

  /** Whether a staff account signed in from this address recently (shared office/NAT address of an admin). */
  private async isStaffAddress(ip: string): Promise<boolean> {
    const rows = await db.select({ id: activityLogs.id })
      .from(activityLogs)
      .innerJoin(users, eq(users.id, activityLogs.userId))
      .where(and(
        eq(activityLogs.action, 'auth.login'),
        eq(activityLogs.status, 'success'),
        eq(activityLogs.ipAddress, ip),
        gte(activityLogs.createdAt, new Date(Date.now() - STAFF_ADDRESS_MEMORY_MS)),
        or(inArray(users.role, ['admin', 'owner']), eq(users.isAdmin, 1))
      ))
      .limit(1);
    return rows.length > 0;
  }

  private async evaluateRule(
    rule: typeof autoPunishmentRules.$inferSelect,
    anomaly: AnomalyContext,
    subject: Subject
  ): Promise<void> {
    const userId = userIdOf(subject);

    const anomalySeverity = ANOMALY_SEVERITY[anomaly.severity] ?? 0;
    const thresholdSeverity = RULE_THRESHOLD[rule.severityThreshold];
    if (thresholdSeverity === undefined) {
      apLogger.ruleEvaluated(rule.name, userId, 'skip', `Unknown severity threshold ${rule.severityThreshold}`);
      return;
    }

    if (anomalySeverity < thresholdSeverity) {
      apLogger.ruleEvaluated(rule.name, userId, 'skip', `Severity ${anomaly.severity} < ${rule.severityThreshold}`);
      return;
    }

    // Cooldown check, escalation count and execution run one after another per (rule, subject): parallel
    // anomalies cannot all pass the cooldown before the first execution is recorded (SEC-001).
    await withKeyedLock(`rule|${rule.id}|${subject.key}`, async () => {
      // APE-FIX [BUG-011]: Robust Cooldown Check
      if (await this.inCooldown(rule, subject)) {
        apLogger.ruleEvaluated(rule.name, userId, 'skip', 'Cooldown active');
        return;
      }

      // APE-FIX [BUG-007]: Escalation Safety Puffer
      if (rule.escalateAfterCount && rule.escalateAfterCount > 1) {
        const recentAnomalies = await this.countAnomalies(anomaly.anomalyType, subject, rule.escalationWindowHours ?? 24);
        if (recentAnomalies < rule.escalateAfterCount) {
          apLogger.ruleEvaluated(rule.name, userId, 'skip', `Only ${recentAnomalies}/${rule.escalateAfterCount} anomalies in window`);
          return;
        }
      }

      // APE-FIX [DRY-001]: Dry-Run Mode
      if (this.DRY_RUN) {
        apLogger.dryRun(rule.name, rule.action, userId);
        return;
      }

      // An action that cannot be carried out for this anomaly is booked as a failure with a fixed code (and
      // the anomaly stays open), never as a success (SEC-046).
      const blocked = await this.blockedReason(rule.action, subject);
      if (blocked) {
        apLogger.ruleEvaluated(rule.name, userId, 'skip', `Not executed: ${blocked}`);
        await this.recordExecution(rule, anomaly, subject, { success: false, errorMessage: blocked });
        return;
      }

      // APE-FIX [MAT-001]: Account Maturity Check
      if (subject.kind === "account" && ['freeze', 'temp_ban', 'permanent_ban'].includes(rule.action)) {
        const isMature = await this.isAccountMatureEnough(subject.userId);
        if (!isMature) {
          apLogger.ruleEvaluated(rule.name, userId, 'skip', 'Account too new (<24h), downgrading to warn');
          await this.executeAction({ ...rule, action: 'warn', actionReason: `[MATURITY-DOWNGRADE] ${rule.actionReason}` }, anomaly, subject);
          return;
        }
      }

      apLogger.ruleEvaluated(rule.name, userId, 'execute', `Action: ${rule.action}`);
      await this.executeAction(rule, anomaly, subject);
    });
  }

  /**
   * Why an action cannot run for this subject: account actions need an account (SEC-001: never applied to
   * source anomalies), ip_ban needs the source address, hardware_ban the source device; addresses staff signed
   * in from are protected. Null when it can run.
   */
  private async blockedReason(action: string, subject: Subject): Promise<string | null> {
    if (ACCOUNT_ACTIONS.has(action)) return subject.kind === "account" ? null : "NOT_APPLICABLE";
    if (!SOURCE_ACTIONS.has(action)) return "UNSUPPORTED_ACTION";
    if (action === "ip_ban") {
      const ip = subject.kind === "source" ? subject.ip : undefined;
      if (!ip) return "NO_TARGET";
      return (await this.isStaffAddress(ip)) ? "STAFF_PROTECTED" : null;
    }
    return subject.kind === "source" && subject.deviceId ? null : "NO_TARGET";
  }

  private async inCooldown(rule: typeof autoPunishmentRules.$inferSelect, subject: Subject): Promise<boolean> {
    const since = new Date(Date.now() - (rule.cooldownHours ?? 1) * 3600 * 1000);
    if (subject.kind === "account") {
      const [recent] = await db.select({ id: autoPunishmentExecutions.id })
        .from(autoPunishmentExecutions)
        .where(and(
          eq(autoPunishmentExecutions.ruleId, rule.id),
          eq(autoPunishmentExecutions.userId, subject.userId),
          gte(autoPunishmentExecutions.createdAt, since)
        ))
        .limit(1);
      return !!recent;
    }
    const recent = await db.select({ detail: autoPunishmentExecutions.actionDetail })
      .from(autoPunishmentExecutions)
      .where(and(
        eq(autoPunishmentExecutions.ruleId, rule.id),
        isNull(autoPunishmentExecutions.userId),
        gte(autoPunishmentExecutions.createdAt, since)
      ))
      .limit(MAX_SOURCE_ROWS);
    return recent.some((r: { detail: string | null }) => parseJsonObject(r.detail).target === subject.key);
  }

  private async countAnomalies(anomalyType: string, subject: Subject, windowHours: number): Promise<number> {
    const since = new Date(Date.now() - windowHours * 3600 * 1000);
    if (subject.kind === "account") {
      const [result] = await db.select({ count: count() })
        .from(anomalyEvents)
        .where(and(
          eq(anomalyEvents.userId, subject.userId),
          eq(anomalyEvents.anomalyType, anomalyType),
          gte(anomalyEvents.createdAt, since)
        ));
      return result?.count ?? 0;
    }
    const rows = await db.select({ evidence: anomalyEvents.evidence })
      .from(anomalyEvents)
      .where(and(
        isNull(anomalyEvents.userId),
        eq(anomalyEvents.anomalyType, anomalyType),
        gte(anomalyEvents.createdAt, since)
      ))
      .limit(MAX_SOURCE_ROWS);
    return rows.filter((r: { evidence: string | null }) => parseJsonObject(r.evidence).source === subject.key).length;
  }

  private async isAccountMatureEnough(userId: number): Promise<boolean> {
    const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1);
    if (!user) return false;
    const now = Date.now();
    const createdAt = user.createdAt instanceof Date ? user.createdAt.getTime() : Number(user.createdAt) * 1000;
    return (now - createdAt) >= 86400 * 1000; // 24 hours
  }

  private async executeAction(
    rule: typeof autoPunishmentRules.$inferSelect,
    anomaly: AnomalyContext,
    subject: Subject
  ): Promise<void> {
    let banId: number | undefined;
    let success = true;
    let errorMessage: string | undefined;
    const userId = userIdOf(subject);

    try {
      const expiresAtDate = rule.actionDurationHours ? new Date(Date.now() + (rule.actionDurationHours * 3600 * 1000)) : null;

      switch (rule.action) {
        case 'warn': {
          // A system notification (no actor) with the rule's reason
          const sent = await notificationService.notify({
            userId: userId!,
            type: "system_warning",
            title: "Account warning",
            message: rule.actionReason,
          });
          if (!sent) throw new Error("warning notification could not be stored");
          break;
        }

        case 'freeze':
          await db.update(users)
            .set({ isFrozen: 1, frozenUntil: expiresAtDate, freezeReason: rule.actionReason })
            .where(eq(users.id, userId!));
          break;

        case 'shadow_ban': {
          const [shadowBan] = await db.insert(bans).values({
            banType: 'shadow',
            userId,
            reason: rule.actionReason,
            severity: 'medium',
            isPermanent: expiresAtDate ? 0 : 1,
            expiresAt: expiresAtDate,
            isShadow: 1,
            createdByType: 'auto_punishment',
            anomalyId: anomaly.id || null,
            createdAt: new Date(),
            updatedAt: new Date()
          }).returning();
          await db.update(users).set({ isShadowBanned: 1 }).where(eq(users.id, userId!));
          banId = shadowBan.id;
          break;
        }

        case 'temp_ban':
        case 'permanent_ban': {
          const [accountBan] = await db.insert(bans).values({
            banType: 'account',
            userId,
            reason: rule.actionReason,
            severity: rule.action === 'permanent_ban' ? 'permanent' : 'high',
            // without an end date a "temporary" ban would never be active (ban-check: permanent OR expiresAt > now)
            isPermanent: rule.action === 'permanent_ban' || !expiresAtDate ? 1 : 0,
            expiresAt: expiresAtDate,
            createdByType: 'auto_punishment',
            anomalyId: anomaly.id || null,
            createdAt: new Date(),
            updatedAt: new Date()
          }).returning();
          banId = accountBan.id;
          break;
        }

        case 'ip_ban':
        case 'hardware_ban': {
          // blockedReason made sure the source has the address / device id
          const isIp = rule.action === 'ip_ban';
          const target = subject.kind === "source" ? (isIp ? subject.ip : subject.deviceId) : undefined;
          if (!target) throw new Error(`${rule.action} without a target`);
          const targetColumn = isIp ? bans.ipAddress : bans.deviceFingerprint;
          // One active ban per address / device is enough
          const [active] = await db.select({ id: bans.id }).from(bans)
            .where(and(
              eq(bans.banType, isIp ? 'ip' : 'hardware'),
              eq(targetColumn, target),
              eq(bans.isActive, 1),
              or(eq(bans.isPermanent, 1), gt(bans.expiresAt, new Date()))
            ))
            .limit(1);
          if (active) {
            banId = active.id;
            break;
          }
          const [sourceBan] = await db.insert(bans).values({
            banType: isIp ? 'ip' : 'hardware',
            ipAddress: isIp ? target : null,
            deviceFingerprint: isIp ? null : target,
            reason: rule.actionReason,
            severity: 'high',
            isPermanent: expiresAtDate ? 0 : 1,
            expiresAt: expiresAtDate,
            createdByType: 'auto_punishment',
            anomalyId: anomaly.id || null,
            createdAt: new Date(),
            updatedAt: new Date()
          }).returning();
          banId = sourceBan.id;
          break;
        }

        default:
          throw new Error(`unsupported action ${rule.action}`);
      }

      if (anomaly.id) {
        await db.update(anomalyEvents)
          .set({ status: 'resolved', autoAction: rule.action, updatedAt: new Date() })
          .where(eq(anomalyEvents.id, anomaly.id));
      }

    } catch (error) {
      success = false;
      // A fixed code for the admin screen; the exception itself only goes to the server log.
      errorMessage = rule.action === 'warn' ? 'NOTIFY_FAILED' : 'ACTION_FAILED';
      logger.error('security', `AutoPunishment action execution failed: ${rule.action}`, error, { subject: subject.key, ruleId: rule.id });
    }

    apLogger.actionExecuted(rule.name, rule.action, userId, success);
    await this.recordExecution(rule, anomaly, subject, { success, banId, errorMessage });
  }

  private async recordExecution(
    rule: typeof autoPunishmentRules.$inferSelect,
    anomaly: AnomalyContext,
    subject: Subject,
    result: { success: boolean; banId?: number; errorMessage?: string }
  ): Promise<void> {
    await db.insert(autoPunishmentExecutions).values({
      ruleId: rule.id,
      ruleName: rule.name,
      anomalyId: anomaly.id || null,
      userId: userIdOf(subject) ?? null,
      banId: result.banId || null,
      actionTaken: rule.action,
      // `target` is the subject key; cooldowns for source subjects (no account) match on it.
      actionDetail: JSON.stringify({ reason: rule.actionReason, target: subject.key }),
      success: result.success ? 1 : 0,
      errorMessage: result.errorMessage || null,
      createdAt: new Date(),
    });
  }
}

export const autoPunishmentEngine = new AutoPunishmentEngine();
