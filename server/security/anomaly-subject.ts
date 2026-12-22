import { logger } from "../logger";

/**
 * Who an anomaly is about: an account (`user:<id>`) for things the account did itself, or a source
 * (`ip:<address>` / `device:<id>`) for things anyone can send about any account, such as failed logins
 * (SEC-001). Source anomalies keep the account empty and store the key in their evidence as `source`.
 */
export function sourceKeyOf(source: { ip?: string | null; deviceId?: string | null }): string | undefined {
  if (source.ip) return `ip:${source.ip}`;
  if (source.deviceId) return `device:${source.deviceId}`;
  return undefined;
}

/** A JSON object stored as text (anomaly evidence, activity-log metadata, execution details); {} otherwise. */
export function parseJsonObject(text: unknown): Record<string, unknown> {
  if (typeof text !== "string" || !text) return {};
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
  } catch (err) {
    logger.debug("Stored JSON object could not be parsed", { error: String(err) });
    return {};
  }
}
