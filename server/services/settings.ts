import net from "node:net";
import { z } from "zod";
import { db } from "../db";
import { adminSettings } from "@shared/schema";
import { eq, and, isNull, not, like, ne } from "drizzle-orm";
import { activityLogger } from "./activity-logger";
import { type Request } from "express";
import { logger } from "../logger";
import { decryptSecret, encryptSecret, isEncryptedSecret } from "../db-maintenance/secret-box";

/** What GET /api/admin/settings shows instead of a secret value; saving it back keeps the stored value. */
export const MASKED_SECRET = "********";

const SMTP_PASSWORD_DESCRIPTION = "Password or API key for the SMTP server. Stored encrypted (key derived from SESSION_SECRET) and never shown again; changing SESSION_SECRET requires entering it again. Currently not used: email is sent via SENDGRID_API_KEY.";
const OLD_SMTP_PASSWORD_DESCRIPTION = "Password or API Key for the SMTP server. This value is encrypted and hidden.";
const EMAIL_VERIFICATION_DESCRIPTION = "Not enforced: verification links (GET /api/verify-email) only work when SENDGRID_API_KEY and APP_URL are set, so enforcing it would lock out new users on installations without email.";
const SESSION_TIMEOUT_DESCRIPTION = "Minutes of inactivity after which a session ends (minimum 5, 0 = off). Independently, every session ends at the latest SESSION_MAX_AGE_DAYS (default 30) days after login.";
const OLD_SESSION_TIMEOUT_DESCRIPTION = "Minutes of inactivity after which a session ends (minimum 5, 0 = off; sessions end after 24 hours in any case).";
const OLD_EMAIL_VERIFICATION_DESCRIPTION = "Not enforced: there is no email verification link endpoint yet, so enforcing it would lock every new user out.";

/* ------------------------------------------------------------------------------------------------------------
 * SEC-005: every setting value is validated by its own rule before it is stored, and settings that control
 * access, security or the audit trail are owner-only. Values are stored as the canonical text the readers expect.
 * ---------------------------------------------------------------------------------------------------------- */

const NO_CONTROL = (s: string) => !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s);

/** "true"/"false" (or a JSON boolean) → "true"/"false". */
const boolValue = z.union([z.boolean(), z.enum(["true", "false"])]).transform((v) => String(v));

/** An integer (number or decimal text) inside [min, max] (or one of `also`) → its decimal text. */
const intValue = (min: number, max: number, also: number[] = []) =>
  z.union([z.number(), z.string().trim().regex(/^-?\d{1,12}$/)])
    .transform((v) => Number(v))
    .refine((n) => Number.isSafeInteger(n) && ((n >= min && n <= max) || also.includes(n)), {
      message: `Must be a whole number from ${min} to ${max}${also.length ? ` (or ${also.join(", ")})` : ""}`,
    })
    .transform((n) => String(n));

/** Single-line (or with `multiline`, multi-line) text of at most `max` characters, trimmed. */
const textValue = (max: number, min = 0, multiline = false) =>
  z.string().trim().min(min).max(max)
    .refine((s) => NO_CONTROL(s) && (multiline || !/[\r\n]/.test(s)), { message: "Invalid characters" });

const emailValue = z.union([z.literal(""), z.string().trim().max(254).email()]);
const hostnameValue = z.string().trim().max(253).regex(/^[A-Za-z0-9]([A-Za-z0-9-]{0,62}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,62}[A-Za-z0-9])?)*$/, {
  message: "Invalid host name",
});

/** Comma/space-separated IP addresses (the allowlist compares exact addresses) → "a, b". Empty = off. */
const ipListValue = z.string().max(2000).transform((raw, ctx) => {
  const list = raw.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean);
  if (list.length > 50) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "At most 50 addresses" });
    return z.NEVER;
  }
  const invalid = list.find((ip) => net.isIP(ip.replace(/^::ffff:/i, "")) === 0);
  if (invalid !== undefined) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Only IP addresses are allowed" });
    return z.NEVER;
  }
  return Array.from(new Set(list)).join(", ");
});

/** The addresses of a stored admin_ip_allowlist value (same parsing as the allowlist check). */
export const parseIpList = (raw: unknown): string[] =>
  String(raw ?? "").split(/[\s,]+/).map((x) => x.trim().replace(/^::ffff:/i, "")).filter(Boolean);

type SettingRule = { schema: z.ZodType<string, z.ZodTypeDef, unknown>; ownerOnly?: boolean };

/** Rules per "category.key". Settings without a rule fall back to their valueType (and are owner-only). */
export const SETTING_RULES: Record<string, SettingRule> = {
  "general.site_name": { schema: textValue(100, 1) },
  "general.site_description": { schema: textValue(500, 0, true) },
  "general.maintenance_mode": { schema: boolValue, ownerOnly: true },
  "general.support_email": { schema: emailValue },
  "users.registration_enabled": { schema: boolValue },
  "users.require_email_verification": { schema: boolValue },
  "users.default_user_karma": { schema: intValue(-1000, 1000) },
  "users.max_usernames_per_ip": { schema: intValue(1, 1000) },
  "content.ai_generation_enabled": { schema: boolValue },
  "content.max_upload_size_mb": { schema: intValue(1, 100) },
  "content.post_cooldown_seconds": { schema: intValue(0, 86_400) },
  "content.profanity_filter_enabled": { schema: boolValue },
  "security.session_timeout_minutes": { schema: intValue(5, 43_200, [0]), ownerOnly: true },
  "security.max_login_attempts": { schema: intValue(3, 100), ownerOnly: true },
  "security.admin_ip_allowlist": { schema: ipListValue, ownerOnly: true },
  // Retention deletes the audit trail: at least 30 days (0 = keep forever).
  "security.data_retention_days": { schema: intValue(30, 3650, [0]), ownerOnly: true },
  "email.smtp_host": { schema: z.union([z.literal(""), hostnameValue]), ownerOnly: true },
  "email.smtp_port": { schema: intValue(1, 65_535), ownerOnly: true },
  "email.smtp_user": { schema: textValue(254), ownerOnly: true },
  "email.smtp_password": { schema: z.string().max(1024).refine(NO_CONTROL, { message: "Invalid characters" }), ownerOnly: true },
  "appearance.theme": { schema: z.string().trim().min(1).max(50).regex(/^[A-Za-z0-9_-]+$/, { message: "Invalid theme name" }) },
  "appearance.custom_footer_text": { schema: textValue(500) },
};

const OWNER_ONLY_CATEGORIES = new Set(["security", "email", "system"]);

function ruleFor(setting: { category: string; key: string; valueType: string | null }): SettingRule {
  const rule = SETTING_RULES[`${setting.category}.${setting.key}`];
  if (rule) return rule;
  const schema = setting.valueType === "boolean" ? boolValue
    : setting.valueType === "integer" ? intValue(-1_000_000, 1_000_000)
    : textValue(setting.valueType === "text" ? 2000 : 500, 0, setting.valueType === "text");
  return { schema, ownerOnly: true };
}

/** Whether only owners may change this setting (security, email credentials, maintenance, unknown settings). */
export function isOwnerOnlySetting(setting: { category: string; key: string; valueType: string | null; isSensitive?: number | null }): boolean {
  return !!ruleFor(setting).ownerOnly || OWNER_ONLY_CATEGORIES.has(setting.category) || !!setting.isSensitive;
}

/** The canonical text to store, or the validation error (zod) for a 400 answer. */
export function validateSettingValue(
  setting: { category: string; key: string; valueType: string | null },
  value: unknown,
): { ok: true; value: string } | { ok: false; error: z.ZodError } {
  const parsed = ruleFor(setting).schema.safeParse(value);
  return parsed.success ? { ok: true, value: parsed.data } : { ok: false, error: parsed.error };
}

/* FEATURE [AS-003]: Admin Settings – Implementation of the central settings service. */
export class SettingsService {
  private static cache: Map<string, { value: any; expiry: number }> = new Map();
  private static TTL = 5 * 60 * 1000; // 5 minutes

  static clearCache(): void {
    this.cache.clear();
    logger.info('system', 'Settings cache cleared');
  }

  static async get(category: string, key: string, defaultValue?: any): Promise<any> {
    const cacheKey = `${category}:${key}`;
    const cached = this.cache.get(cacheKey);

    if (cached && cached.expiry > Date.now()) {
      return cached.value;
    }

    try {
      const [setting] = await db
        .select()
        .from(adminSettings)
        .where(and(eq(adminSettings.category, category), eq(adminSettings.key, key)));

      if (!setting) return defaultValue ?? null;

      // Secret settings are stored encrypted (legacy clear text is read as is)
      const rawValue = setting.isSensitive ? decryptSecret(setting.value) : setting.value;
      if (setting.isSensitive && setting.value && rawValue === null) {
        logger.warn('system', `Setting ${cacheKey} cannot be decrypted (SESSION_SECRET changed?); enter it again`);
      }
      let parsedValue: any = rawValue;
      if (setting.valueType === "boolean") parsedValue = setting.value === "true";
      else if (setting.valueType === "integer") parsedValue = parseInt(setting.value || "0");
      else if (setting.valueType === "json") {
        try { parsedValue = JSON.parse(setting.value || "{}"); } catch { parsedValue = {}; }
      }

      this.cache.set(cacheKey, { value: parsedValue, expiry: Date.now() + this.TTL });
      return parsedValue;
    } catch (error) {
      logger.error('system', `Failed to fetch setting ${cacheKey}`, error);
      return defaultValue ?? null;
    }
  }

  static async set(req: Request, category: string, key: string, value: any) {
    const user = req.user as any;
    const adminId = user?.id;

    const [current] = await db
      .select({ isSensitive: adminSettings.isSensitive })
      .from(adminSettings)
      .where(and(eq(adminSettings.category, category), eq(adminSettings.key, key)));
    const sensitive = !!current?.isSensitive;
    // The settings page shows secrets masked; saving the mask unchanged must not overwrite the secret
    if (sensitive && value === MASKED_SECRET) return;

    // Get current value for logging
    const oldValue = sensitive ? null : await this.get(category, key);
    const plainValue = typeof value === "string" ? value : JSON.stringify(value);
    const stringValue = sensitive ? encryptSecret(plainValue) : plainValue;

    await db
      .update(adminSettings)
      .set({
        value: stringValue,
        updatedBy: adminId,
        updatedAt: new Date(),
      })
      .where(and(eq(adminSettings.category, category), eq(adminSettings.key, key)));

    // Invalidate cache
    this.cache.delete(`${category}:${key}`);

    // Log the change
    const [setting] = await db
      .select()
      .from(adminSettings)
      .where(and(eq(adminSettings.category, category), eq(adminSettings.key, key)));

    activityLogger.logFromRequest(req, {
      action: "admin.settings_change",
      category: "settings",
      targetType: "Setting",
      targetId: key,
      targetLabel: `${category}.${key}`,
      description: `Updated setting ${category}.${key}`,
      oldValue: setting?.isSensitive ? MASKED_SECRET : oldValue,
      newValue: setting?.isSensitive ? MASKED_SECRET : value,
      severity: "warning",
      status: "success",
    }).catch(err => logger.error('system', 'admin.settings_change activity log failed', err));
  }

  static async seed() {
    const defaults = [
      // General
      { category: "general", key: "site_name", label: "Site Name", value: "Osiris", valueType: "string", description: "The global name of the platform displayed in the navigation bar and document titles." },
      { category: "general", key: "site_description", label: "Site Description", value: "The next generation social platform.", valueType: "text", description: "A short slogan or description used for SEO meta tags and social media sharing." },
      { category: "general", key: "maintenance_mode", label: "Maintenance Mode", value: "false", valueType: "boolean", description: "If enabled, blocks all non-admin users from accessing the site and displays a maintenance page." },
      { category: "general", key: "support_email", label: "Support Email", value: "support@osiris.com", valueType: "string", description: "The email address users can contact for help, shown in the footer and error pages." },
      
      // Users
      { category: "users", key: "registration_enabled", label: "Allow Registration", value: "true", valueType: "boolean", description: "Toggle whether new users can create accounts on the platform." },
      { category: "users", key: "require_email_verification", label: "Require Email Verification", value: "false", valueType: "boolean", description: EMAIL_VERIFICATION_DESCRIPTION },
      { category: "users", key: "default_user_karma", label: "Default User Karma", value: "0", valueType: "integer", description: "The starting amount of Karma given to newly registered users." },
      { category: "users", key: "max_usernames_per_ip", label: "Max Accounts per IP", value: "5", valueType: "integer", description: "Not enforced: registration is limited to 5 attempts per IP and hour. A lifetime per-IP account limit would need the registration address stored per account." },
      
      // Content
      { category: "content", key: "ai_generation_enabled", label: "AI Post Generation", value: "true", valueType: "boolean", description: "Enable or disable the built-in AI post generator tool for users." },
      { category: "content", key: "max_upload_size_mb", label: "Max Upload Size (MB)", value: "10", valueType: "integer", description: "Not enforced yet: the upload routes use fixed limits (10 MB for images)." },
      { category: "content", key: "post_cooldown_seconds", label: "Post Cooldown (Seconds)", value: "30", valueType: "integer", description: "Required wait time between creating new posts to prevent flooding." },
      { category: "content", key: "profanity_filter_enabled", label: "Enable Profanity Filter", value: "true", valueType: "boolean", description: "Automatically censor known profanity and slurs in posts and comments." },
      
      // Security
      { category: "security", key: "session_timeout_minutes", label: "Session Timeout", value: "0", valueType: "integer", description: SESSION_TIMEOUT_DESCRIPTION },
      { category: "security", key: "max_login_attempts", label: "Max Login Attempts", value: "5", valueType: "integer", description: "Not enforced: an account is locked for 15 minutes after 20 failed logins (a low value would let anyone lock other users out)." },
      { category: "security", key: "admin_ip_allowlist", label: "Admin IP Allowlist", value: "", valueType: "text", description: "Comma-separated list of IP addresses allowed to access the admin dashboard. Leave blank to disable." },
      { category: "security", key: "data_retention_days", label: "Activity Log Retention (Days)", value: "90", valueType: "integer", description: "Activity logs and anomaly events (with IP addresses and user agents) older than this are deleted once a day. 0 = keep forever." },
      
      // Email
      { category: "email", key: "smtp_host", label: "SMTP Host", value: "smtp.sendgrid.net", valueType: "string", description: "Hostname of the outgoing mail server used for system notifications." },
      { category: "email", key: "smtp_port", label: "SMTP Port", value: "587", valueType: "integer", description: "Port number for the SMTP server (usually 587 for TLS or 465 for SSL)." },
      { category: "email", key: "smtp_user", label: "SMTP User", value: "apikey", valueType: "string", description: "Username used to authenticate with the SMTP server." },
      { category: "email", key: "smtp_password", label: "SMTP Password", value: "", valueType: "string", description: SMTP_PASSWORD_DESCRIPTION },
      
      // Appearance
      { category: "appearance", key: "theme", label: "Default Site Theme", value: "dark", valueType: "string", description: "The default visual theme applied for guests and new registrations." },
      { category: "appearance", key: "custom_footer_text", label: "Custom Footer Text", value: "© 2024 Osiris. All rights reserved.", valueType: "string", description: "Text displayed at the very bottom of every public page on the site." },
    ];

    for (const d of defaults) {
      const existing = await db
        .select()
        .from(adminSettings)
        .where(and(eq(adminSettings.category, d.category), eq(adminSettings.key, d.key)));
      
      if (existing.length === 0) {
        const isSqlite = process.env.USE_SQLITE === "true";
        const isSensitive = d.key.includes("password") || d.key.includes("key") || d.key.includes("secret");
        
        await db.insert(adminSettings).values({
          category: d.category,
          key: d.key,
          label: d.label,
          description: d.description,
          value: d.value,
          valueType: d.valueType,
          isSensitive: isSensitive ? 1 : 0,
          isReadonly: 0,
          // Explicit because the SQLite driver sends NULL instead of DEFAULT for omitted columns.
          updatedAt: new Date(),
        });
      }
    }

    await this.disableUnchangedSessionTimeout();
    await this.encryptStoredSecrets();
  }

  /**
   * Secret settings used to be stored in clear text: encrypt any such value (idempotent, only values without
   * the "enc:v1:" prefix) and correct the old description that claimed it was encrypted.
   */
  private static async encryptStoredSecrets() {
    try {
      const plain = await db
        .select({ id: adminSettings.id, category: adminSettings.category, key: adminSettings.key, value: adminSettings.value })
        .from(adminSettings)
        .where(and(eq(adminSettings.isSensitive, 1), ne(adminSettings.value, ""), not(like(adminSettings.value, "enc:v1:%"))));
      for (const row of plain) {
        if (!row.value || isEncryptedSecret(row.value)) continue;
        await db.update(adminSettings).set({ value: encryptSecret(row.value) }).where(eq(adminSettings.id, row.id));
        this.cache.delete(`${row.category}:${row.key}`);
        logger.info('system', `Setting ${row.category}.${row.key} is now stored encrypted`);
      }
      await db.update(adminSettings)
        .set({ description: SMTP_PASSWORD_DESCRIPTION })
        .where(and(eq(adminSettings.category, "email"), eq(adminSettings.key, "smtp_password"), eq(adminSettings.description, OLD_SMTP_PASSWORD_DESCRIPTION)));
      // The verification link endpoint exists now; installations keep the old seeded text until corrected here.
      await db.update(adminSettings)
        .set({ description: EMAIL_VERIFICATION_DESCRIPTION })
        .where(and(eq(adminSettings.category, "users"), eq(adminSettings.key, "require_email_verification"), eq(adminSettings.description, OLD_EMAIL_VERIFICATION_DESCRIPTION)));
      // Sessions now have an absolute lifetime (SESSION_MAX_AGE_DAYS); correct the old seeded text.
      await db.update(adminSettings)
        .set({ description: SESSION_TIMEOUT_DESCRIPTION })
        .where(and(eq(adminSettings.category, "security"), eq(adminSettings.key, "session_timeout_minutes"), eq(adminSettings.description, OLD_SESSION_TIMEOUT_DESCRIPTION)));
    } catch (error) {
      logger.error('system', 'Failed to encrypt stored secret settings', error);
    }
  }

  /**
   * The idle timeout used to be seeded with "60" but was never enforced (sessions lasted 24 hours). Now that it
   * is enforced, the default is "0" (off); installations that still have the untouched seed value get "0" as
   * well, so nobody is suddenly logged out after an hour. An admin's own value is kept: SettingsService.set
   * always records updatedBy, the seed never does. Idempotent.
   */
  private static async disableUnchangedSessionTimeout() {
    try {
      const changed = await db.update(adminSettings)
        .set({ value: "0" })
        .where(and(
          eq(adminSettings.category, "security"),
          eq(adminSettings.key, "session_timeout_minutes"),
          eq(adminSettings.value, "60"),
          isNull(adminSettings.updatedBy),
        ))
        .returning({ id: adminSettings.id });
      if (changed.length > 0) {
        this.cache.delete("security:session_timeout_minutes");
        logger.info('system', 'Idle session timeout: the unchanged default of 60 minutes was replaced by 0 (off)');
      }
    } catch (error) {
      logger.error('system', 'Failed to migrate the session timeout default', error);
    }
  }
}
