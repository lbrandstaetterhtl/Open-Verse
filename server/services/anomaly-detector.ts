import { db } from "../db";
import { activityLogs, anomalyEvents, ActivityLog } from "@shared/schema";
import { count, eq, and, or, gte, desc, inArray, sql, isNull } from "drizzle-orm";
import { alertService } from "./alert-service";
import { autoPunishmentEngine } from "./auto-punishment-engine";
import { anomalyLogger, dbLogger } from "../logger/service-loggers";
import { logger } from "../logger";
import { withKeyedLock } from "../security/keyed-lock";
import { parseJsonObject, sourceKeyOf } from "../security/anomaly-subject";

// pg_advisory_xact_lock namespace for "one open anomaly per (type, subject)"
const LOCK_ANOMALY = 7401;
// Upper bound for rows scanned when matching source anomalies by their evidence
const MAX_SOURCE_ROWS = 2000;
const DEVICE_ID = /^[a-f0-9]{32}$/;

class AnomalyDetector {

  /**
   * Brute force (SEC-001): failed logins are counted per SOURCE (client address), never per target account.
   * The sender picks the account name freely, so an anomaly on the target would let anyone get any account
   * (also owners) frozen or banned. The anomaly carries the address (and the browser's device id, if it sent
   * one); rules can act on that source (ip_ban), never on an account.
   */
  async checkBruteForce(entry: any): Promise<void> {
    if (entry.action !== 'auth.login_failed') return;
    const ip = typeof entry.ipAddress === "string" && entry.ipAddress ? entry.ipAddress : undefined;
    if (!ip) return;
    const source = sourceKeyOf({ ip });
    const metadata = parseJsonObject(entry.metadata);
    const deviceId = typeof metadata.deviceId === "string" && DEVICE_ID.test(metadata.deviceId) ? metadata.deviceId : undefined;

    // Open anomalies of this source in the last 24 h lower the threshold (repeat offenders)
    const recent = await db.select({ evidence: anomalyEvents.evidence })
      .from(anomalyEvents)
      .where(and(
        isNull(anomalyEvents.userId),
        eq(anomalyEvents.anomalyType, 'brute_force_login'),
        eq(anomalyEvents.status, 'open'),
        gte(anomalyEvents.createdAt, new Date(Date.now() - 86400 * 1000))
      ))
      .limit(MAX_SOURCE_ROWS);
    const recentAnomalies = recent.filter((r: { evidence: string | null }) => parseJsonObject(r.evidence).source === source).length;

    const baseThreshold = 10;
    const penaltyThreshold = recentAnomalies ? Math.max(5, baseThreshold - recentAnomalies) : baseThreshold;

    const [failedLogins] = await db.select({ count: count() })
      .from(activityLogs)
      .where(and(
        eq(activityLogs.action, 'auth.login_failed'),
        eq(activityLogs.status, 'failure'),
        eq(activityLogs.ipAddress, ip),
        gte(activityLogs.createdAt, new Date(Date.now() - 900 * 1000)) // 15 min
      ));

    const countVal = failedLogins?.count ?? 0;
    if (countVal >= penaltyThreshold) {
      await this.createAnomaly({
        source: { ip, deviceId },
        type: 'brute_force_login',
        severity: countVal >= baseThreshold ? 'critical' : 'high',
        title: 'Brute-Force Login Detection',
        description: `${countVal} failed attempts in 15min. IP: ${ip}`,
        triggerValue: countVal,
        thresholdValue: penaltyThreshold,
        autoAction: 'source_flagged',
        evidence: { ip, deviceId, failedAttempts: countVal }
      });
    }
  }

  /**
   * APE-FIX [BUG-006]: Realistic Mass Action Thresholds
   */
  async checkMassAction(entry: any): Promise<void> {
    const action = entry.action;
    
    const thresholds: Record<string, { window: number; limit: number; severity: string }> = {
      'like.add':       { window: 3600,  limit: 500,  severity: 'warning' },
      'follow.add':     { window: 3600,  limit: 150,  severity: 'warning' },
      'follow.remove':  { window: 3600,  limit: 150,  severity: 'warning' },
      'comment.create': { window: 3600,  limit: 100,  severity: 'warning' },
      'post.create':    { window: 3600,  limit: 50,   severity: 'warning' },
      'report.submit':  { window: 86400, limit: 30,   severity: 'high' },
    };

    const config = thresholds[action];
    if (!config || !entry.userId) return;

    const [recentCount] = await db.select({ count: count() })
      .from(activityLogs)
      .where(and(
        eq(activityLogs.userId, entry.userId),
        eq(activityLogs.action, action as any),
        gte(activityLogs.createdAt, new Date(Date.now() - config.window * 1000))
      ));

    const countVal = recentCount?.count ?? 0;
    if (countVal >= config.limit) {
      await this.createAnomaly({
        userId: entry.userId,
        type: 'mass_action',
        severity: config.severity as any,
        title: `Mass Action: ${action}`,
        description: `${countVal} actions in ${config.window / 3600}h`,
        triggerValue: countVal,
        thresholdValue: config.limit,
        autoAction: 'none',
        evidence: { action, count: countVal }
      });
    }
  }

  /**
   * APE-FIX [BUG-009]: Safe Country-Based Impossible Travel
   */
  async checkImpossibleTravel(entry: any): Promise<void> {
    if (entry.action !== 'auth.login' || entry.status !== 'success' || !entry.userId) return;
    const country = entry.ipCountry || "unknown";

    const lastLogins = await db.select()
      .from(activityLogs)
      .where(and(
        eq(activityLogs.userId, entry.userId),
        eq(activityLogs.action, 'auth.login'),
        eq(activityLogs.status, 'success')
      ))
      .orderBy(desc(activityLogs.createdAt))
      .limit(2)
      .execute();

    if (lastLogins.length < 2) return;
    const prev = lastLogins[1];
    
    const isKnown = (c: any) => c && c !== 'unknown' && c !== 'local' && c !== 'private';

    if (isKnown(prev.ipCountry) && isKnown(country) && prev.ipCountry !== country) {
      const entryTime = entry.createdAt instanceof Date ? entry.createdAt.getTime() : Number(entry.createdAt) * 1000;
      const prevTime = prev.createdAt instanceof Date ? prev.createdAt.getTime() : Number(prev.createdAt) * 1000;
      const timeDiffMs = entryTime - prevTime;
      const minTravelTimeMs = 14400 * 1000; // 4 hours buffer for VPN/Roaming

      if (timeDiffMs < minTravelTimeMs) {
        await this.createAnomaly({
          userId: entry.userId,
          type: 'impossible_travel',
          severity: 'high',
          title: 'Impossible Travel Detection',
          description: `Travel from ${prev.ipCountry} to ${country} in ${Math.floor(timeDiffMs/60000)}min`,
          triggerValue: timeDiffMs / 60000,
          thresholdValue: 240,
          autoAction: 'account_flagged',
          evidence: { prevCountry: prev.ipCountry, currCountry: country, timeDiffMs }
        });
      }
    }
  }

  /**
   * APE-FIX [BUG-005]: Versions-Stabiler Fingerprint Check
   */
  async checkNewDevice(entry: any): Promise<void> {
    if (entry.action !== 'auth.login' || entry.status !== 'success' || !entry.userId) return;
    const fingerprint = entry.deviceFingerprint;
    if (!fingerprint) return;

    // A device is "known" after 3 successful logins with the SAME stable fingerprint
    const [knownCount] = await db.select({ count: count() })
      .from(activityLogs)
      .where(and(
        eq(activityLogs.userId, entry.userId),
        eq(activityLogs.action, 'auth.login'),
        eq(activityLogs.status, 'success'),
        eq(activityLogs.deviceFingerprint, fingerprint)
      ));

    if (knownCount?.count === 1) { // First time seeing this STABLE fingerprint
      // Check if user has other stable fingerprints
      const [otherDevices] = await db.select({ count: count() })
        .from(activityLogs)
        .where(and(
          eq(activityLogs.userId, entry.userId),
          eq(activityLogs.action, 'auth.login'),
          eq(activityLogs.status, 'success')
        ));
      
      if ((otherDevices?.count ?? 0) > 5) { // User has many devices
        await this.createAnomaly({
          userId: entry.userId,
          type: 'new_device_login',
          severity: 'info',
          title: 'New Device Login',
          description: 'Login from a new stable device fingerprint.',
          triggerValue: 1,
          thresholdValue: 0,
          autoAction: 'none',
          evidence: { fingerprint }
        });
      }
    }
  }

  /**
   * APE-FIX [BUG-015]: Realistic Content Spam Logic
   */
  async checkContentSpam(entry: any): Promise<void> {
    if (!['post.create', 'comment.create'].includes(entry.action) || !entry.userId) return;

    const [recentContent] = await db.select({ count: count() })
      .from(activityLogs)
      .where(and(
        eq(activityLogs.userId, entry.userId),
        inArray(activityLogs.action, ['post.create', 'comment.create']),
        gte(activityLogs.createdAt, new Date(Date.now() - 300 * 1000)) // 5 min window
      ));

    const countVal = recentContent?.count ?? 0;
    const threshold = 25; // APE-FIX: Increased from 10 to 25

    if (countVal >= threshold) {
      await this.createAnomaly({
        userId: entry.userId,
        type: 'spam_content',
        severity: 'high',
        title: 'Content Spam Detection',
        description: `${countVal} posts/comments in 5min.`,
        triggerValue: countVal,
        thresholdValue: threshold,
        autoAction: 'warn',
        evidence: { count: countVal }
      });
    }
  }

  /**
   * APE-FIX [BUG-004]: Mobile-Friendly Account Sharing
   */
  async checkAccountSharing(entry: any): Promise<void> {
    if (!entry.userId) return;

    const recentIps = await db.select({ ipAddress: activityLogs.ipAddress, country: activityLogs.ipCountry })
      .from(activityLogs)
      .where(and(
        eq(activityLogs.userId, entry.userId),
        gte(activityLogs.createdAt, new Date(Date.now() - 3600 * 1000))
      ))
      .execute();

    const uniqueIps = new Set(recentIps.map(r => r.ipAddress).filter(Boolean));
    const uniqueCountries = new Set(recentIps.map(r => r.country).filter(c => c && c !== 'unknown' && c !== 'local'));

    // Trigger only if 15+ IPs OR 3+ Countries
    if (uniqueIps.size >= 15 || uniqueCountries.size >= 3) {
      await this.createAnomaly({
        userId: entry.userId,
        type: 'account_sharing',
        severity: 'warning',
        title: 'Suspicious Account Sharing',
        description: `${uniqueIps.size} IPs and ${uniqueCountries.size} countries in 1h`,
        triggerValue: uniqueIps.size,
        thresholdValue: 15,
        autoAction: 'none',
        evidence: { ips: uniqueIps.size, countries: uniqueCountries.size }
      });
    }
  }

  async checkApiAbuse(entry: any): Promise<void> {
    // Basic rate limit check for API endpoints if logged
    if (entry.category !== 'api' || !entry.userId) return;
    
    const [reqCount] = await db.select({ count: count() })
      .from(activityLogs)
      .where(and(
        eq(activityLogs.userId, entry.userId),
        eq(activityLogs.category, 'api'),
        gte(activityLogs.createdAt, new Date(Date.now() - 60 * 1000))
      ));
    
    if ((reqCount?.count ?? 0) > 200) { // 200 req/min
      await this.createAnomaly({
        userId: entry.userId,
        type: 'api_abuse',
        severity: 'high',
        title: 'API Abuse Detection',
        description: 'Excessive API requests detected.',
        triggerValue: reqCount?.count ?? 0,
        thresholdValue: 200,
        autoAction: 'shadow_ban',
        evidence: { reqPerMin: reqCount?.count }
      });
    }
  }

  /**
   * Records an anomaly for an account (`userId`) or, for things a third party sends, for a source (`source`:
   * client address / device id; the account stays empty). At most one open anomaly per subject and type in
   * 5 minutes: the check and the insert run under a lock per (type, subject), in this process and in the
   * database (several app instances), so a batch of parallel detections cannot create several (SEC-001).
   * Auto-punishment runs after the insert is committed.
   */
  async createAnomaly(params: {
    userId?: number;
    source?: { ip?: string; deviceId?: string };
    type: string;
    severity: 'info' | 'warning' | 'high' | 'critical';
    title: string;
    description: string;
    triggerValue: number;
    thresholdValue: number;
    autoAction: string;
    evidence: Record<string, unknown>;
  }): Promise<void> {
    const userId = params.userId ?? undefined;
    const source = userId ? undefined : sourceKeyOf(params.source ?? {});
    if (!userId && !source) return;
    const subject = userId ? `user:${userId}` : source!;
    const evidence = source ? { ...params.evidence, source } : params.evidence;

    const inserted = await withKeyedLock<{ id: number } | null>(`anomaly|${params.type}|${subject}`, () => db.transaction(async (tx: any) => {
      if (process.env.USE_SQLITE !== "true") {
        await tx.execute(sql`select pg_advisory_xact_lock(${LOCK_ANOMALY}::int, hashtext(${`${params.type}|${subject}`}))`);
      }
      const open = await tx.select({ id: anomalyEvents.id, evidence: anomalyEvents.evidence })
        .from(anomalyEvents)
        .where(and(
          userId ? eq(anomalyEvents.userId, userId) : isNull(anomalyEvents.userId),
          eq(anomalyEvents.anomalyType, params.type),
          eq(anomalyEvents.status, 'open'),
          gte(anomalyEvents.createdAt, new Date(Date.now() - 300 * 1000)) // 5 min dedup
        )).limit(MAX_SOURCE_ROWS);
      const existing = userId ? open[0] : open.find((r: { evidence: string | null }) => parseJsonObject(r.evidence).source === source);

      if (existing) {
        anomalyLogger.deduplicated(params.type, userId);
        return null;
      }

      const [row] = await tx.insert(anomalyEvents).values({
        userId: userId ?? null,
        anomalyType: params.type,
        severity: params.severity,
        title: params.title,
        description: params.description,
        evidence: JSON.stringify(evidence),
        triggerValue: params.triggerValue,
        thresholdValue: params.thresholdValue,
        autoAction: params.autoAction,
        status: 'open',
        createdAt: new Date(),
        updatedAt: new Date(),
      }).returning({ id: anomalyEvents.id });
      return row as { id: number };
    }));
    if (!inserted) return;

    anomalyLogger.detected(params.type, userId, params.severity, {
      title: params.title,
      description: params.description,
      ...evidence,
    });

    autoPunishmentEngine.evaluate({
      id: inserted.id,
      userId: userId ?? null,
      anomalyType: params.type,
      severity: params.severity,
      evidence,
      ipAddress: source ? params.source?.ip ?? null : null,
      deviceFingerprint: source ? params.source?.deviceId ?? null : null,
    }).catch(err => logger.error('security', 'AutoPunishment evaluation failed', err, { anomalyId: inserted.id }));
  }
}

export const anomalyDetector = new AnomalyDetector();
