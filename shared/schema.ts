import { pgTable, text, serial, integer, timestamp, boolean, unique, index, uniqueIndex, real } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { reqText, reqFlag, reqInt } from "./validation";

// APE-FIX [SCHEMA-001]: Universal Schema (Postgres-Native with SQLite Compatibility)
// Using native timestamp types for Postgres compatibility while keeping integer/boolean logic for SQLite.

export const users = pgTable("users", {
  id: serial("id").primaryKey(),
  username: text("username").notNull().unique(),
  email: text("email").notNull().unique(),
  password: text("password").notNull(),
  karma: integer("karma").notNull().default(0),
  emailVerified: integer("email_verified").notNull().default(0),
  isAdmin: integer("is_admin").notNull().default(0),
  role: text("role").notNull().default("user"),
  verified: integer("verified").notNull().default(0),
  bio: text("bio"),
  displayName: text("display_name"),
  avatarUrl: text("avatar_url"),
  profilePictureUrl: text("profile_picture_url"),
  coverUrl: text("cover_url"),
  location: text("location"),
  website: text("website"),
  isPrivate: integer("is_private").notNull().default(0),
  isFrozen: integer("is_frozen").default(0),
  isShadowBanned: integer("is_shadow_banned").default(0),
  frozenUntil: timestamp("frozen_until"),
  freezeReason: text("freeze_reason"),
  createdAt: timestamp("created_at").notNull().defaultNow(), 
  adminGroupId: integer("admin_group_id"),
}, (table) => ({
  // Case-insensitive uniqueness, created by server/migrations/user_case_uniqueness.ts (declared here so
  // `drizzle-kit push` keeps them)
  usernameLowerUnique: uniqueIndex("users_username_lower_unique").on(sql`lower(${table.username})`),
  emailLowerUnique: uniqueIndex("users_email_lower_unique").on(sql`lower(${table.email})`),
  // Lookups of /uploads/<name> (migrations/0006_upload_lookup_indexes.sql)
  avatarUrlIdx: index("users_avatar_url_idx").on(table.avatarUrl).where(sql`${table.avatarUrl} IS NOT NULL`),
  coverUrlIdx: index("users_cover_url_idx").on(table.coverUrl).where(sql`${table.coverUrl} IS NOT NULL`),
  profilePictureUrlIdx: index("users_profile_picture_url_idx").on(table.profilePictureUrl).where(sql`${table.profilePictureUrl} IS NOT NULL`),
}));

export const sessions = pgTable("session", {
  sid: text("sid").primaryKey(),
  sess: text("sess").notNull(),
  expire: timestamp("expire").notNull(),
}, (table) => ({
  expireIdx: index("IDX_session_expire").on(table.expire),
}));

export const verificationTokens = pgTable("verification_tokens", {
  id: serial("id").primaryKey(),
  token: text("token").notNull().unique(),
  userId: integer("user_id").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  expiresAt: timestamp("expires_at").notNull(),
}, (table) => ({
  // Hot-lookup indexes (migrations/0004_hot_indexes.sql)
  userIdx: index("verification_tokens_user_idx").on(table.userId),
  expiresIdx: index("verification_tokens_expires_idx").on(table.expiresAt),
}));

export const posts = pgTable("posts", {
  id: serial("id").primaryKey(),
  title: text("title").notNull(),
  content: text("content").notNull(),
  authorId: integer("author_id").notNull(),
  category: text("category").notNull(),
  karma: integer("karma").notNull().default(0),
  mediaUrl: text("media_url"),
  mediaType: text("media_type"),
  communityId: integer("community_id"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  // Hot-lookup indexes (migrations/0004_hot_indexes.sql)
  authorCreatedIdx: index("posts_author_created_idx").on(table.authorId, table.createdAt),
  communityCreatedIdx: index("posts_community_created_idx").on(table.communityId, table.createdAt),
  createdIdx: index("posts_created_idx").on(table.createdAt),
  // Lookups of /uploads/<name> (migrations/0006_upload_lookup_indexes.sql)
  mediaUrlIdx: index("posts_media_url_idx").on(table.mediaUrl).where(sql`${table.mediaUrl} IS NOT NULL`),
}));

export const comments = pgTable("comments", {
  id: serial("id").primaryKey(),
  content: text("content").notNull(),
  authorId: integer("author_id").notNull(),
  postId: integer("post_id").notNull(),
  karma: integer("karma").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  // Hot-lookup indexes (migrations/0004_hot_indexes.sql)
  postCreatedIdx: index("comments_post_created_idx").on(table.postId, table.createdAt),
  authorIdx: index("comments_author_idx").on(table.authorId),
}));

export const reports = pgTable("reports", {
  id: serial("id").primaryKey(),
  reason: text("reason").notNull(),
  reporterId: integer("reporter_id").notNull(),
  postId: integer("post_id"),
  commentId: integer("comment_id"),
  discussionId: integer("discussion_id"),
  status: text("status").notNull().default("pending"),
  ipAddress: text("ip_address"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  resolvedBy: integer("resolved_by"),
  resolvedAt: timestamp("resolved_at"),
  resolutionTimeSeconds: integer("resolution_time_seconds"),
  // Decision of the community's moderators (SEC-015, migrations/0007_social_report_community_status.sql); the
  // platform status above stays with the staff.
  communityStatus: text("community_status"),
  communityHandledBy: integer("community_handled_by"),
  communityHandledAt: timestamp("community_handled_at"),
}, (table) => ({
  // Hot-lookup indexes (migrations/0004_hot_indexes.sql)
  reporterIdx: index("reports_reporter_idx").on(table.reporterId),
  statusCreatedIdx: index("reports_status_created_idx").on(table.status, table.createdAt),
}));

export const followers = pgTable("followers", {
  id: serial("id").primaryKey(),
  followerId: integer("follower_id").notNull(),
  followingId: integer("following_id").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  // Hot-lookup indexes (migrations/0004_hot_indexes.sql)
  followerFollowingIdx: index("followers_follower_following_idx").on(table.followerId, table.followingId),
  followingIdx: index("followers_following_idx").on(table.followingId),
}));

export const notifications = pgTable("notifications", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  actorId: integer("actor_id"),
  type: text("type").notNull(),
  postId: integer("post_id"),
  commentId: integer("comment_id"),
  communityId: integer("community_id"),
  title: text("title"),
  message: text("message"),
  preview: text("preview"),
  actionUrl: text("action_url"),
  read: integer("read").notNull().default(0),
  seen: integer("seen").notNull().default(0),
  archived: integer("archived").notNull().default(0),
  groupKey: text("group_key"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  // Hot-lookup indexes (migrations/0004_hot_indexes.sql)
  userCreatedIdx: index("notifications_user_created_idx").on(table.userId, table.createdAt),
}));

export const adminGroups = pgTable("admin_groups", {
  id: serial("id").primaryKey(),
  name: text("name").notNull().unique(),
  description: text("description"),
  permissions: text("permissions").notNull(), // JSON array of permission strings
  color: text("color").notNull().default("#3b82f6"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const messages = pgTable("messages", {
  id: serial("id").primaryKey(),
  senderId: integer("sender_id").notNull(),
  receiverId: integer("receiver_id").notNull(),
  content: text("content").notNull(),
  read: integer("read").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  // Hot-lookup indexes (migrations/0004_hot_indexes.sql)
  senderReceiverCreatedIdx: index("messages_sender_receiver_created_idx").on(table.senderId, table.receiverId, table.createdAt),
  receiverReadIdx: index("messages_receiver_read_idx").on(table.receiverId, table.read),
}));

export const postLikes = pgTable("post_likes", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  postId: integer("post_id").notNull(),
  isLike: integer("is_like").notNull().default(1),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  // One reaction per user and post (migrations/0003_unique_reactions.sql)
  userPostUnique: uniqueIndex("post_likes_user_post_unique").on(table.userId, table.postId),
  // Hot-lookup indexes (migrations/0004_hot_indexes.sql)
  postIdx: index("post_likes_post_idx").on(table.postId),
}));

// Bookmarks ("Merken"); unique per user and post (migrations/0002_saved_posts.sql).
export const savedPosts = pgTable("saved_posts", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  postId: integer("post_id").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  userPostUnique: uniqueIndex("saved_posts_user_post_unique").on(table.userId, table.postId),
}));

export const commentLikes = pgTable("comment_likes", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  commentId: integer("comment_id").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  // One like per user and comment (migrations/0003_unique_reactions.sql)
  userCommentUnique: uniqueIndex("comment_likes_user_comment_unique").on(table.userId, table.commentId),
  // Hot-lookup indexes (migrations/0004_hot_indexes.sql)
  commentIdx: index("comment_likes_comment_idx").on(table.commentId),
}));

export const communities = pgTable("communities", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  description: text("description"),
  imageUrl: text("image_url"),
  creatorId: integer("creator_id").notNull(),
  allowedCategories: text("allowed_categories").notNull().default('news,entertainment,discussion'),
  isPrivate: integer("is_private").notNull().default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const communityMembers = pgTable("community_members", {
  id: serial("id").primaryKey(),
  communityId: integer("community_id").notNull(),
  userId: integer("user_id").notNull(),
  role: text("role").notNull().default('member'),
  joinedAt: timestamp("joined_at").notNull().defaultNow(),
}, (table) => ({
  // One membership row per user and community (migrations/0003_community_members_unique.sql)
  communityUserUnique: uniqueIndex("community_members_community_user_unique").on(table.communityId, table.userId),
  // Hot-lookup indexes (migrations/0004_hot_indexes.sql)
  userIdx: index("community_members_user_idx").on(table.userId),
}));

export const communityBans = pgTable("community_bans", {
  id: serial("id").primaryKey(),
  communityId: integer("community_id").notNull(),
  userId: integer("user_id").notNull(),
  reason: text("reason"),
  bannedAt: timestamp("banned_at").notNull().defaultNow(),
});

export const communityJoinRequests = pgTable("community_join_requests", {
  id: serial("id").primaryKey(),
  communityId: integer("community_id").notNull(),
  userId: integer("user_id").notNull(),
  status: text("status").notNull().default('pending'),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const activityLogs = pgTable("activity_logs", {
  id: serial("id").primaryKey(),
  userId: integer("user_id"),
  userEmail: text("user_email"),
  userRole: text("user_role"),
  userUsername: text("user_username"),
  action: text("action").notNull(),
  category: text("category").notNull(),
  subcategory: text("subcategory"),
  targetType: text("target_type"),
  targetId: text("target_id"),
  targetLabel: text("target_label"),
  description: text("description").notNull(),
  metadata: text("metadata").default("{}"),
  oldValue: text("old_value"),
  newValue: text("new_value"),
  ipAddress: text("ip_address"),
  ipCountry: text("ip_country"),
  ipCity: text("ip_city"),
  userAgent: text("user_agent"),
  deviceType: text("device_type"),
  deviceOs: text("device_os"),
  deviceBrowser: text("device_browser"),
  sessionId: text("session_id"),
  deviceFingerprint: text("device_fingerprint"),
  status: text("status").notNull().default("success"),
  severity: text("severity").notNull().default("info"),
  isAnomaly: integer("is_anomaly").default(0),
  anomalyType: text("anomaly_type"),
  anomalyScore: real("anomaly_score"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  // Hot-lookup indexes (migrations/0004_hot_indexes.sql)
  userCreatedIdx: index("activity_logs_user_created_idx").on(table.userId, table.createdAt),
  userActionCreatedIdx: index("activity_logs_user_action_created_idx").on(table.userId, table.action, table.createdAt),
  ipCreatedIdx: index("activity_logs_ip_created_idx").on(table.ipAddress, table.createdAt),
  actionCreatedIdx: index("activity_logs_action_created_idx").on(table.action, table.createdAt),
  categoryCreatedIdx: index("activity_logs_category_created_idx").on(table.category, table.createdAt),
  createdIdx: index("activity_logs_created_idx").on(table.createdAt),
}));

export const anomalyEvents = pgTable("anomaly_events", {
  id: serial("id").primaryKey(),
  userId: integer("user_id"),
  anomalyType: text("anomaly_type").notNull(),
  severity: text("severity").notNull().default("warning"),
  title: text("title").notNull(),
  description: text("description").notNull(),
  evidence: text("evidence").default("{}"),
  triggerValue: real("trigger_value"),
  thresholdValue: real("threshold_value"),
  status: text("status").default("open"),
  resolvedBy: integer("resolved_by"),
  resolvedAt: timestamp("resolved_at"),
  resolutionNote: text("resolution_note"),
  autoAction: text("auto_action"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  // Hot-lookup indexes (migrations/0004_hot_indexes.sql)
  userTypeCreatedIdx: index("anomaly_events_user_type_created_idx").on(table.userId, table.anomalyType, table.createdAt),
  createdIdx: index("anomaly_events_created_idx").on(table.createdAt),
}));

export const bans = pgTable("bans", {
  id: serial("id").primaryKey(),
  banType: text("ban_type").notNull(), 
  userId: integer("user_id"),
  ipAddress: text("ip_address"),
  ipRange: text("ip_range"),
  deviceFingerprint: text("device_fingerprint"),
  reason: text("reason").notNull(),
  severity: text("severity").notNull().default("medium"),
  isPermanent: integer("is_permanent").default(0),
  expiresAt: timestamp("expires_at"),
  isShadow: integer("is_shadow").default(0),
  createdBy: integer("created_by"),
  createdByType: text("created_by_type").default("admin"), 
  anomalyId: integer("anomaly_id"),
  isActive: integer("is_active").default(1),
  revokedBy: integer("revoked_by"),
  revokedAt: timestamp("revoked_at"),
  revokeReason: text("revoke_reason"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
}, (table) => ({
  // Hot-lookup indexes (migrations/0004_hot_indexes.sql)
  userIdx: index("bans_user_idx").on(table.userId),
  ipIdx: index("bans_ip_idx").on(table.ipAddress),
  deviceIdx: index("bans_device_idx").on(table.deviceFingerprint),
}));

export const autoPunishmentRules = pgTable("auto_punishment_rules", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  isActive: integer("is_active").default(1),
  anomalyType: text("anomaly_type").notNull(),
  severityThreshold: text("severity_threshold").notNull().default("high"),
  action: text("action").notNull(),
  actionDurationHours: integer("action_duration_hours"),
  actionReason: text("action_reason").notNull(),
  escalateAfterCount: integer("escalate_after_count").default(1),
  escalationWindowHours: integer("escalation_window_hours").default(24),
  cooldownHours: integer("cooldown_hours").default(1),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
});

export const autoPunishmentExecutions = pgTable("auto_punishment_executions", {
  id: serial("id").primaryKey(),
  ruleId: integer("rule_id"),
  ruleName: text("rule_name").notNull(),
  anomalyId: integer("anomaly_id"),
  userId: integer("user_id"),
  banId: integer("ban_id"),
  actionTaken: text("action_taken").notNull(),
  actionDetail: text("action_detail"),
  success: integer("success").default(1),
  errorMessage: text("error_message"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const tickets = pgTable("tickets", {
  id: serial("id").primaryKey(),
  ticketNumber: text("ticket_number").notNull().unique(),
  createdBy: integer("created_by").notNull(),
  assignedTo: integer("assigned_to"),
  type: text("type"),
  priority: text("priority"),
  title: text("title").notNull(),
  description: text("description").notNull(),
  relatedUserId: integer("related_user_id"),
  relatedPostId: integer("related_post_id"),
  relatedUrl: text("related_url"),
  tags: text("tags"),
  attachments: text("attachments"),
  status: text("status").notNull().default("open"),
  responseTimeSeconds: integer("response_time_seconds"),
  resolutionTimeSeconds: integer("resolution_time_seconds"),
  firstResponseAt: timestamp("first_response_at"),
  resolvedAt: timestamp("resolved_at"),
  closedAt: timestamp("closed_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  deletedAt: timestamp("deleted_at"),
}, (table) => ({
  // Hot-lookup indexes (migrations/0004_hot_indexes.sql)
  createdByIdx: index("tickets_created_by_idx").on(table.createdBy),
  assignedToIdx: index("tickets_assigned_to_idx").on(table.assignedTo),
}));

export const ticketComments = pgTable("ticket_comments", {
  id: serial("id").primaryKey(),
  ticketId: integer("ticket_id").notNull(),
  authorId: integer("author_id").notNull(),
  content: text("content").notNull(),
  isSystem: integer("is_system").notNull().default(0),
  isInternal: integer("is_internal").notNull().default(0),
  changeType: text("change_type"),
  changeFrom: text("change_from"),
  changeTo: text("change_to"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
  updatedAt: timestamp("updated_at").notNull().defaultNow(),
  deletedAt: timestamp("deleted_at"),
});

export const ticketStatusHistory = pgTable("ticket_status_history", {
  id: serial("id").primaryKey(),
  ticketId: integer("ticket_id").notNull(),
  changedBy: integer("changed_by").notNull(),
  fromStatus: text("from_status"),
  toStatus: text("to_status"),
  reason: text("reason"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const systemMetrics = pgTable("system_metrics", {
  id: serial("id").primaryKey(),
  metricName: text("metric_name").notNull(),
  metricValue: real("metric_value").notNull(),
  metricUnit: text("metric_unit"),
  dimensions: text("dimensions").default("{}"),
  periodStart: timestamp("period_start").notNull(),
  periodEnd: timestamp("period_end").notNull(),
  granularity: text("granularity").default("minute"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  // Hot-lookup indexes (migrations/0004_hot_indexes.sql)
  namePeriodIdx: index("system_metrics_name_period_idx").on(table.metricName, table.periodStart),
}));

export const alertRules = pgTable("alert_rules", {
  id: serial("id").primaryKey(),
  name: text("name").notNull(),
  description: text("description"),
  metric: text("metric").notNull(),
  condition: text("condition").notNull(),
  threshold: real("threshold").notNull(),
  windowSeconds: integer("window_seconds").default(300),
  severity: text("severity").notNull().default("warning"),
  isActive: integer("is_active").default(1),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const alertHistory = pgTable("alert_history", {
  id: serial("id").primaryKey(),
  ruleId: integer("rule_id"),
  ruleName: text("rule_name").notNull(),
  severity: text("severity").notNull(),
  title: text("title").notNull(),
  description: text("description").notNull(),
  metricValue: real("metric_value"),
  thresholdValue: real("threshold_value"),
  status: text("status").default("firing"),
  acknowledgedBy: integer("acknowledged_by"),
  acknowledgedAt: timestamp("acknowledged_at"),
  resolvedAt: timestamp("resolved_at"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const bulkActionLogs = pgTable("bulk_action_logs", {
  id: serial("id").primaryKey(),
  performedBy: integer("performed_by").notNull(),
  actionType: text("action_type").notNull(),
  targetType: text("target_type").notNull(),
  targetIds: text("target_ids").notNull(),
  targetCount: integer("target_count").notNull(),
  successCount: integer("success_count").default(0),
  failCount: integer("fail_count").default(0),
  reason: text("reason"),
  metadata: text("metadata").default("{}"),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const notificationPreferences = pgTable("notification_preferences", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  likePost: integer("like_post").notNull().default(1),
  likeComment: integer("like_comment").notNull().default(1),
  commentPost: integer("comment_post").notNull().default(1),
  replyComment: integer("reply_comment").notNull().default(1),
  mentionPost: integer("mention_post").notNull().default(1),
  mentionComment: integer("mention_comment").notNull().default(1),
  newFollower: integer("new_follower").notNull().default(1),
  communityInvite: integer("community_invite").notNull().default(1),
  communityPost: integer("community_post").notNull().default(1),
  postMilestone: integer("post_milestone").notNull().default(1),
  systemAnnouncement: integer("system_announcement").notNull().default(1),
  browserNotifications: integer("browser_notifications").notNull().default(1),
  updatedAt: timestamp("updated_at"),
});

export const themes = pgTable("themes", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  name: text("name").notNull(),
  colors: text("colors").notNull(),
  createdAt: timestamp("created_at").notNull().defaultNow(),
});

export const adminSettings = pgTable("admin_settings", {
  id: serial("id").primaryKey(),
  category: text("category").notNull(),
  key: text("key").notNull(),
  label: text("label").notNull(),
  description: text("description"),
  value: text("value"),
  valueType: text("value_type").notNull().default("string"),
  isSensitive: integer("is_sensitive").default(0),
  isReadonly: integer("is_readonly").default(0),
  updatedBy: integer("updated_by"),
  updatedAt: timestamp("updated_at"),
});

export const creatorAnalytics = pgTable("creator_analytics", {
  id: serial("id").primaryKey(),
  userId: integer("user_id").notNull(),
  snapshotDate: text("snapshot_date").notNull(),
  newPosts: integer("new_posts").default(0),
  totalPosts: integer("total_posts").default(0),
  newFollowers: integer("new_followers").default(0),
  totalFollowers: integer("total_followers").default(0),
  postLikesReceived: integer("post_likes_received").default(0),
  postCommentsReceived: integer("post_comments_received").default(0),
  totalReach: integer("total_reach").default(0),
  engagementScore: real("engagement_score").default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  userDateUnique: unique("creator_analytics_user_date_unique").on(table.userId, table.snapshotDate),
}));

export const communityAnalytics = pgTable("community_analytics", {
  id: serial("id").primaryKey(),
  communityId: integer("community_id").notNull(),
  snapshotDate: text("snapshot_date").notNull(),
  newMembers: integer("new_members").default(0),
  totalMembers: integer("total_members").default(0),
  newPosts: integer("new_posts").default(0),
  totalPosts: integer("total_posts").default(0),
  activeMembers: integer("active_members").default(0),
  engagementScore: real("engagement_score").default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  communityDateUnique: unique("community_analytics_community_date_unique").on(table.communityId, table.snapshotDate),
}));

export const analyticsSnapshots = pgTable("analytics_snapshots", {
  id: serial("id").primaryKey(),
  snapshotDate: text("snapshot_date").notNull(),
  snapshotHour: integer("snapshot_hour"),
  granularity: text("granularity").notNull().default('day'),
  newUsers: integer("new_users").default(0),
  totalUsers: integer("total_users").default(0),
  activeUsersDay: integer("active_users_day").default(0),
  activeUsersWeek: integer("active_users_week").default(0),
  activeUsersMonth: integer("active_users_month").default(0),
  newPosts: integer("new_posts").default(0),
  newComments: integer("new_comments").default(0),
  newLikes: integer("new_likes").default(0),
  newFollows: integer("new_follows").default(0),
  newCommunities: integer("new_communities").default(0),
  engagementRate: real("engagement_rate").default(0),
  d1Retention: real("d1_retention").default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  dateHourGranularityUnique: unique("analytics_snapshots_date_hour_granularity_unique")
    .on(table.snapshotDate, table.snapshotHour, table.granularity)
    .nullsNotDistinct(),
}));

export const moderatorPerformanceSnapshots = pgTable("moderator_performance_snapshots", {
  id: serial("id").primaryKey(),
  moderatorId: integer("moderator_id").notNull(),
  moderatorUsername: text("moderator_username").notNull(),
  moderatorRole: text("moderator_role").notNull(),
  snapshotDate: text("snapshot_date").notNull(),
  period: text("period").notNull().default('day'),
  reportsResolved: integer("reports_resolved").default(0),
  reportsDismissed: integer("reports_dismissed").default(0),
  reportsTotalHandled: integer("reports_total_handled").default(0),
  avgReportResolutionS: integer("avg_report_resolution_s").default(0),
  ticketsResolved: integer("tickets_resolved").default(0),
  ticketsCommented: integer("tickets_commented").default(0),
  avgTicketResponseS: integer("avg_ticket_response_s").default(0),
  avgTicketResolutionS: integer("avg_ticket_resolution_s").default(0),
  totalAdminActions: integer("total_admin_actions").default(0),
  userBans: integer("user_bans").default(0),
  userUnbans: integer("user_unbans").default(0),
  contentRemovals: integer("content_removals").default(0),
  performanceScore: real("performance_score").default(0),
  createdAt: timestamp("created_at").notNull().defaultNow(),
}, (table) => ({
  moderatorDatePeriodUnique: unique("moderator_performance_snapshots_mod_date_period_unique")
    .on(table.moderatorId, table.snapshotDate, table.period),
}));

// Zod request schemas live in ./validation (no drizzle there, the browser imports it); re-exported here for the server.
export * from "./validation";

// Admin API request schemas: server only. They stay out of ./validation because the browser bundles that module
// in full (zod schema objects cannot be tree-shaken), and these would describe the admin API to every visitor.
/** Admin group create; `permissions` is validated against the known permission names in the route. */
export const insertAdminGroupSchema = z.object({
  name: reqText(50, 1),
  description: z.union([reqText(500), z.null()]).optional(),
  permissions: z.union([z.string().max(2000), z.array(z.string().max(50)).max(50)]),
  // #rgb or #rrggbb, stored as #rrggbb (the UI appends alpha digits, e.g. `${color}20`)
  color: z.string().trim().regex(/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/, "Invalid color")
    .transform((c) => (c.length === 4 ? `#${c[1]}${c[1]}${c[2]}${c[2]}${c[3]}${c[3]}` : c))
    .optional(),
});
export const AUTO_PUNISHMENT_ACTIONS = ["warn", "freeze", "shadow_ban", "temp_ban", "permanent_ban", "ip_ban", "hardware_ban"] as const;
export const insertAutoPunishmentRuleSchema = z.object({
  name: reqText(100, 1),
  description: z.union([reqText(1000), z.null()]).optional(),
  isActive: reqFlag.optional(),
  anomalyType: reqText(100, 1),
  severityThreshold: z.enum(["low", "medium", "high", "critical"]).optional(),
  action: z.enum(AUTO_PUNISHMENT_ACTIONS),
  actionDurationHours: z.union([reqInt(1, 87600), z.null()]).optional(),
  actionReason: reqText(500, 1),
  escalateAfterCount: reqInt(1, 1000).optional(),
  escalationWindowHours: reqInt(1, 8760).optional(),
  cooldownHours: reqInt(0, 8760).optional(),
});
// Helper: accept boolean OR number for SQLite-style integer-boolean columns
const boolOrInt = z.union([z.boolean(), z.number()])
  .transform(v => (typeof v === "boolean" ? (v ? 1 : 0) : v))
  .optional();

// Fields an admin may edit on a user. Who may change role/isAdmin/adminGroupId or touch owners is decided
// in server/routes/admin.ts. id, password and createdAt are never accepted.
const reqOptionalText = (max: number) => z.union([reqText(max), z.null()]).optional().transform((v) => (v === "" ? null : v));
export const adminUpdateUserSchema = z.object({
  username: z.string().trim().min(3).max(30).regex(/^[a-zA-Z0-9_.-]+$/, "Only letters, numbers, '.', '_' and '-' are allowed").optional(),
  email: z.string().trim().max(254).email().optional(),
  displayName: reqOptionalText(100), // same limit as the profile edit (updateProfileSchema)
  bio: reqOptionalText(500),
  location: reqOptionalText(100),
  website: reqOptionalText(200),
  avatarUrl: reqOptionalText(2048),
  profilePictureUrl: reqOptionalText(2048),
  coverUrl: reqOptionalText(2048),
  karma: reqInt(-1_000_000, 1_000_000).optional(),
  role: z.enum(["user", "admin", "owner"]).optional(),
  isAdmin: reqFlag.optional(),
  verified: reqFlag.optional(),
  emailVerified: reqFlag.optional(),
  isPrivate: reqFlag.optional(),
  isFrozen: reqFlag.optional(),
  isShadowBanned: reqFlag.optional(),
  frozenUntil: z
    .union([z.string().max(40), z.null()])
    .optional()
    .transform((v, ctx) => {
      if (v === undefined || v === null || v === "") return v === "" ? null : v;
      const d = new Date(v);
      if (Number.isNaN(d.getTime()) || d.getUTCFullYear() < 1970 || d.getUTCFullYear() > 9999) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Invalid date" });
        return z.NEVER;
      }
      return d;
    }),
  freezeReason: reqOptionalText(500),
  adminGroupId: z.union([reqInt(1, 2_147_483_647), z.null()]).optional(),
});
export const REPORT_STATUSES = ["pending", "resolved", "rejected"] as const;
export const adminUpdateReportSchema = z.object({ status: z.enum(REPORT_STATUSES) });

// Types
export type User = typeof users.$inferSelect;
export type InsertUser = typeof users.$inferInsert;
export type Post = typeof posts.$inferSelect;
export type Comment = typeof comments.$inferSelect;
export type Message = typeof messages.$inferSelect;
export type TicketComment = typeof ticketComments.$inferSelect;
export type TicketStatusHistory = typeof ticketStatusHistory.$inferSelect;
export type Report = typeof reports.$inferSelect;
export type Notification = typeof notifications.$inferSelect;
export type AdminGroup = typeof adminGroups.$inferSelect;
export type InsertAdminGroup = typeof adminGroups.$inferInsert;
export type ActivityLog = typeof activityLogs.$inferSelect;
export type AnomalyEvent = typeof anomalyEvents.$inferSelect;
export type Ban = typeof bans.$inferSelect;
export type AutoPunishmentRule = typeof autoPunishmentRules.$inferSelect;
export type AutoPunishmentExecution = typeof autoPunishmentExecutions.$inferSelect;
export type Theme = typeof themes.$inferSelect;
export type InsertTheme = typeof themes.$inferInsert;
export type NotificationPreferences = typeof notificationPreferences.$inferSelect;
export type AdminSetting = typeof adminSettings.$inferSelect;
export type AnalyticsSnapshot = typeof analyticsSnapshots.$inferSelect;
export type CreatorAnalytics = typeof creatorAnalytics.$inferSelect;
export type CommunityAnalytics = typeof communityAnalytics.$inferSelect;
export type ModeratorPerformanceSnapshot = typeof moderatorPerformanceSnapshots.$inferSelect;
export type Ticket = typeof tickets.$inferSelect;
export type Community = typeof communities.$inferSelect;
export type InsertCommunity = typeof communities.$inferInsert;
export type CommunityMember = typeof communityMembers.$inferSelect;
export type CommunityBan = typeof communityBans.$inferSelect;
