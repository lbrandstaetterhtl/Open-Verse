import { db } from "../db";
import { activityLogs } from "@shared/schema";
import { anomalyDetector } from "./anomaly-detector";
import type { Request } from "express";
import { logger } from "../logger";
import { truncateUserAgent } from "../utils/redact";

export interface LogEntry {
  userId?: number;
  userEmail?: string;
  userRole?: string;
  userUsername?: string;
  action: string;
  category: string;
  subcategory?: string;
  description: string;
  targetType?: string;
  targetId?: string;
  targetLabel?: string;
  metadata?: Record<string, unknown>;
  oldValue?: unknown;
  newValue?: unknown;
  status?: 'success' | 'failure' | 'warning' | 'blocked';
  severity?: 'debug' | 'info' | 'warning' | 'error' | 'critical';
  req?: Request;
}

/** Targets whose text is user content (posts may be in private communities, deleted by their author, …). */
const CONTENT_TARGETS = new Set(["Post", "Comment"]);
/** Fields of a post/comment that are safe to keep in the log: ids, kind, flags, times. */
const CONTENT_META_KEYS = new Set([
  "id", "authorId", "postId", "parentId", "communityId", "category", "mediaType", "isPinned", "isLocked",
  "createdAt", "updatedAt",
]);

/**
 * SEC-024: the activity log keeps no post or comment text. For content targets, old/new values are reduced to
 * their ids and metadata, and text fields to their length ("<field>Length"); a comment's label (an excerpt of
 * its text) is dropped. Post titles stay as the label so staff can tell which post an entry is about.
 */
export function withoutContentText(entry: LogEntry): LogEntry {
  if (!entry.targetType || !CONTENT_TARGETS.has(entry.targetType)) return entry;
  const summarise = (value: unknown): unknown => {
    if (value === undefined || value === null) return value;
    if (typeof value === "string") return { textLength: value.length };
    if (typeof value !== "object" || Array.isArray(value)) return null;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (CONTENT_META_KEYS.has(k)) out[k] = v;
      else if (typeof v === "string") out[`${k}Length`] = v.length;
    }
    return out;
  };
  return {
    ...entry,
    oldValue: summarise(entry.oldValue),
    newValue: summarise(entry.newValue),
    targetLabel: entry.targetType === "Comment" ? undefined : entry.targetLabel,
  };
}

class ActivityLoggerService {
  private queue: LogEntry[] = [];
  private flushTimer: NodeJS.Timeout | null = null;
  private readonly BATCH_SIZE = 50;
  private readonly MAX_QUEUE_SIZE = 5000;
  private readonly FLUSH_INTERVAL_MS = 2000;
  // Statistiken für Monitoring
  private stats = { logged: 0, failed: 0, dropped: 0 };

  async log(entry: LogEntry): Promise<void> {
    // In Development: sofort auch als strukturiertes Log ausgeben
    if (process.env.NODE_ENV === 'development') {
      logger.businessEvent({
        action:  entry.action,
        userId:  entry.userId,
        details: {
          category:    entry.category,
          description: entry.description,
          severity:    entry.severity,
          status:      entry.status,
        },
      });
    }

    if (this.queue.length >= this.MAX_QUEUE_SIZE) {
      this.stats.dropped++;
      logger.warn('system', 'Activity log queue full – entry dropped', {
        dropped:    this.stats.dropped,
        queueSize:  this.queue.length,
      });
      return;
    }
    this.queue.push(withoutContentText(entry));

    // Critical Events sofort flushen
    if (entry.severity === 'critical' || entry.severity === 'error' || this.queue.length >= this.BATCH_SIZE) {
      await this.flush();
      return;
    }

    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => this.flush(), this.FLUSH_INTERVAL_MS);
    }
  }

  private async flush(): Promise<void> {
    if (this.queue.length === 0) return;
    const batch = this.queue.splice(0);
    this.flushTimer = null;
    const now = new Date();

    try {
      const recordsToInsert = batch.map(entry => {
        const deviceInfo = this.parseUserAgent(truncateUserAgent(entry.req?.headers['user-agent']));
        return {
          userId: entry.userId,
          userEmail: entry.userEmail,
          userRole: entry.userRole,
          userUsername: entry.userUsername,
          action: entry.action,
          category: entry.category,
          subcategory: entry.subcategory,
          description: entry.description,
          targetType: entry.targetType,
          targetId: entry.targetId,
          targetLabel: entry.targetLabel,
          oldValue: this.serializeValue(entry.oldValue),
          newValue: this.serializeValue(entry.newValue),
          metadata: JSON.stringify(entry.metadata ?? {}),
          ipAddress: entry.req?.ip || entry.req?.socket?.remoteAddress,
          userAgent: truncateUserAgent(entry.req?.headers['user-agent']),
          deviceType: deviceInfo.type,
          deviceOs: deviceInfo.os,
          deviceBrowser: deviceInfo.browser,
          status: entry.status ?? 'success',
          severity: entry.severity ?? 'info',
          createdAt: now,
        };
      });

      await db.insert(activityLogs).values(recordsToInsert as any[]);

      this.stats.logged += batch.length;

      // In Development: Batch-Statistik loggen
      if (process.env.NODE_ENV === 'development') {
        logger.debug(`Activity log batch written: ${batch.length} entries`, {
          batchSize: batch.length,
          totalLogged: this.stats.logged,
        });
      }

      for (const entry of recordsToInsert) {
        this.runAnomalyDetection(entry).catch(err => logger.error('security', 'Anomaly detection failed', err));
      }
    } catch (error) {
      this.stats.failed += batch.length;
      logger.error('db', 'Activity log batch write failed', error, {
        batchSize:   batch.length,
        totalFailed: this.stats.failed,
      });
    }
  }

  /** old/new values are stored as text: strings as they are, everything else as JSON (capped at 10 000 chars). */
  private serializeValue(value: unknown): string | null {
    if (value === undefined || value === null) return null;
    let s: string;
    try {
      s = typeof value === "string" ? value : JSON.stringify(value);
    } catch {
      s = String(value);
    }
    return s.length > 10_000 ? s.slice(0, 10_000) : s;
  }

  private async runAnomalyDetection(entry: any): Promise<void> {
    // Brute Force check for ALL actions of type login_failed
    await anomalyDetector.checkBruteForce(entry);
    await anomalyDetector.checkMassAction(entry);
    await anomalyDetector.checkImpossibleTravel(entry);
    await anomalyDetector.checkNewDevice(entry);
    await anomalyDetector.checkContentSpam(entry);
    await anomalyDetector.checkAccountSharing(entry);
  }

  private parseUserAgent(ua?: string) {
    if (!ua) return { type: 'unknown', os: 'unknown', browser: 'unknown' };
    const mobile = /Mobile|Android|iPhone|iPad/.test(ua);
    return {
      type: mobile ? 'mobile' : 'desktop',
      os: /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS' : 'unknown',
      browser: /Chrome/.test(ua) && !/Edge/.test(ua) ? 'Chrome' : /Firefox/.test(ua) ? 'Firefox' : /Safari/.test(ua) && !/Chrome/.test(ua) ? 'Safari' : /Edge/.test(ua) ? 'Edge' : 'unknown',
    };
  }

  logFromRequest(req: Request, entry: any) {
    const user = (req as any).user;
    return this.log({ ...entry, userId: user?.id, userEmail: user?.email, userRole: user?.role, userUsername: user?.username, req });
  }

  getStats() {
    return { ...this.stats, queueSize: this.queue.length };
  }
}

export const activityLogger = new ActivityLoggerService();
