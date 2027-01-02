// No line of the gateway's log holds what is named as a credential: a whole gateway at the
// lowest level, asked in every way a client asks it (JSON, a file sent, the
// event streams, a file by its signed address, a preflight, a request that is
// none), and every line it wrote searched for the secrets it was sent.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WebSocket } from "ws";
import { signLibraryPath } from "@studio/contracts/src/library-signature.mjs";
import Fastify from "fastify";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { AuditLogger, RateLimiter, registerHardening } from "../src/auth/hardening.js";
import { gatewayLoggerOptions, redactLine, MOST_TEXT, redactText, redactUrl, redactWhole, say } from "../src/logging/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

/** What a line says, its lists of bytes read as the text they are too. */
function readable(line: string): string {
  const bytes: string[] = [];
  JSON.parse(line, (_name, value: unknown) => {
    if (Array.isArray(value) && value.length > 0 && value.every((one) => Number.isInteger(one) && one >= 0 && one < 256)) bytes.push(Buffer.from(value as number[]).toString("latin1"));
    return value;
  });
  return [line, ...bytes].join("\n");
}

describe("the gateway's log at its lowest level", () => {
  let dir: string;
  let gateway: GatewayInstance;
  let base: string;
  let operatorKey: string;
  let signature: string;
  const lines: string[] = [];

  /** The lines written since the last look that hold any of the secrets. */
  const saying = (from: number): string[] => {
    const secrets = [gateway.token, operatorKey, signature, "a-cookie-of-somebody", "a-key-of-a-provider"];
    return lines.slice(from).filter((line) => secrets.some((secret) => readable(line).includes(secret))).map((line) => line.slice(0, 600));
  };
  const written = (from: number, what: string) => vi.waitFor(() => expect(lines.slice(from).some((line) => line.includes(what)), what).toBe(true), { timeout: 20_000 });

  beforeAll(async () => {
    vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
    vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
    dir = await mkdtemp(join(tmpdir(), "gw-quiet-log-"));
    await mkdir(join(dir, "keys"));
    await mkdir(join(dir, "library", "kitchen", "series", "basics", "episodes", "ep-one"), { recursive: true });
    await writeFile(join(dir, "library", "kitchen", "still.png"), "not really one");
    const config = loadConfig();
    config.port = 0;
    config.host = "127.0.0.1";
    config.token.file = join(dir, "keys", "token");
    config.operatorKey.file = join(dir, "keys", "operator-key");
    config.agentChoiceFile = join(dir, "keys", "agent-choice.json");
    config.libraryRoots = [join(dir, "library")];
    config.logging = { level: "trace", pretty: false, redactSecrets: false };
    gateway = await createGateway(config, resolveToken(config.token), undefined, { logTo: { write: (line) => { lines.push(line); } } });
    base = await gateway.start();
    operatorKey = (await readFile(join(dir, "keys", "operator-key"), "utf-8")).trim();
    const exp = Math.floor(Date.now() / 1000) + 600;
    signature = await signLibraryPath(gateway.token, "/library/kitchen/still.png", exp);
    signed = `/library/kitchen/still.png?exp=${exp}&sig=${signature}`;
  });
  let signed: string;
  afterAll(async () => {
    await gateway?.stop();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  });

  const unit = "/api/channels/kitchen/series/basics/episodes/ep-one";
  const operator = () => ({ authorization: `Bearer ${operatorKey}`, cookie: "session=a-cookie-of-somebody", "x-api-key": "a-key-of-a-provider", "x-signature": "a-key-of-a-provider", "x-operator-signature": "a-key-of-a-provider" });

  it("says a file sent, and no header it was sent with", async () => {
    const from = lines.length;
    const form = new FormData();
    form.append("file", new Blob(["hello"]), "notes/hello.txt");
    const res = await fetch(`${base}${unit}/upload`, { method: "POST", headers: operator(), body: form });
    expect(res.status, await res.text()).toBe(201);
    await written(from, "request completed");
    // The gateway reads the body itself, and not by the plugin, whose line at this level holds every header's name.
    expect(lines.slice(from).join("")).toContain("/upload");
    expect(lines.slice(from).join("")).not.toMatch(/busboyOptions|multipart\/form-data/);
    expect(saying(from)).toEqual([]);
  });

  it("says an upload refused, and no header it was sent with", async () => {
    const file = (name: string): string => `--b\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\n\r\nsome\r\n`;
    for (const [body, type, status] of [
      [`${file("a")}${file("b").slice(0, -4)}`, "; boundary=b", 400], [file("a"), "", 400], [`--b\r\nContent-Disposition: form-data; name="dir"\r\nsome\r\n${file("a")}--b--\r\n`, "; boundary=b", 400],
      [`${file("")}--b--\r\n`, "; boundary=b", 400], [`${file("a").repeat(21)}--b--\r\n`, "; boundary=b", 413],
    ] as const) {
      const from = lines.length;
      const res = await fetch(`${base}${unit}/upload`, { method: "POST", headers: { ...operator(), "content-type": `multipart/form-data${type}` }, body });
      expect(res.status, await res.text()).toBe(status);
      await written(from, "request completed");
      expect(lines.slice(from).join("")).toContain("/upload");
      expect(lines.slice(from).join("")).not.toMatch(/busboyOptions|multipart\/form-data|x-api-key|x-operator-signature/);
      expect(saying(from)).toEqual([]);
    }
  });

  it("says JSON sent and refused, a read, and a preflight", async () => {
    const from = lines.length;
    await fetch(`${base}${unit}/files`, { method: "PUT", headers: { ...operator(), "content-type": "application/json" }, body: JSON.stringify({ path: "notes/a.md", content: "a" }) });
    await fetch(`${base}${unit}/files`, { method: "PUT", headers: { ...operator(), "content-type": "application/json" }, body: "{" });
    // What a person says of themselves, a role given, a unit made and a cut laid: by who asks, and with what a client sends beside.
    for (const [method, path, body] of [["GET", "/api/person"], ["PUT", "/api/person", { name: "Ada" }], ["GET", "/api/channels/kitchen/series/basics/cast"], ["PUT", "/api/channels/kitchen/series/basics/cast/guide", { character: "fox", expectedRevision: null }], ["POST", "/api/channels/kitchen/series", { slug: "more", title: "More" }], ["POST", `${unit}/cut/assemble`, {}], ["GET", `${unit}/cut`]] as const) {
      await fetch(`${base}${path}?access_token=${operatorKey}`, { method, headers: { ...operator(), "idempotency-key": "0123456789abcdef-made-once", ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    }
    await fetch(`${base}/api/channels?token=${gateway.token}`, { headers: { authorization: `Bearer ${gateway.token}` } });
    await fetch(`${base}/api/nowhere?%74oken=${operatorKey}&api_key=a-key-of-a-provider`, { headers: operator() });
    await fetch(`${base}/api/channels?access_token=${operatorKey}`, { method: "OPTIONS", headers: { origin: "http://localhost:5173", "access-control-request-method": "GET" } });
    await written(from, "access_token");
    expect(saying(from)).toEqual([]);
  });

  it("says a file read by its signed address, with its time and not its signature", async () => {
    const from = lines.length;
    expect((await fetch(base + signed)).status).toBe(200);
    expect((await fetch(base + signed, { headers: { range: "bytes=0-2" } })).status).toBe(206);
    expect((await fetch(base + signed.replace("still", "other"))).status).toBe(403);
    await written(from, "SIGNATURE_INVALID");
    expect(lines.slice(from).join("")).toContain("/library/kitchen/still.png?exp=");
    expect(saying(from)).toEqual([]);
  });

  it("says an event stream opened, over HTTP and over a WebSocket, and a WebSocket asked where there is none", async () => {
    const from = lines.length;
    const stop = new AbortController();
    const stream = await fetch(`${base}/events?token=${operatorKey}`, { headers: operator(), signal: stop.signal });
    await stream.body!.getReader().read();
    stop.abort();
    const open = (path: string) => new Promise<void>((resolve) => {
      const socket = new WebSocket(`${base.replace("http", "ws")}${path}?token=${operatorKey}`);
      socket.on("message", () => socket.close());
      socket.on("error", () => undefined);
      socket.on("close", () => resolve());
    });
    await open("/ws");
    await open("/events-nowhere");
    await written(from, "/events-nowhere");
    expect(saying(from)).toEqual([]);
  });

  it("says what came over a connection and is no request, by its size", async () => {
    const from = lines.length;
    await new Promise<void>((resolve) => {
      const socket = connect(Number(new URL(base).port), "127.0.0.1", () => {
        socket.write(`GET /api/channels HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ${operatorKey}\r\nno header at all\r\n\r\n`);
      });
      socket.on("data", () => undefined);
      socket.on("error", () => undefined);
      socket.on("close", () => resolve());
    });
    await written(from, "client error");
    expect(saying(from)).toEqual([]);
  });

  it("keeps no line with a credential, from the first to the last", () => {
    expect(lines.length).toBeGreaterThan(20);
    expect(saying(0)).toEqual([]);
  });
});

describe("the rule, by name", () => {
  const SECRET = "s3cr3t-value-of-it";

  it("replaces a parameter that opens something, however its name is written, and keeps the rest of the address", () => {
    for (const name of ["token", "TOKEN", "%74oken", "sig", "access_token", "api_key", "key", "X-Amz-Signature", "X-Amz-Security-Token", "Signature"]) {
      expect(redactUrl(`/a/b.png?exp=12&${name}=${SECRET}&x=1#f`), name).toBe(`/a/b.png?exp=12&${name}=[REDACTED]&x=1#f`);
    }
    expect(redactUrl("/library/design.png?x=1&assign=2&path=a%2Fb.md&channel=c")).toBe("/library/design.png?x=1&assign=2&path=a%2Fb.md&channel=c");
  });

  it("reads a text as it reads an address: a message, a header written out, a variable", () => {
    for (const text of [
      `Route GET:/x?token=${SECRET} not found`, `fetch https://host/f.mp4?X-Goog-Signature=${SECRET}: 403`, `sent Bearer ${SECRET}`, `Authorization: Key ${SECRET}`,
      `{"authorization":"Key ${SECRET}"}`, `spawn failed with FAL_KEY=${SECRET} PATH=/bin`, `https://somebody:${SECRET}@host/x`,
      // As JSON has it, held in a text and once more in another.
      `{"apiKey":"${SECRET}"}`, `{\\"token\\":\\"${SECRET}\\"}`, JSON.stringify(JSON.stringify({ jwt: SECRET })), `["authorization","Key ${SECRET}"]`,
      `api_key=${SECRET} x`, `token=${SECRET}`, `xi-api-key: ${SECRET}`, `FAL_KEY="${SECRET}"`, `operatorKey=${SECRET}`, `x-operator-signature: ${SECRET}`, `Basic ${SECRET}`, `password='a b ${SECRET}'`,
      `Headers.append: "Key ${SECRET}" is refused`, `Headers.append: "Key a-key-of\n${SECRET}" is refused`, `Bearer "${SECRET}"`, `Bearer a-key-of\n${SECRET}`, `Authorization: Bearer a-key-of\r\n${SECRET}\r\nHost: h`,
      `/a;token=${SECRET}`, `/a#access_token=${SECRET}`, `/a?%2574oken=${SECRET}`, `/a?b[token]=${SECRET}`, `https://somebody:a@${SECRET}@host/x`, `https://somebody:a/${SECRET}@host/x`,
      `/a?token[]=${SECRET}`, `/a?key[]=${SECRET}`, `/a?b[key]=${SECRET}`, `run --token ${SECRET} --quiet`, `run --api-key "${SECRET}"`, `/a?next=%3Ftoken%3D${SECRET}`, `/a?next=%2Fb%253Fx%253D1%2526sig%253D${SECRET}`, `/a?held=%7B%22token%22%3A%22${SECRET}%22%7D`,
      `Authorization: Bearer ab\r\n ${SECRET}\r\nHost: h`, `Authorization: Key ab\n\tcd ${SECRET}`,
    ]) expect(redactText(text), text).not.toContain(SECRET);
    expect(redactUrl(`/a;token=${SECRET}`) + redactUrl(`/a#access_token=${SECRET}`) + redactUrl(`/a?%2574oken=${SECRET}`) + redactUrl(`/a?key[]=${SECRET}`) + redactUrl(`/a?next=%3Ftoken%3D${SECRET}`)).not.toContain(SECRET);
    for (const text of ["a bearer of news? yes", "the token was not taken", "key: c major", "mail a@b.it about http://host/a?b=c", "Invalid token: undefined here", "http://127.0.0.1:5198/a@b/c", "http://[::1]:5198/a@b", "exited with code=1", "Key not found in the list", "tokens=12", "/a?next=%2Fb%3Fx%3D1", "Authorization: \n    at Object.run (/a/b.js:12:3)", "ENOENT: no such file, open '/films/tide/film.yaml'"]) expect(redactText(text)).toBe(text);
  });

  it("holds a field, raw headers, bytes and an error of any depth, and leaves what is no secret", () => {
    const line = redactLine(JSON.stringify({
      level: 30, tokens: 12, msg: "ok", rawHeaders: ["Host", "h", "Authorization", `Key ${SECRET}`], env: { FAL_KEY: SECRET, HOME: "h" },
      err: { message: "no", cause: { config: { headers: { Authorization: SECRET, "xi-api-key": SECRET } } }, rawPacket: { type: "Buffer", data: [...Buffer.from(SECRET)] } },
    }));
    expect(line.endsWith("\n")).toBe(true);
    expect(readable(line)).not.toContain(SECRET);
    expect(JSON.parse(line)).toMatchObject({ tokens: 12, msg: "ok", rawHeaders: ["Host", "h", "Authorization", "[REDACTED]"], env: { HOME: "h" }, err: { message: "no", rawPacket: `[${SECRET.length} bytes]` } });
  });

  it("holds a field by any of a credential's names, and leaves an error's code", () => {
    for (const name of ["signature", "sig", "key", "operatorKey", "jwt", "auth", "pwd", "x-signature"]) expect(JSON.parse(redactLine(JSON.stringify({ held: { [name]: SECRET } }))), name).toEqual({ held: { [name]: "[REDACTED]" } });
    expect(JSON.parse(redactLine(JSON.stringify({ err: { code: "ENOENT" }, author: "ada", keys: 3 })))).toEqual({ err: { code: "ENOENT" }, author: "ada", keys: 3 });
  });

  it("cuts a text longer than what is read, says how long it was, and shows no part of what was named before the cut", () => {
    const long = redactText("a".repeat(5 * MOST_TEXT));
    expect(long).toBe(`${"a".repeat(MOST_TEXT)}… (cut: ${5 * MOST_TEXT} characters)`);
    for (const named of ["token=", "Authorization: Key ", "Bearer ", "https://somebody:"]) {
      const text = `${" ".repeat(MOST_TEXT - named.length - 5)}${named}${SECRET}@host`;
      expect(redactText(text), named).not.toContain(SECRET.slice(0, 5));
    }
    // Wherever the cut falls in who an address is opened as; and in a value too short to be told from a sentence.
    for (const [before, held, after] of [["https://", SECRET, "@host/x"], ["https://somebody:", `ab/${SECRET}`, "@host/x"], ["https://somebody:", `${SECRET}/ab`, "@host/x"], ["token: ", "hunter2", " and on"]] as const) {
      for (let shown = 3; shown <= held.length; shown++) {
        const text = `${" ".repeat(MOST_TEXT - before.length - shown)}${before}${held}${after}`;
        expect(redactText(text).trimStart(), `${before}${held} cut after ${shown}`).toMatch(/^(?:https:\/\/|token: )\[REDACTED\]… \(cut: \d+ characters\)$/);
      }
    }
    expect(redactUrl(`/?${"a".repeat(5 * MOST_TEXT)}`)).toContain("… (cut: ");
  });

  it("takes time proportional to the text, whatever is in it", () => {
    const pieces = ["?", "a.", "a-", "&", "=", "?a", "token=", "token:", "Bearer ", 'Bearer "', '"Key ', '"Key a\n', "a://", "a://b:c", "a://b:c/", "@", '"', "\\", 'token:\\"', "\n", "authorization:", "authorization:a\n", "%25", "%2525252574", " ", "z", '{"token":', "token]", ";token", ":", "%3D", "token%3D", "%3Ftoken%3Da", "--token ", "authorization:a\n b", "token[", "a[token]="];
    // The same amount of text, in one piece and in sixteen: the least time of each, looked at in turn, and a
    // few times more while something else holds the machine. Once when the time is proportional, sixteen times
    // when each part is read again, however often it is looked at.
    const ratioOf = (long: string, short: string): number => {
      const least = [Infinity, Infinity];
      for (let look = 0; look < 40; look++) {
        for (const [at, text, times] of [[0, long, 1], [1, short, 16]] as const) {
          const from = performance.now();
          for (let i = 0; i < times; i++) redactWhole(text);
          least[at] = Math.min(least[at]!, performance.now() - from);
        }
        if (look >= 4 && least[0]! / least[1]! < 6) break;
      }
      return least[0]! / least[1]!;
    };
    for (const before of ["", "https://", '/a?token:"']) {
      for (const piece of pieces) {
        const of = (length: number) => before + piece.repeat(Math.ceil(length / piece.length));
        expect(ratioOf(of(32_000), of(2_000)), JSON.stringify(before + piece)).toBeLessThan(6);
      }
    }
  }, 120_000);

  it("is held by what is said outside the log", () => {
    const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
    say(`[gateway] not started: token=${SECRET}`);
    expect(said.mock.calls).toEqual([["[gateway] not started: token=[REDACTED]"]]);
    said.mockRestore();
  });

  it("is held by a line logged by hand and by a child of the logger", async () => {
    const lines: string[] = [];
    const app = Fastify({ logger: { ...gatewayLoggerOptions({ level: "trace", pretty: false, redactSecrets: false }), stream: { write: (line: string) => { lines.push(line); } } } });
    app.log.child({ headers: { authorization: SECRET } }).warn({ token: SECRET }, `asked /ws?token=${SECRET}`);
    await app.close();
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.join("")).not.toContain(SECRET);
  });
});

describe("the audit's entries", () => {
  it("say the path asked, and no credential of its address", async () => {
    const app = Fastify();
    const auditLogger = new AuditLogger();
    const rateLimiter = new RateLimiter();
    registerHardening(app, { allowedOrigins: [], rateLimiter, auditLogger });
    app.get("/library/*", async () => "ok");
    await app.inject({ method: "GET", url: "/library/tide/a.mp4?exp=1767225600&sig=SIGNED&token=TOKEN" });
    await app.close();
    rateLimiter.stop();
    expect(auditLogger.recent().map((entry) => entry.path)).toEqual(["/library/tide/a.mp4?exp=1767225600&sig=[REDACTED]&token=[REDACTED]"]);
  });
});
