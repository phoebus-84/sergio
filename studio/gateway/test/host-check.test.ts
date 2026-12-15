// The name the gateway is called by is one it is configured for (#221,
// ADR-0071): its loopback names and the port it bound, and the names its
// configuration lists. It answered under any `Host`, so a page whose own name
// was pointed at 127.0.0.1 (a DNS rebinding) was of the gateway's origin to
// the browser, and read whatever the gateway serves without a credential.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connect } from "node:net";
import { request as httpRequest } from "node:http";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { hostAllowed } from "../src/auth/host.js";

let dir: string;
let gateway: GatewayInstance;
let base: URL;

/** A GET to the gateway's own socket, under the `Host` given. */
function under(host: string | null, path = "/health", headers: Record<string, string> = {}): Promise<number> {
  return new Promise((resolve, reject) => {
    if (host === null) {
      // No Host at all: written by hand, since Node's client always adds one.
      const socket = connect(Number(base.port), base.hostname, () => socket.write(`GET ${path} HTTP/1.0\r\n\r\n`));
      let text = "";
      socket.on("data", (chunk) => { text += chunk; });
      socket.on("end", () => resolve(Number(text.split(" ")[1])));
      socket.on("error", reject);
      return;
    }
    const req = httpRequest({ agent: false, host: base.hostname, port: base.port, path, method: "GET", headers: { ...headers, host } }, (res) => {
      res.resume();
      // The socket is let go: one kept open (an upgrade's) would hold the gateway's stop.
      res.on("end", () => { req.destroy(); resolve(res.statusCode ?? 0); });
    });
    req.on("error", reject);
    req.end();
  });
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "gw-host-check-"));
  await mkdir(join(dir, "keys"), { recursive: true });
  await mkdir(join(dir, "library"), { recursive: true });
  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.libraryRoots = [join(dir, "library")];
  config.allowedHosts = ["studio.example", "proxy.example:8443"];
  gateway = await createGateway(config, resolveToken(config.token));
  base = new URL(await gateway.start());
});

afterAll(async () => {
  await gateway?.stop();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe("the name the gateway is called by (#221)", () => {
  it("its loopback names, at the port it bound, are answered", async () => {
    for (const name of ["127.0.0.1", "localhost", "LOCALHOST", "[::1]"]) {
      expect(await under(`${name}:${base.port}`), name).toBe(200);
    }
  });

  it("a name it is configured for is answered, at the bound port or the one configured", async () => {
    expect(await under(`studio.example:${base.port}`)).toBe(200);
    expect(await under("proxy.example:8443")).toBe(200);
  });

  it("another name is refused, on every route, with or without a credential", async () => {
    const auth = { authorization: `Bearer ${gateway.token}` };
    for (const [path, headers] of [["/health", {}], ["/", auth], ["/api/channels", auth], ["/library/a.mp4", auth], ["/openapi.json", {}]] as const) {
      expect(await under(`evil.example:${base.port}`, path, headers), path).toBe(403);
    }
  });

  it("a loopback name at another port is refused, and so is a configured name at a port it was not given", async () => {
    const other = String(Number(base.port) === 65535 ? 65534 : Number(base.port) + 1);
    expect(await under(`localhost:${other}`)).toBe(403);
    expect(await under("localhost")).toBe(403);
    expect(await under(`proxy.example:${base.port}`)).toBe(403);
  });

  it("a name like a loopback one is refused", async () => {
    for (const name of ["localhost.", "127.0.0.1.nip.io", "localhost.evil.example", "127.0.0.2", "0.0.0.0", "evil.example"]) {
      expect(await under(`${name}:${base.port}`), name).toBe(403);
    }
  });

  it("a page's preflight is refused under another name before CORS answers it", async () => {
    const status = await new Promise<number>((resolve, reject) => {
      const req = httpRequest({
        agent: false, host: base.hostname, port: base.port, path: "/api/channels", method: "OPTIONS",
        headers: { host: `evil.example:${base.port}`, origin: "http://localhost:5199", "access-control-request-method": "GET" },
      }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode ?? 0)); });
      req.on("error", reject);
      req.end();
    });
    expect(status).toBe(403);
  });

  it("a request the gateway's own code injects names localhost:80 and is answered; under another name it is refused", async () => {
    expect((await gateway.app.inject({ method: "GET", url: "/health" })).statusCode).toBe(200);
    expect((await gateway.app.inject({ method: "GET", url: "/health", headers: { host: "evil.example" } })).statusCode).toBe(403);
  });

  it("a request without a name is refused", async () => {
    expect(await under(null)).toBe(403);
  });

  it("the WebSocket is refused under another name before it is upgraded", async () => {
    const status = await under(`evil.example:${base.port}`, `/ws?token=${encodeURIComponent(gateway.token)}`, {
      connection: "Upgrade", upgrade: "websocket", "sec-websocket-version": "13", "sec-websocket-key": "dGhlIHNhbXBsZSBub25jZQ==",
    });
    expect(status).toBe(403);
  });

  it("the refusal is the gateway's envelope, and does not echo the name", async () => {
    const res = await new Promise<string>((resolve, reject) => {
      const req = httpRequest({ agent: false, host: base.hostname, port: base.port, path: "/health", headers: { host: "evil.example" } }, (r) => {
        let body = "";
        r.on("data", (c) => { body += c; });
        r.on("end", () => resolve(body));
      });
      req.on("error", reject);
      req.end();
    });
    expect(JSON.parse(res)).toMatchObject({ error: "FORBIDDEN", details: { reason: "UNKNOWN_HOST" } });
    expect(res).not.toContain("evil.example");
  });
});

describe("hostAllowed", () => {
  const names = { configured: ["studio.example", "proxy.example:8443"], port: 5198 as number | null };

  it("with no port to hold to (an injected request, which came over no socket), a loopback name at any port is answered", () => {
    expect(hostAllowed("localhost:80", { ...names, port: null })).toBe(true);
    expect(hostAllowed("evil.example:80", { ...names, port: null })).toBe(false);
  });

  it("a bound wildcard is no name a client calls: the configured host is one when it is a name", () => {
    expect(hostAllowed("studio.lan:5198", { configured: ["studio.lan"], port: 5198 })).toBe(true);
    expect(hostAllowed("192.168.1.10:5198", { configured: [], port: 5198 })).toBe(false);
  });
});
