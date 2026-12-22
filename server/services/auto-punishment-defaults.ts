import { db } from "../db";
import { autoPunishmentRules } from "@shared/schema";
import { and, eq } from "drizzle-orm";

/**
 * APE-FIX [DEF-001]: Hardened Default Rules
 * Increased escalation counts and windows to prevent false positives for active users.
 */
const DEFAULT_RULES = [
  {
    name: "Kritischer Brute Force → IP-Ban",
    description: "IP-Ban bei massiven Brute-Force Attacken",
    isActive: 1,
    anomalyType: "brute_force_login",
    severityThreshold: "critical",
    action: "ip_ban",
    actionDurationHours: 24,
    actionReason: "Massive Brute-Force Attacke erkannt. IP temporär gesperrt.",
    escalateAfterCount: 5, // Erhöht auf 5
    escalationWindowHours: 24,
    cooldownHours: 24,
    createdBy: null,
  },
  {
    name: "Content-Spam → Warnung & Rate Limit",
    description: "Warnt den User zuerst bei Content-Spam",
    isActive: 1,
    anomalyType: "spam_content",
    severityThreshold: "high",
    action: "warn", // War 'freeze' -> Jetzt zuerst Warnung
    actionDurationHours: 0,
    actionReason: "Bitte poste nicht so schnell hintereinander. Dein Account wurde als auffällig markiert.",
    escalateAfterCount: 3, // 3 Vorfälle bis Warnung
    escalationWindowHours: 24,
    cooldownHours: 6,
    createdBy: null,
  },
  {
    name: "Wiederholter Spam → Account einfrieren",
    description: "Friert Account ein wenn Warnung ignoriert wird",
    isActive: 1,
    anomalyType: "spam_content",
    severityThreshold: "critical",
    action: "freeze",
    actionDurationHours: 2,
    actionReason: "Wiederholter Content-Spam trotz Warnung. Account 2h eingefroren.",
    escalateAfterCount: 5,
    escalationWindowHours: 24,
    cooldownHours: 12,
    createdBy: null,
  },
  {
    name: "API-Abuse → Shadowban",
    description: "Shadowbannt bei schwerem API-Missbrauch",
    isActive: 1,
    anomalyType: "api_abuse",
    severityThreshold: "high",
    action: "shadow_ban",
    actionDurationHours: 12,
    actionReason: "API-Missbrauch erkannt.",
    escalateAfterCount: 3, // War 2 -> 3
    escalationWindowHours: 2,
    cooldownHours: 24,
    createdBy: null,
  },
];

/**
 * Former default rules that must not run any more. "Brute Force → Account einfrieren" froze the ATTACKED
 * account: failed logins are sent by anyone for any account name, so it let anonymous users freeze any account,
 * owners included (SEC-001). Brute force is now an anomaly about the source and acted on by the IP-ban rule.
 * The rows stay (history, executions refer to them); they are only switched off.
 */
const RETIRED_RULES = ["Brute Force → Account einfrieren"];

export async function seedDefaultRules(): Promise<void> {
  try {
    for (const name of RETIRED_RULES) {
      await db.update(autoPunishmentRules)
        .set({ isActive: 0, updatedAt: new Date() })
        .where(and(eq(autoPunishmentRules.name, name), eq(autoPunishmentRules.isActive, 1)));
    }
    for (const rule of DEFAULT_RULES) {
      const results = await db.select()
        .from(autoPunishmentRules)
        .where(eq(autoPunishmentRules.name, rule.name))
        .limit(1);
      
      if (results.length === 0) {
        await db.insert(autoPunishmentRules).values({
          ...rule,
          createdAt: new Date(),
          updatedAt: new Date(),
        });
      } else {
        // APE-FIX: Update existing rules to new thresholds if they are defaults
        await db.update(autoPunishmentRules)
          .set({
            escalateAfterCount: rule.escalateAfterCount,
            action: rule.action,
            actionDurationHours: rule.actionDurationHours,
            severityThreshold: rule.severityThreshold,
            updatedAt: new Date()
          })
          .where(eq(autoPunishmentRules.name, rule.name));
      }
    }
    console.log("[AutoPunishment] Default rules updated with hardened thresholds");
  } catch (error) {
    console.error("[AutoPunishment] Error seeding rules:", error);
  }
}
