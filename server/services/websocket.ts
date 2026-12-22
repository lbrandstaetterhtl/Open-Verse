import { WebSocket, type WebSocketServer } from 'ws';
import { logger } from '../logger';

/** What a socket was opened with: its session, and the client address and device id at the upgrade. */
export interface SocketInfo {
    sessionId?: string;
    ip?: string;
    deviceId?: string;
}

/**
 * Decides whether a socket may still receive the user's events (session still in the store, current password,
 * account exists and is not banned, no IP/device ban, idle and absolute session limits). Returns the reason to
 * close it, or null while it is valid. Registered by server/routes/index.ts (setSocketValidator).
 */
export type SocketValidator = (userId: number, info: SocketInfo) => Promise<string | null>;

let validator: SocketValidator | null = null;

export function setSocketValidator(fn: SocketValidator) {
    validator = fn;
}

/** Close code for a socket whose session is no longer valid (the client reconnects, the upgrade then fails). */
const SESSION_ENDED = 4001;

/**
 * The open sockets of one user (one per browser tab), each remembered with the session it was opened with.
 * It answers `readyState` and `send` like a single socket, so callers that look up a user and send to "the"
 * socket reach every tab.
 */
export class UserSockets {
    private readonly sockets = new Map<WebSocket, SocketInfo>();
    /** Running validation per socket, so a burst of events to one user is checked once. */
    private readonly checks = new Map<WebSocket, Promise<boolean>>();
    /** Sends to this user, in order (each waits for its validation). */
    private queue: Promise<void> = Promise.resolve();

    constructor(private readonly userId: number) {}

    add(ws: WebSocket, info: SocketInfo = {}) {
        this.sockets.set(ws, info);
    }

    delete(ws: WebSocket) {
        this.sockets.delete(ws);
        this.checks.delete(ws);
    }

    get size() {
        return this.sockets.size;
    }

    /** OPEN when at least one of the user's sockets is open. */
    get readyState(): number {
        let state: number = WebSocket.CLOSED;
        this.sockets.forEach((_info, ws) => {
            if (ws.readyState === WebSocket.OPEN) state = WebSocket.OPEN;
        });
        return state;
    }

    /** Without re-validation: only for public events (broadcastMessage). */
    sendUnchecked(message: string) {
        this.sockets.forEach((_info, ws) => {
            if (ws.readyState === WebSocket.OPEN) ws.send(message);
        });
    }

    /**
     * SEC-022: the user's own events (notifications with previews, staff events) only reach sockets whose
     * session is still valid at the moment of sending; an invalid socket is closed instead.
     */
    send(message: string) {
        this.queue = this.queue.then(async () => {
            for (const ws of Array.from(this.sockets.keys())) {
                if (ws.readyState !== WebSocket.OPEN) continue;
                if (await this.validate(ws)) ws.send(message);
            }
        });
    }

    /** Checks one socket (shared while a check is running) and closes it when it is no longer valid. */
    validate(ws: WebSocket): Promise<boolean> {
        const running = this.checks.get(ws);
        if (running) return running;
        const info = this.sockets.get(ws);
        if (!info) return Promise.resolve(false);
        if (!validator) return Promise.resolve(true);
        const check = validator(this.userId, info)
            .catch((err) => {
                // Could not check (database error): do not deliver this time, keep the socket for the next check
                logger.error('security', "[WS] socket validation failed", err);
                return "unchecked";
            })
            .then((reason) => {
                this.checks.delete(ws);
                if (reason === null) return true;
                if (reason !== "unchecked") this.closeOne(ws, reason);
                return false;
            });
        this.checks.set(ws, check);
        return check;
    }

    /** Re-validates every socket of the user (heartbeat sweep). */
    async revalidate() {
        for (const ws of Array.from(this.sockets.keys())) await this.validate(ws);
    }

    private closeOne(ws: WebSocket, reason: string) {
        try {
            ws.close(SESSION_ENDED, reason);
        } catch {
            ws.terminate();
        }
        this.delete(ws);
    }

    /** Closes the sockets opened with `sessionId` (all sockets when it is omitted), except `exceptSessionId`'s. */
    close(code: number, reason: string, filter: { sessionId?: string; exceptSessionId?: string } = {}) {
        for (const [ws, info] of Array.from(this.sockets.entries())) {
            if (filter.sessionId !== undefined && info.sessionId !== filter.sessionId) continue;
            if (filter.exceptSessionId !== undefined && info.sessionId === filter.exceptSessionId) continue;
            try {
                ws.close(code, reason);
            } catch {
                ws.terminate();
            }
            this.delete(ws);
        }
    }
}

// WebSocket connections store: user id -> that user's sockets
export const connections = new Map<number, UserSockets>();

export function addConnection(userId: number, ws: WebSocket, info: SocketInfo = {}) {
    let entry = connections.get(userId);
    if (!entry) {
        entry = new UserSockets(userId);
        connections.set(userId, entry);
    }
    entry.add(ws, info);
}

/** Removes only this socket; the user's other tabs stay registered. */
export function removeConnection(userId: number, ws: WebSocket) {
    const entry = connections.get(userId);
    if (!entry) return;
    entry.delete(ws);
    if (entry.size === 0) connections.delete(userId);
}

/** Logout: the sockets opened with this session stop receiving the user's events. */
export function closeSessionSockets(userId: number | undefined, sessionId: string) {
    const entries = userId !== undefined ? [connections.get(userId)] : Array.from(connections.values());
    for (const entry of entries) entry?.close(SESSION_ENDED, "Logged out", { sessionId });
    if (userId !== undefined && connections.get(userId)?.size === 0) connections.delete(userId);
}

/** Password change, ban, deletion: close the user's sockets (optionally keeping one session's). */
export function closeUserSockets(userId: number, reason = "Session ended", exceptSessionId?: string) {
    const entry = connections.get(userId);
    if (!entry) return;
    entry.close(SESSION_ENDED, reason, exceptSessionId !== undefined ? { exceptSessionId } : {});
    if (entry.size === 0) connections.delete(userId);
}

/** Public events only (e.g. the id of a new public post): sent without per-socket re-validation. */
export function broadcastMessage(message: string) {
    connections.forEach((entry) => entry.sendUnchecked(message));
}

export function sendToUser(userId: number, message: string) {
    connections.get(userId)?.send(message);
}

/** Re-validates every open socket, one after the other (spreads the database load). */
export async function revalidateAllSockets() {
    for (const entry of Array.from(connections.values())) await entry.revalidate();
}

// SEC-019: resource limits of the realtime channel.
/** Open sockets per account (one per browser tab); further upgrades are refused with 429. */
export const MAX_SOCKETS_PER_USER = 10;
/** Ping interval; a socket that has not answered the previous ping by the next one is terminated. */
const HEARTBEAT_MS = 30_000;
/** A client that stops reading lets the send buffer grow; beyond this it is terminated. */
const MAX_BUFFERED_BYTES = 1024 * 1024;

export function socketCount(userId: number): number {
    return connections.get(userId)?.size ?? 0;
}

const answeredPing = new WeakMap<WebSocket, boolean>();

/**
 * Ping/pong heartbeat for every socket of `wss`: dead connections, clients that never answer pings and
 * clients that do not read what they are sent are terminated ('close' then removes them from `connections`).
 * `onTick` runs after each round (re-validation of the sockets' sessions).
 */
export function startHeartbeat(wss: WebSocketServer, onTick?: () => Promise<void>) {
    wss.on('connection', (ws: WebSocket) => {
        answeredPing.set(ws, true);
        ws.on('pong', () => answeredPing.set(ws, true));
    });
    let ticking = false;
    const timer = setInterval(() => {
        wss.clients.forEach((ws) => {
            if (answeredPing.get(ws) === false || ws.bufferedAmount > MAX_BUFFERED_BYTES) {
                ws.terminate();
                return;
            }
            answeredPing.set(ws, false);
            try {
                ws.ping();
            } catch {
                ws.terminate();
            }
        });
        // A slow round (many sockets, slow database) must not overlap with the next one
        if (onTick && !ticking) {
            ticking = true;
            onTick()
                .catch((err) => logger.error('security', "[WS] heartbeat round failed", err))
                .finally(() => { ticking = false; });
        }
    }, HEARTBEAT_MS);
    timer.unref();
    wss.on('close', () => clearInterval(timer));
}
