import { storage } from "../storage";

/**
 * SEC-006: site-wide content and community moderation (deleting others' posts/comments, staff powers inside
 * communities, reading private communities and shadow-banned content) is a group permission, not the bare
 * admin role: owners, and admins whose group holds "reports" (the content-moderation permission, the same one
 * the reports queue and POST /api/admin/bulk/posts need). An admin without that permission is an ordinary user here.
 */
export const CONTENT_MODERATION_PERMISSION = "reports";

export async function canActAsCommunityStaff(user: any): Promise<boolean> {
    if (!user) return false;
    if (user.role === "owner") return true;
    if (user.role !== "admin") return false;
    return (await permissionsOf(user)).has(CONTENT_MODERATION_PERMISSION);
}

/**
 * SEC-006/SEC-013: may `actor` delete content written by `author`? Authors always may delete their own content.
 * Everybody else needs content-moderation rights (canActAsCommunityStaff) and the account hierarchy of SEC-002:
 * owners' content only by owners, an admin's content only by staff holding every permission that admin holds.
 * `author` is the author's current row (undefined for deleted accounts: then only the moderation right counts).
 */
export async function mayDeleteContent(
    actor: any,
    author: { id: number; role: string; adminGroupId?: number | null } | null | undefined,
): Promise<boolean> {
    if (!actor) return false;
    if (author && author.id === actor.id) return true;
    if (!(await canActAsCommunityStaff(actor))) return false;
    if (!author || actor.role === "owner") return true;
    return (await accountActionDenial(actor, author, "edit")) === null;
}

/**
 * Admin group permissions. Must match the ids offered by the admin UI
 * (client/src/components/admin/GroupsManagement.tsx AVAILABLE_PERMISSIONS) and the `permission` of the
 * sidebar entries (client/src/components/layout/AppSidebar.tsx).
 */
export const ADMIN_PERMISSIONS = [
    "dashboard",
    "users",
    "reports",
    "groups",
    "security",
    "auto_punishment",
    "logs",
    "analytics",
    "performance",
    "tickets",
    "stress_test",
    "settings",
] as const;
export type AdminPermission = (typeof ADMIN_PERMISSIONS)[number];

export const isKnownPermission = (p: unknown): p is AdminPermission =>
    typeof p === "string" && (ADMIN_PERMISSIONS as readonly string[]).includes(p);

/** Parses a group's stored permission list (JSON text or array); unknown entries are dropped. */
export function parsePermissionList(raw: unknown): AdminPermission[] {
    let list: unknown = raw;
    if (typeof raw === "string") {
        try { list = JSON.parse(raw); } catch { return []; }
    }
    return Array.isArray(list) ? Array.from(new Set(list.filter(isKnownPermission))) : [];
}

/**
 * The group permissions a user currently holds: owners hold all of them, admins those of their group,
 * everybody else none. Reads the group fresh from the database so changes apply immediately.
 */
export async function permissionsOf(user: any): Promise<Set<AdminPermission>> {
    if (!user) return new Set();
    if (user.role === "owner") return new Set(ADMIN_PERMISSIONS);
    if (user.role !== "admin" || !user.adminGroupId) return new Set();
    const group = await storage.getAdminGroup(user.adminGroupId);
    return new Set(group ? parsePermissionList(group.permissions) : []);
}

/** Same rule as the hasPermission middleware, for checks inside handlers and services. */
export async function userHasPermission(user: any, permission: AdminPermission): Promise<boolean> {
    if (!user) return false;
    if (user.role === "owner") return true;
    return (await permissionsOf(user)).has(permission);
}

/** true when every permission in `wanted` is also held by the caller (nobody may hand out more than they have). */
export async function holdsAll(user: any, wanted: Iterable<string>): Promise<boolean> {
    if (user?.role === "owner") return true;
    const mine = await permissionsOf(user);
    return Array.from(wanted).every((p) => mine.has(p as AdminPermission));
}

/**
 * What a staff member does to an account:
 * - "edit": profile fields (name, email, bio, verified …)
 * - "sanction": setting or lifting freeze, shadow ban or karma
 * - "ban" / "unban": account bans (also bulk)
 * - "delete": deleting the account
 * - "group": changing the account's admin group
 */
export type AccountAction = "edit" | "sanction" | "ban" | "unban" | "delete" | "group";

export interface AccountActionDenial {
    status: 403;
    body: { error: string; code: string };
}

const deny = (error: string, code: string): AccountActionDenial => ({ status: 403, body: { error, code } });

const SELF_CODES: Record<AccountAction, [string, string]> = {
    edit: ["You cannot change your own account here", "SELF_ACTION"],
    sanction: ["You cannot change sanctions on your own account", "SELF_SANCTION"],
    ban: ["You cannot ban yourself", "SELF_BAN"],
    unban: ["You cannot lift sanctions on your own account", "SELF_SANCTION"],
    delete: ["You cannot delete your own account here", "SELF_DELETE"],
    group: ["You cannot change your own admin group", "SELF_GROUP_CHANGE"],
};

/**
 * The one rule for staff actions on accounts (SEC-002). Returns null when allowed, else the 403 answer.
 * - Nobody sanctions, bans, unbans or deletes their own account; non-owners do nothing to their own account
 *   through staff tools (an owner may still edit their own profile fields and group).
 * - Only owners act on owner accounts.
 * - An admin acts on another admin only when holding every permission the target holds.
 * `target` must be the current database row (role, adminGroupId).
 */
export async function accountActionDenial(
    actor: any,
    target: { id: number; role: string; adminGroupId?: number | null },
    action: AccountAction,
): Promise<AccountActionDenial | null> {
    if (!actor || (actor.role !== "owner" && actor.role !== "admin")) return deny("Forbidden", "FORBIDDEN");
    const actorIsOwner = actor.role === "owner";
    if (target.id === actor.id) {
        if (actorIsOwner && (action === "edit" || action === "group")) return null;
        const [error, code] = SELF_CODES[action];
        return deny(error, code);
    }
    if (actorIsOwner) return null;
    if (target.role === "owner") return deny("Only owners can change owner accounts", "OWNER_PROTECTED");
    if (target.role === "admin" && !(await holdsAll(actor, await permissionsOf(target)))) {
        return deny("You cannot act on an admin who holds permissions you do not have", "RANK_PROTECTED");
    }
    return null;
}

/**
 * SEC-021: whether an IP or device ban applies to the signed-in account `user`. Such a ban hits everyone behind
 * the address/device, so it binds only accounts its creator could have banned directly: never owners, staff only
 * when the creator passes the SEC-002 hierarchy (bans without a human creator never bind staff).
 */
export async function ipOrDeviceBanBinds(ban: { createdBy: number | null }, user: { id: number; role: string; adminGroupId?: number | null }): Promise<boolean> {
    if (user.role === "owner") return false;
    if (user.role !== "admin") return true;
    const creator = ban.createdBy ? await storage.getUser(ban.createdBy) : undefined;
    if (!creator) return false;
    return (await accountActionDenial(creator, user, "ban")) === null;
}

/** Boolean form of accountActionDenial. */
export async function canActOnAccount(actor: any, target: { id: number; role: string; adminGroupId?: number | null }, action: AccountAction = "edit"): Promise<boolean> {
    return (await accountActionDenial(actor, target, action)) === null;
}

/**
 * Lifting a ban: besides the account rule for the banned user (if any), a ban an owner placed is lifted
 * by owners only. `creatorRole` is the current role of the ban's creator (null for system bans).
 */
export function banLiftDenial(actor: any, creatorRole: string | null | undefined): AccountActionDenial | null {
    if (actor?.role !== "owner" && creatorRole === "owner") return deny("Only owners can lift a ban placed by an owner", "OWNER_BAN");
    return null;
}
