import { storage } from "../storage";
import { mayDeleteContent } from "../utils/permissions";

/**
 * SEC-013: the one way staff tools delete posts and comments of other people (report resolution, bulk delete).
 * Same rule as the content routes (SEC-006 mayDeleteContent): content-moderation permission plus the account
 * hierarchy of SEC-002, so owners' content is deleted by owners only and an admin's content only by staff
 * holding every permission that admin holds.
 */
export type ContentTarget = { kind: "post" | "comment"; id: number };
export type StaffDeleteCheck = "ok" | "forbidden" | "not_found";

/** Whether `actor` may delete the target ("not_found" when it no longer exists). */
export async function checkStaffDelete(actor: unknown, target: ContentTarget): Promise<StaffDeleteCheck> {
  const content = target.kind === "post" ? await storage.getPost(target.id) : await storage.getComment(target.id);
  if (!content) return "not_found";
  const author = content.authorId ? await storage.getUser(content.authorId) : undefined;
  return (await mayDeleteContent(actor, author)) ? "ok" : "forbidden";
}

/** Checks and deletes; returns what happened. */
export async function staffDeleteContent(actor: unknown, target: ContentTarget): Promise<StaffDeleteCheck> {
  const check = await checkStaffDelete(actor, target);
  if (check !== "ok") return check;
  if (target.kind === "post") await storage.deletePost(target.id);
  else await storage.deleteComment(target.id);
  return "ok";
}

/** The content a report is about (a discussion is a post), or null for a report without target. */
export function reportTarget(report: { postId?: number | null; discussionId?: number | null; commentId?: number | null }): ContentTarget | null {
  const postId = report.discussionId ?? report.postId;
  if (postId) return { kind: "post", id: postId };
  if (report.commentId) return { kind: "comment", id: report.commentId };
  return null;
}
