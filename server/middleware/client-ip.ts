import type { Express } from "express";
import type { IncomingMessage } from "node:http";

type TrustFn = (addr: string, i: number) => boolean;

/**
 * The client address of a raw request (WebSocket upgrade), decided exactly like express' req.ip: walk
 * X-Forwarded-For from the right while the hop is a trusted proxy (app setting "trust proxy", see
 * trust-proxy.ts). Without trusted proxies it is the connection address.
 */
export function clientIpOf(app: Express, req: IncomingMessage): string {
  const trust = app.get("trust proxy fn") as TrustFn;
  const socketAddr = req.socket.remoteAddress ?? "";
  const header = req.headers["x-forwarded-for"];
  const forwarded = (Array.isArray(header) ? header.join(",") : header ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .reverse();
  const addrs = [socketAddr, ...forwarded];
  for (let i = 0; i < addrs.length - 1; i++) {
    if (!trust(addrs[i], i)) return addrs[i];
  }
  return addrs[addrs.length - 1];
}
