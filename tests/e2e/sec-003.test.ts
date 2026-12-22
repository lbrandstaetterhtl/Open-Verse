// SEC-003: with TRUST_PROXY=true the app trusted X-Forwarded-For from every private address (loopback,
// link-local, 10/8, 172.16/12, 192.168/16, fc00::/7), and docker-compose published port 5000 on all
// interfaces (IPv4 and IPv6). Everything docker-proxy forwards (IPv6 clients, Docker Desktop, rootless) arrives
// from the bridge gateway 172.x.0.1, and clients in the same LAN arrive from their private address: both could
// choose req.ip freely (IP bans, admin allowlist, rate limits).
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import express from "express";
import { trustProxySetting, type TrustProxyEnvironment } from "../../server/middleware/trust-proxy";

const ROOT = path.resolve(import.meta.dirname, "../..");

function trusts(setting: ReturnType<typeof trustProxySetting>) {
  const app = express();
  app.set("trust proxy", setting);
  const fn = app.get("trust proxy fn") as (addr: string, i: number) => boolean;
  return (addr: string) => fn(addr, 0);
}

const bareMetal: TrustProxyEnvironment = {
  inContainer: false,
  interfaces: {
    lo: [{ address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: true, cidr: "127.0.0.1/8" }],
    eth0: [{ address: "192.168.1.10", netmask: "255.255.255.0", family: "IPv4", mac: "02:00:00:00:00:01", internal: false, cidr: "192.168.1.10/24" }],
  },
};

const container: TrustProxyEnvironment = {
  inContainer: true,
  interfaces: {
    lo: [{ address: "127.0.0.1", netmask: "255.0.0.0", family: "IPv4", mac: "00:00:00:00:00:00", internal: true, cidr: "127.0.0.1/8" }],
    eth0: [
      { address: "172.18.0.3", netmask: "255.255.0.0", family: "IPv4", mac: "02:42:ac:12:00:03", internal: false, cidr: "172.18.0.3/16" },
      { address: "fe80::42:acff:fe12:3", netmask: "ffff:ffff:ffff:ffff::", family: "IPv6", mac: "02:42:ac:12:00:03", internal: false, cidr: "fe80::42:acff:fe12:3/64", scopeid: 2 },
    ],
  },
};

describe("SEC-003: X-Forwarded-For only from the actual proxy", () => {
  test("TRUST_PROXY=true without a container: only loopback, no other private address", () => {
    const trusted = trusts(trustProxySetting("true", bareMetal));
    assert.equal(trusted("127.0.0.1"), true);
    assert.equal(trusted("::1"), true);
    for (const addr of ["10.1.2.3", "192.168.1.20", "172.17.0.1", "169.254.1.1", "fd00::1", "fe80::1", "203.0.113.9"]) {
      assert.equal(trusted(addr), false, `${addr} must not be able to set X-Forwarded-For`);
    }
  });

  test("TRUST_PROXY=true in a container: loopback and the container's own network (docker host, proxy container)", () => {
    const trusted = trusts(trustProxySetting("true", container));
    assert.equal(trusted("127.0.0.1"), true);
    assert.equal(trusted("172.18.0.1"), true, "docker host (gateway of the compose network)");
    assert.equal(trusted("172.18.0.9"), true, "proxy container in the same network");
    for (const addr of ["172.17.0.1", "10.0.0.5", "192.168.1.20", "fd00::1", "fe80::1", "198.51.100.7"]) {
      assert.equal(trusted(addr), false, `${addr} must not be able to set X-Forwarded-For`);
    }
  });

  test("explicit values keep their meaning", () => {
    assert.equal(trustProxySetting("false", container), false);
    assert.equal(trustProxySetting(undefined, container), false);
    assert.equal(trustProxySetting(" 1 ", container), 1);
    assert.equal(trustProxySetting("10.0.0.5, 10.0.1.0/24", container), "10.0.0.5, 10.0.1.0/24");
  });

  test("server/index.ts takes the trust setting from trustProxySetting (no address-class trust)", () => {
    const src = fs.readFileSync(path.join(ROOT, "server/index.ts"), "utf-8");
    assert.ok(src.includes("trustProxySetting(process.env.TRUST_PROXY)"), "index.ts does not use trustProxySetting");
    assert.ok(!/uniquelocal|linklocal/.test(src), "index.ts still trusts address classes");
  });

  test("docker-compose publishes the app port on an explicit IPv4 address (no docker-proxy on IPv6)", () => {
    const compose = fs.readFileSync(path.join(ROOT, "docker-compose.yml"), "utf-8");
    const app = compose.slice(compose.indexOf("\n  app:"));
    const lines = app.split("\n");
    const start = lines.findIndex((l) => /^\s+ports:\s*$/.test(l));
    assert.ok(start > 0, "app has no ports section");
    const indent = lines[start].search(/\S/);
    const mappings: string[] = [];
    for (const line of lines.slice(start + 1)) {
      if (!line.trim() || line.trim().startsWith("#")) continue;
      if (line.search(/\S/) <= indent) break;
      mappings.push(line.trim().replace(/^-\s*/, "").replace(/^["']|["']$/g, ""));
    }
    assert.ok(mappings.length > 0, "no port mappings");
    for (const mapping of mappings) {
      // host-address:host-port:container-port (the address may be an ${VAR:-default} expression)
      assert.ok(/^(\$\{[A-Z_]+:-[0-9.]+\}|[0-9.]+):\d+:\d+$/.test(mapping), `port mapping without an IPv4 host address: ${mapping}`);
    }
  });

});
