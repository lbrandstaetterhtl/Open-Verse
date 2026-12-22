import fs from "node:fs";
import os from "node:os";

/**
 * Which connecting addresses may set X-Forwarded-For / X-Forwarded-Proto (express "trust proxy"): they decide
 * req.ip (rate limits, IP bans, admin IP allowlist, logs) and req.secure (Secure cookies).
 *
 * TRUST_PROXY=true trusts proxies by where they are, not by address class:
 *   - always loopback (nginx on the same host, without Docker);
 *   - inside a container additionally the container's own networks (e.g. 172.18.0.0/16 of the compose
 *     network). The docker host connects from that network's gateway when it forwards the published port
 *     through docker-proxy (nginx on the host -> 127.0.0.1:5000), and a proxy container in the same network
 *     connects from there too.
 * Other private addresses (10/8, 172.16/12, 192.168/16, fc00::/7, link-local) are NOT trusted any more: a
 * client in the same LAN/VPC that reaches the port directly must not choose its own address. A proxy on
 * another machine needs its address (or the hop count) in TRUST_PROXY.
 */

export type TrustProxyValue = false | number | string;

export interface TrustProxyEnvironment {
  inContainer: boolean;
  interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]>;
}

/** Docker creates /.dockerenv, podman /run/.containerenv. */
export function runningInContainer(): boolean {
  return fs.existsSync("/.dockerenv") || fs.existsSync("/run/.containerenv");
}

/** The networks this container is attached to, as CIDR (link-local and loopback interfaces excluded). */
export function containerNetworks(interfaces: NodeJS.Dict<os.NetworkInterfaceInfo[]>): string[] {
  const nets: string[] = [];
  for (const list of Object.values(interfaces)) {
    for (const info of list ?? []) {
      if (info.internal || !info.cidr) continue;
      if (info.family === "IPv6" && /^fe80:/i.test(info.address)) continue;
      nets.push(info.cidr);
    }
  }
  return nets;
}

/** The value for app.set("trust proxy", …) from TRUST_PROXY ("true", "false", a hop count or an address list). */
export function trustProxySetting(
  raw: string | undefined,
  env: TrustProxyEnvironment = { inContainer: runningInContainer(), interfaces: os.networkInterfaces() },
): TrustProxyValue {
  const value = raw?.trim();
  if (!value || value === "false") return false;
  if (value === "true") {
    return ["loopback", ...(env.inContainer ? containerNetworks(env.interfaces) : [])].join(", ");
  }
  if (/^\d+$/.test(value)) return Number(value);
  return value;
}
