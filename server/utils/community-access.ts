import type { Request } from "express";
import { storage } from "../storage";
import { connections, broadcastMessage, sendToUser } from "../services/websocket";
import { canActAsCommunityStaff } from "./permissions";

/**
 * Site staff inside communities (SEC-006): owners and admins holding the content-moderation permission
 * (permissions.ts canActAsCommunityStaff). The bare admin role without that permission is an ordinary user here.
 */
const isStaff = canActAsCommunityStaff;

/**
 * Who may see content of a community: everyone for public ones; for private ones only members and site staff.
 * `communityId` null/undefined means "not in a community" → visible.
 */
export async function canViewCommunity(user: any, communityId: number | null | undefined): Promise<boolean> {
  if (!communityId) return true;
  const community = await storage.getCommunity(communityId);
  if (!community) return false;
  if (!community.isPrivate) return true;
  if (!user) return false;
  if (await isStaff(user)) return true;
  return !!(await storage.getCommunityMember(communityId, user.id));
}

/** Who may post, comment or react in a community: members that are not banned (site staff always). */
export async function canParticipateInCommunity(user: any, communityId: number | null | undefined): Promise<boolean> {
  if (!communityId) return true;
  if (!user) return false;
  const community = await storage.getCommunity(communityId);
  if (!community) return false;
  if (await isStaff(user)) return true;
  if (await storage.isUserBannedFromCommunity(communityId, user.id)) return false;
  return !!(await storage.getCommunityMember(communityId, user.id));
}

/** Ids of private communities the user may not see — for filtering lists. */
export async function hiddenCommunityIds(user: any): Promise<Set<number>> {
  if (await isStaff(user)) return new Set();
  const memberOf = new Set<number>(user ? (await storage.getUserCommunities(user.id)).map((c: any) => c.id) : []);
  const hidden = new Set<number>();
  // Page through all communities (getCommunities is paginated)
  for (let offset = 0; ; offset += 500) {
    const page = (await storage.getCommunities({ limit: 500, offset })) as any[];
    for (const c of page) if (c.isPrivate && !memberOf.has(c.id)) hidden.add(c.id);
    if (page.length < 500) break;
  }
  return hidden;
}

// ---------------------------------------------------------------------------------------------
// Post / comment visibility. One rule for every read path (detail, lists, profile lists, saved, liked):
//  - posts of a private community: members and site staff only
//  - content of shadow-banned authors: only the author themselves (and other shadow-banned viewers)
//  - content of private accounts ("only members can see your content"): logged-in users only (SEC-011)

type PostLike = { authorId: number; communityId: number | null };
type CommentLike = { authorId: number; postId: number };

/** Whether the requesting user is shadow-banned (ban-check middleware flag or the users column). */
export function viewerIsShadowBanned(req: Request): boolean {
  return (req as any).isShadowBanned === true || !!(req.user as any)?.isShadowBanned;
}

/**
 * Which accounts counts (comments, likes, followers) and follower lists include for this viewer: everyone
 * for site staff and shadow-banned viewers (they see shadow-banned content anyway), otherwise everyone but
 * shadow-banned accounts — except the viewer themselves.
 */
export type ShadowScope = { includeShadowBanned: boolean; viewerId?: number };
export async function shadowCountScope(req: Request): Promise<ShadowScope> {
  const viewer = req.isAuthenticated?.() ? (req.user as any) : undefined;
  return { includeShadowBanned: viewerIsShadowBanned(req) || (await isStaff(viewer)), viewerId: viewer?.id };
}

/** The logged-in user of a request, or undefined for anonymous visitors. */
const requestViewer = (req: Request): any => (req.isAuthenticated?.() ? req.user : undefined);

/**
 * A private account's content ("only members can see your content") is for logged-in users only: hidden from
 * anonymous visitors (`viewer` undefined).
 */
export function hidesPrivateAccount(viewer: any, author: { isPrivate?: unknown } | undefined | null): boolean {
  return !viewer && !!author?.isPrivate;
}

/**
 * Author ids among `authorIds` whose content is hidden from `viewer` (undefined = anonymous): by a shadow ban
 * (`viewerShadowBanned` also covers the ban-check middleware flag of a request) or because the account is
 * private and the viewer is not logged in.
 */
async function hiddenAuthorsFor(viewer: any, viewerShadowBanned: boolean, authorIds: number[]): Promise<Set<number>> {
  const seesShadow = viewerShadowBanned || (await isStaff(viewer));
  if (seesShadow && viewer) return new Set();
  const viewerId = viewer?.id;
  const ids = Array.from(new Set(authorIds)).filter((id) => id && id !== viewerId);
  if (ids.length === 0) return new Set();
  const authors = await storage.getUsersByIds(ids);
  return new Set(
    authors
      .filter((u: any) => (!seesShadow && !!u.isShadowBanned) || hidesPrivateAccount(viewer, u))
      .map((u: any) => u.id),
  );
}

/** Author ids among `authorIds` whose content is hidden from this viewer (shadow ban, private account). */
async function hiddenAuthors(req: Request, authorIds: number[]): Promise<Set<number>> {
  return hiddenAuthorsFor(requestViewer(req), viewerIsShadowBanned(req), authorIds);
}

/**
 * Drops items (posts, comments) whose author is hidden from the viewer: shadow-banned (unless the viewer may
 * still see them) or a private account and the viewer is anonymous.
 */
export async function filterShadowHidden<T extends { authorId: number }>(req: Request, items: T[]): Promise<T[]> {
  if (items.length === 0) return items;
  const shadow = await hiddenAuthors(req, items.map((i) => i.authorId));
  return shadow.size ? items.filter((i) => !shadow.has(i.authorId)) : items;
}

/** May the requesting user read this post (and its comments)? */
export async function canViewPost(req: Request, post: PostLike): Promise<boolean> {
  if (!(await canViewCommunity(req.user, post.communityId))) return false;
  return !(await hiddenAuthors(req, [post.authorId])).has(post.authorId);
}

/**
 * The same rule for a user who is not the requester, e.g. the recipient of a notification or WebSocket push:
 * may `user` (undefined = anonymous) read this post?
 */
export async function canUserViewPost(user: any, post: PostLike): Promise<boolean> {
  if (!(await canViewCommunity(user, post.communityId))) return false;
  return !(await hiddenAuthorsFor(user, !!user?.isShadowBanned, [post.authorId])).has(post.authorId);
}

/** May `user` read this comment of `post`: the post must be visible and the comment's author not hidden. */
export async function canUserViewComment(user: any, comment: { authorId: number }, post: PostLike): Promise<boolean> {
  if (!(await canUserViewPost(user, post))) return false;
  return !(await hiddenAuthorsFor(user, !!user?.isShadowBanned, [comment.authorId])).has(comment.authorId);
}

/**
 * May the requesting user comment on / react to / like comments of this post? It must be visible to them and
 * they must not be banned from its community (site staff always may).
 */
export async function canInteractWithPost(req: Request, post: PostLike): Promise<"ok" | "not_found" | "banned"> {
  if (!(await canViewPost(req, post))) return "not_found";
  const user = req.user as any;
  if (post.communityId && user && !(await isStaff(user)) && (await storage.isUserBannedFromCommunity(post.communityId, user.id))) {
    return "banned";
  }
  return "ok";
}

/** Drops posts the requesting user may not see (private communities, hidden authors). Keeps the order. */
export async function filterVisiblePosts<T extends PostLike>(req: Request, posts: T[]): Promise<T[]> {
  if (posts.length === 0) return posts;
  const hidden = posts.some((p) => p.communityId) ? await hiddenCommunityIds(req.user) : new Set<number>();
  const shadow = await hiddenAuthors(req, posts.map((p) => p.authorId));
  return posts.filter((p) => !(p.communityId && hidden.has(p.communityId)) && !shadow.has(p.authorId));
}

/**
 * Drops comments the requesting user may not see: comments on posts they cannot see (private community,
 * hidden post author, deleted post) and comments of hidden authors (shadow ban, private account).
 */
export async function filterVisibleComments<T extends CommentLike>(req: Request, comments: T[]): Promise<T[]> {
  if (comments.length === 0) return comments;
  const posts = await storage.getContentStore().getPostsByIds(Array.from(new Set(comments.map((c) => c.postId))));
  const visiblePostIds = new Set((await filterVisiblePosts(req, posts)).map((p) => p.id));
  const shadow = await hiddenAuthors(req, comments.map((c) => c.authorId));
  return comments.filter((c) => visiblePostIds.has(c.postId) && !shadow.has(c.authorId));
}

/**
 * Sends a WebSocket event about a post only to users who may see it: everyone for posts outside private
 * communities, members and site staff for private ones. The event itself must carry ids only, never content —
 * clients fetch the content through the authorised HTTP routes.
 */
export async function broadcastAboutPost(post: PostLike, message: string, actorId: number = post.authorId): Promise<void> {
  const community = post.communityId ? await storage.getCommunity(post.communityId) : undefined;
  // Content of a shadow-banned author (a post, or a comment by `actorId`): only the author themselves, staff
  // and other shadow-banned users hear about it — like they are the only ones who can load it.
  const ids = Array.from(new Set([post.authorId, actorId].filter(Boolean)));
  const shadowAuthors = new Set(
    ids.length ? (await storage.getUsersByIds(ids)).filter((u: any) => !!u.isShadowBanned).map((u: any) => u.id) : [],
  );
  if (!community?.isPrivate && shadowAuthors.size === 0) {
    broadcastMessage(message);
    return;
  }
  const userIds = Array.from(connections.keys());
  if (userIds.length === 0) return;
  const users = new Map((await storage.getUsersByIds(userIds)).map((u: any) => [u.id, u]));
  for (const userId of userIds) {
    const user = users.get(userId);
    if (!user) continue;
    const staff = await isStaff(user);
    if (shadowAuthors.size > 0 && !staff && !user.isShadowBanned && !shadowAuthors.has(userId)) continue;
    if (community?.isPrivate && !staff && !(await storage.getCommunityMember(community.id, userId))) continue;
    sendToUser(userId, message);
  }
}
