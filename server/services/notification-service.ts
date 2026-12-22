import { storage } from "../storage";
import { sendToUser } from "./websocket";
import type { Notification} from "@shared/schema";
import { User } from "@shared/schema";
import { logger } from "../logger";
import { canUserViewPost, canUserViewComment } from "../utils/community-access";
import { canActAsCommunityStaff } from "../utils/permissions";

export type NotificationType = 
  | "new_follower"
  | "new_message"
  | "like_post"
  | "like_comment"
  | "comment_post"
  | "comment_reply"
  | "mention_post"
  | "mention_comment"
  | "community_invite"
  | "community_join_request"
  | "community_join_approved"
  | "community_kick"
  | "report_resolved"
  | "report_rejected"
  | "system_announcement"
  | "system_warning";

export interface NotificationPayload {
  userId: number;
  actorId?: number;
  type: NotificationType;
  postId?: number;
  commentId?: number;
  communityId?: number;
  title?: string;
  message?: string;
  preview?: string;
  actionUrl?: string;
  groupKey?: string;
}

class NotificationService {
  /**
   * Primary method to create and push a notification
   */
  async notify(payload: NotificationPayload): Promise<Notification | null> {
    try {
      const recipient = await storage.getUser(payload.userId);
      if (!recipient) return null;

      // 0. A shadow-banned actor must not reach anybody: their comments, likes, mentions and follows stay
      // invisible, so they create no notification (other than for staff and other shadow-banned users,
      // who can see that content).
      if (payload.actorId && payload.actorId !== payload.userId) {
        const actor = await storage.getUser(payload.actorId);
        if (actor?.isShadowBanned && !(recipient.isShadowBanned || (await canActAsCommunityStaff(recipient)))) {
          logger.debug(`Notification from a shadow-banned actor suppressed`, { type: payload.type });
          return null;
        }
      }

      // 0b. A notification about a post or comment only goes to a recipient who may read that content right
      // now (SEC-010): the same rule as the read routes (private communities, shadow bans). Mentioned outsiders,
      // kicked or banned authors get nothing – neither the stored notification nor the WebSocket push.
      if (!(await this.recipientMaySee(payload, recipient))) {
        logger.debug(`Notification about content the recipient cannot see suppressed`, { type: payload.type });
        return null;
      }

      // 1. Check user preferences
      const preferences = await storage.getNotificationPreferences(payload.userId);
      if (!this.shouldNotify(payload.type, preferences)) {
        logger.debug(`Notification suppressed by user preferences`, { userId: payload.userId, type: payload.type });
        return null;
      }

      // 2. Persist to database
      const notification = await storage.createNotification(payload);

      // 3. Push in real-time if user is online
      const pushPayload = await this.formatPushPayload(notification);
      sendToUser(payload.userId, JSON.stringify({
        type: "notification",
        data: pushPayload
      }));

      return notification;
    } catch (error) {
      logger.error('business', "Error creating notification", error, { payload });
      return null;
    }
  }

  /**
   * Specialized method for mention detection
   */
  async notifyMentions(content: string, actorId: number, options: { postId?: number, commentId?: number }) {
    const mentionRegex = /@([a-zA-Z0-9_]+)/g;
    const matches = content.matchAll(mentionRegex);
    const notifiedUserIds = new Set<number>();

    for (const match of matches) {
      const username = match[1];
      try {
        const user = await storage.getUserByUsername(username);
        if (user && user.id !== actorId && !notifiedUserIds.has(user.id)) {
          await this.notify({
            userId: user.id,
            actorId,
            type: options.commentId ? "mention_comment" : "mention_post",
            postId: options.postId,
            commentId: options.commentId,
            preview: content.slice(0, 100),
            actionUrl: options.commentId ? `/post/${options.postId}#comment-${options.commentId}` : `/post/${options.postId}`
          });
          notifiedUserIds.add(user.id);
        }
      } catch (err) {
        logger.error('business', `Failed to notify mention for @${username}`, err, { actorId });
      }
    }
  }

  /** Whether the recipient may read the post / comment the notification is about (true if it is about neither). */
  private async recipientMaySee(payload: NotificationPayload, recipient: User): Promise<boolean> {
    if (!payload.postId && !payload.commentId) return true;
    const comment = payload.commentId ? await storage.getComment(payload.commentId) : undefined;
    if (payload.commentId && !comment) return false;
    const postId = comment?.postId ?? payload.postId;
    if (payload.postId && comment && comment.postId !== payload.postId) return false;
    const post = postId ? await storage.getPost(postId) : undefined;
    if (!post) return false;
    return comment ? canUserViewComment(recipient, comment, post) : canUserViewPost(recipient, post);
  }

  /**
   * Private helper to check preferences
   */
  private shouldNotify(type: NotificationType, prefs: any): boolean {
    switch (type) {
      case "like_post": return prefs.likePost;
      case "like_comment": return prefs.likeComment;
      case "comment_post": return prefs.commentPost;
      case "comment_reply": return prefs.replyComment;
      case "mention_post": return prefs.mentionPost;
      case "mention_comment": return prefs.mentionComment;
      case "new_follower": return prefs.newFollower;
      case "community_invite": return prefs.communityInvite;
      case "community_join_approved": return prefs.communityInvite;
      case "community_join_request": return prefs.communityInvite;
      case "system_announcement": return prefs.systemAnnouncement;
      default: return true; // System defaults
    }
  }

  /**
   * Formats payload with actor data for frontend
   */
  private async formatPushPayload(notification: Notification) {
    let actor = null;
    if (notification.actorId) {
      const user = await storage.getUser(notification.actorId);
      if (user) {
        actor = {
          id: user.id,
          username: user.username,
          profilePictureUrl: user.profilePictureUrl
        };
      }
    }

    return {
      ...notification,
      actor
    };
  }
}

export const notificationService = new NotificationService();
