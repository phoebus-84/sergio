// A proxy of a file (ADR-0111), asked of a whole gateway over a scratch
// library and played as a page plays it: from a signed address of /library/,
// by ranges, with no header. What a bare Fastify cannot show: the mount's
// credentials, the event the stream carries, the gateway's stop.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { request, type IncomingHttpHeaders } from "node:http";
import { copyFile, link, lstat, mkdir, mkdtemp, readFile, readdir, readlink, rm, stat, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { validateLevelFiles } from "@studio/contracts/src/level-files.mjs";
import { validateGatewayEvent } from "@studio/contracts/src/gateway-events.mjs";
import { validateUnitSpace } from "@studio/contracts/src/unit-space-answers.mjs";
import { parseJournal } from "@studio/contracts/src/journal.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import type { GatewayEvent } from "../src/events/bus.js";

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);

const EPISODE = "/api/channels/acme/series/s1/episodes/ep-01";
let dir: string;
let library: string;
let gateway: GatewayInstance;
let base: string;
let auth: Record<string, string>;
let operator: string;
const events: GatewayEvent[] = [];
const unit = () => join(library, "acme", "series", "s1", "episodes", "ep-01");

const get = (url: string, headers: Record<string, string> = {}) => gateway.app.inject({ method: "GET", url, headers: { ...auth, ...headers } });

async function until(what: () => boolean | Promise<boolean>, ms = 60_000): Promise<boolean> {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 20))) if (await what()) return true;
  return what();
}

/** The address signed, as a client signs any library path. */
async function signed(path: string): Promise<string> {
  const res = await gateway.app.inject({ method: "POST", url: "/api/library/signatures", headers: auth, payload: { paths: [path] } });
  expect(res.statusCode, res.body).toBe(200);
  return res.json().signed[0].url as string;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "gw-media-proxy-gateway-"));
  library = join(dir, "library");
  await mkdir(join(dir, "keys"), { recursive: true });
  await mkdir(join(unit(), "assets"), { recursive: true });
  await writeFile(join(library, "acme", "secret.txt"), "not a film");
  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.agentChoiceFile = join(dir, "keys", "agent-choice.json");
  config.libraryRoots = [library];
  gateway = await createGateway(config, resolveToken(config.token));
  base = await gateway.start();
  auth = { authorization: `Bearer ${gateway.token}` };
  operator = resolveOperatorKey(config.operatorKey.file);
  gateway.events.bus.subscribe({ send: (event) => { events.push(event); }, close: () => undefined, isAlive: () => true });
});

afterAll(async () => {
  await gateway?.stop();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

/** What a name of something half-made may have beside the process that makes it: a random part, or none, as an earlier version left it. */
const SHAPES = [["as it is named now", `.${"0a".repeat(16)}`], ["as an earlier version named it", ""]] as const;

describe.skipIf(!hasFfmpeg)("a proxy made by a whole gateway", () => {
  it("is said ready on the event stream, and played from a signed address by ranges; unsigned it is refused, and nothing else of its folder is served", async () => {
    ffmpeg("-f", "lavfi", "-i", "testsrc2=size=320x180:rate=25:duration=1", "-f", "lavfi", "-i", "sine=frequency=440:duration=1", "-c:v", "libx264", "-c:a", "aac", join(unit(), "assets", "take.mp4"));
    const before = (await get(`${EPISODE}/media/assets/take.mp4`)).json();
    expect(validateLevelFiles("MediaMeasure", before)).toEqual([]);
    const hex = before.hash.slice(7);
    expect(before.proxy).toEqual({ state: "absent", url: `/library/acme/.cache/media/${hex}/proxy.mp4` });

    const asked = await get(`${EPISODE}/media/assets/take.mp4?part=proxy`);
    expect(asked.statusCode, asked.body).toBe(202);
    expect(validateLevelFiles("MediaProxy", asked.json())).toEqual([]);
    expect(await until(() => events.some((event) => event.type === "proxy-ready"))).toBe(true);
    const said = events.filter((event) => event.type.startsWith("proxy-"));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ channel: "workspace", type: "proxy-ready", data: { project: "acme", hash: before.hash, url: before.proxy.url } });
    expect(validateGatewayEvent(JSON.parse(JSON.stringify(said[0])))).toEqual([]);
    // Said after it stands: whoever asks at the event finds it.
    const ready = (await get(`${EPISODE}/media/assets/take.mp4`)).json();
    expect(ready.proxy).toEqual({ state: "ready", url: before.proxy.url });

    // As a media element asks: no header, a range.
    const address = `${base}${await signed(ready.proxy.url)}`;
    const whole = await readFile(join(library, "acme", ".cache", "media", hex, "proxy.mp4"));
    const part = await fetch(address, { headers: { range: "bytes=100-199" } });
    expect(part.status).toBe(206);
    expect(part.headers.get("content-type")).toBe("video/mp4");
    expect(part.headers.get("content-range")).toBe(`bytes 100-199/${whole.length}`);
    expect(Buffer.from(await part.arrayBuffer())).toEqual(whole.subarray(100, 200));
    const all = await fetch(address);
    expect(all.status).toBe(200);
    expect(all.headers.get("accept-ranges")).toBe("bytes");
    expect(Buffer.from(await all.arrayBuffer())).toEqual(whole);

    // No credential, or another path's signature: refused as any library file.
    expect((await fetch(`${base}${ready.proxy.url}`)).status).toBe(401);
    const other = await signed("/library/acme/series/s1/episodes/ep-01/assets/take.mp4");
    expect((await fetch(`${base}${ready.proxy.url}${other.slice(other.indexOf("?"))}`)).status).toBe(403);
    // The folder's other files are the engine's own, and so is anything else under the cache.
    for (const name of ["measure.json", "poster.jpg", "peaks.json", "proxy.mp4.txt"]) {
      expect((await fetch(`${base}${await signed(`/library/acme/.cache/media/${hex}/${name}`)}`)).status, name).not.toBe(200);
    }
    expect((await fetch(`${base}${await signed(`/library/acme/.cache/media/${hex.toUpperCase()}/proxy.mp4`)}`)).status).toBe(404);
    expect((await fetch(`${base}${await signed(`/library/acme/.cache/media/${hex}/more/proxy.mp4`)}`)).status).toBe(404);
  }, 120_000);

  it("is in no listing of the level's files, is counted in the unit's space, and is dropped by freeing it and made again when asked", async () => {
    const measure = (await get(`${EPISODE}/media/assets/take.mp4`)).json();
    expect(measure.proxy.state).toBe("ready");
    const hex = measure.hash.slice(7);
    const proxy = join(library, "acme", ".cache", "media", hex, "proxy.mp4");
    const bytes = (await readFile(proxy)).length;
    // A folder with a dot is the engine's own: no listing of the channel, the series or the episode names it.
    for (const at of ["/api/channels/acme", "/api/channels/acme/series/s1", EPISODE]) {
      for (const query of ["", "?recursive=true", "?path=.cache", "?path=.cache/media", `?path=.cache/media/${hex}`]) {
        const listing = await get(`${at}/files${query}`);
        expect(JSON.stringify(listing.json().entries ?? []), `${at}/files${query}`).not.toMatch(/proxy\.mp4|[0-9a-f]{64}|\.cache/);
      }
    }

    // The unit's space counts it: the channel's, kept by a file's bytes, one for all its units.
    const space = (await get(`${EPISODE}/space`)).json();
    expect(validateUnitSpace("UnitSpace", space)).toEqual([]);
    expect(space.proxies).toMatchObject({ of: "acme", files: 1, bytes, again: { possible: true } });
    expect(space.bytes).toBeGreaterThanOrEqual(bytes);
    expect(space.strays).toEqual([]);
    const free = (key: string, body: object) => gateway.app.inject({ method: "POST", url: `${EPISODE}/space/free`, headers: { authorization: `Bearer ${key}` }, payload: body });
    // What would go, to either credential; the drop is a person's.
    const plan = (await free(gateway.token, { dryRun: true, keptVersions: false, proxies: true })).json();
    expect(validateUnitSpace("SpaceFreed", plan)).toEqual([]);
    expect(plan).toMatchObject({ dryRun: true, bytes, rule: { proxies: true }, proxies: { files: 1, bytes } });
    expect((await free(gateway.token, { dryRun: false, keptVersions: false, proxies: true })).statusCode).toBe(403);
    // Not asked for, it stays.
    expect((await free(operator, { dryRun: false })).json().proxies).toBeNull();
    expect(existsSync(proxy)).toBe(true);

    const freed = await free(operator, { dryRun: false, keptVersions: false, proxies: true });
    expect([freed.statusCode, validateUnitSpace("SpaceFreed", freed.json())], freed.body).toEqual([200, []]);
    expect(freed.json()).toMatchObject({ dryRun: false, bytes, proxies: { files: 1, bytes }, journaled: true });
    expect(existsSync(proxy)).toBe(false);
    // The measure beside it is no proxy, and stays.
    expect(existsSync(join(library, "acme", ".cache", "media", hex, "measure.json"))).toBe(true);
    expect(parseJournal(await readFile(join(unit(), "journal", "events.jsonl"), "utf-8"), { type: "space-freed" }).at(-1)).toMatchObject({ actor: "human", data: { proxies: { files: 1, bytes } } });
    expect((await get(`${EPISODE}/space`)).json().proxies).toMatchObject({ files: 0, bytes: 0 });

    // Gone, it is absent again, and made again at the next ask.
    expect((await get(`${EPISODE}/media/assets/take.mp4`)).json().proxy.state).toBe("absent");
    const before = events.length;
    expect((await get(`${EPISODE}/media/assets/take.mp4?part=proxy`)).statusCode).toBe(202);
    expect(await until(() => events.slice(before).some((event) => event.type === "proxy-ready"))).toBe(true);
    expect((await readFile(proxy)).length).toBe(bytes);
  }, 120_000);

  it("has what is measured of the files counted beside it, freed by a person alone, and made again when a file is shown, with its proxy kept", async () => {
    const file = `${EPISODE}/media/assets/take.mp4`;
    const measure = (await get(file)).json();
    expect(measure.proxy.state).toBe("ready");
    expect((await get(`${file}?part=sheet`)).statusCode).toBe(200);
    const kept = join(library, "acme", ".cache", "media", measure.hash.slice(7));
    const own = ["measure.json", "peaks.json", "poster.jpg", "sheet.jpg"];
    expect((await readdir(kept)).sort()).toEqual([...own, "proxy.json", "proxy.mp4"].sort());
    const bytes = (await Promise.all(own.map((name) => readFile(join(kept, name))))).reduce((sum, one) => sum + one.length, 0);
    const space = async () => {
      const answer = (await get(`${EPISODE}/space`)).json();
      expect(validateUnitSpace("UnitSpace", answer)).toEqual([]);
      return answer;
    };
    const before = await space();
    expect(before.mediaMeasures).toMatchObject({ of: "acme", files: 4, bytes, again: { possible: true, how: expect.stringMatching(/made again the next time it is shown/) } });
    expect(before.bytes).toBeGreaterThanOrEqual(before.proxies.bytes + bytes);

    const free = (key: string, body: object) => gateway.app.inject({ method: "POST", url: `${EPISODE}/space/free`, headers: { authorization: `Bearer ${key}` }, payload: { keptVersions: false, ...body } });
    const plan = (await free(gateway.token, { dryRun: true, mediaMeasures: true })).json();
    expect(validateUnitSpace("SpaceFreed", plan)).toEqual([]);
    expect(plan).toMatchObject({ dryRun: true, bytes, rule: { mediaMeasures: true, proxies: false }, mediaMeasures: { files: 4, bytes }, proxies: null });
    expect((await free(gateway.token, { dryRun: false, mediaMeasures: true })).statusCode).toBe(403);
    expect((await free(operator, { dryRun: false, previews: true })).json().mediaMeasures).toBeNull();
    expect((await readdir(kept))).toHaveLength(6);

    const freed = (await free(operator, { dryRun: false, mediaMeasures: true })).json();
    expect(validateUnitSpace("SpaceFreed", freed)).toEqual([]);
    expect(freed).toMatchObject({ bytes, mediaMeasures: { files: 4, bytes }, journaled: true });
    expect((await readdir(kept)).sort()).toEqual(["proxy.json", "proxy.mp4"]);
    expect(parseJournal(await readFile(join(unit(), "journal", "events.jsonl"), "utf-8"), { type: "space-freed" }).at(-1)).toMatchObject({ actor: "human", data: { mediaMeasures: { files: 4, bytes } } });
    expect((await space()).mediaMeasures).toMatchObject({ files: 0, bytes: 0 });

    // Shown again, it is measured again; the proxy was not lost for it.
    const again = (await get(file)).json();
    expect(again).toMatchObject({ hash: measure.hash, kind: "film", proxy: { state: "ready" } });
    expect((await readdir(kept)).sort()).toEqual(["measure.json", "peaks.json", "poster.jpg", "proxy.json", "proxy.mp4"]);
    // Both freed, no folder is left of the file.
    await free(operator, { dryRun: false, mediaMeasures: true, proxies: true });
    expect(existsSync(kept)).toBe(false);
    const events_ = events.length;
    expect((await get(`${file}?part=proxy`)).statusCode).toBe(202);
    expect(await until(() => events.slice(events_).some((event) => event.type === "proxy-ready"))).toBe(true);
  }, 120_000);

  it("is made for whoever asks: with the gateway's token and with the operator's key, the store's writes are the engine's", async () => {
    for (const [i, key] of [gateway.token, operator].entries()) {
      ffmpeg("-f", "lavfi", "-i", `testsrc2=size=64x36:rate=${10 + i}:duration=1`, "-c:v", "libx264", join(unit(), "assets", `by-${i}.mp4`));
      const ask = (part = "") => gateway.app.inject({ method: "GET", url: `${EPISODE}/media/assets/by-${i}.mp4${part}`, headers: { authorization: `Bearer ${key}` } });
      expect((await ask("?part=proxy")).statusCode).toBe(202);
      expect(await until(async () => (await ask()).json().proxy.state === "ready")).toBe(true);
      expect((await ask("?part=sheet")).statusCode).toBe(200);
    }
    // No line of a unit's journal, and no file of the agent's: they are the engine's.
    const lines = existsSync(join(unit(), "journal", "events.jsonl")) ? await readFile(join(unit(), "journal", "events.jsonl"), "utf-8") : "";
    expect(lines).not.toMatch(/\.cache/);
  }, 120_000);

  it("is the engine's own to write: no route of files changes what the measures' folder holds, by either key", async () => {
    const { hash, proxy } = (await get(`${EPISODE}/media/assets/take.mp4`)).json();
    expect(proxy.state).toBe("ready");
    const dir = join(library, "acme", ".cache", "media", hash.slice(7));
    const before = await Promise.all(["proxy.mp4", "proxy.json", "measure.json"].map((name) => readFile(join(dir, name))));
    const at = `.cache/media/${hash.slice(7)}`;
    const other = `.cache/media/${"cd".repeat(32)}`;
    for (const key of [gateway.token, operator]) {
      const ask = (method: "PUT" | "POST" | "DELETE", url: string, payload?: object) => gateway.app.inject({ method, url: `/api/channels/acme${url}`, headers: { authorization: `Bearer ${key}` }, ...(payload ? { payload } : {}) });
      for (const [what, res] of [
        ["written", await ask("PUT", `/file/${at}/proxy.mp4`, { content: "not a film" })],
        ["said to be what was made", await ask("PUT", `/file/${at}/proxy.json`, { content: "{}" })],
        ["made", await ask("POST", "/files", { path: `${other}/proxy.mp4`, content: "not a film" })],
        ["moved in", await ask("POST", "/move", { from: "secret.txt", to: `${other}/proxy.mp4` })],
        ["moved away", await ask("POST", "/move", { from: `${at}/proxy.mp4`, to: "mine.mp4" })],
        ["deleted", await ask("DELETE", `/files?path=${at}/proxy.mp4`)],
        ["its folder deleted", await ask("DELETE", `/files?path=.cache/media&recursive=true`)],
      ] as const) {
        expect([res.statusCode, res.json().error, res.json().details?.record], `${what}: ${res.body}`).toEqual([403, "ENGINE_RECORD", "media-copies"]);
      }
    }
    expect(await Promise.all(["proxy.mp4", "proxy.json", "measure.json"].map((name) => readFile(join(dir, name))))).toEqual(before);
    expect(existsSync(join(library, "acme", other))).toBe(false);
  }, 60_000);

  it.each(SHAPES)("counts in the space what is being made or was left half-made, %s, and a gateway that starts removes what was left", async (_named, random) => {
    const store = join(library, "acme", ".cache", "media");
    const left = join(store, `.${"ef".repeat(32)}.${spawnSync("true").pid}.1${random}.proxy.partial.mp4`);
    const space = async () => (await get(`${EPISODE}/space`)).json();
    const before = await space();
    expect(before.proxies.halfMade).toEqual({ files: 0, bytes: 0 });
    expect(before.mediaMeasures.halfMade).toEqual({ files: 0, bytes: 0 });
    await writeFile(left, "half a film");
    const gone = spawnSync("true").pid;
    const measure = join(store, `.${"ef".repeat(32)}.${gone}.1${random}.partial`);
    const file = join(store, "ef".repeat(32));
    const sheet = join(file, `.sheet.jpg.${gone}.1${random}.partial.jpg`);
    await mkdir(measure);
    await mkdir(file);
    await writeFile(join(measure, "poster.jpg"), "half");
    await writeFile(sheet, "sheet");
    const now = await space();
    expect(validateUnitSpace("UnitSpace", now)).toEqual([]);
    expect(now.proxies).toEqual({ ...before.proxies, halfMade: { files: 1, bytes: 11 } });
    expect(now.mediaMeasures).toEqual({ ...before.mediaMeasures, halfMade: { files: 2, bytes: 9 } });
    expect(now.bytes).toBe(before.bytes + 11 + 9);
    expect(now.strays).toEqual([]);
    const config = loadConfig();
    Object.assign(config, { port: 0, host: "127.0.0.1", agentChoiceFile: join(dir, "keys", "agent-choice.json"), libraryRoots: [library] });
    config.token.file = join(dir, "keys", "token");
    config.operatorKey.file = join(dir, "keys", "operator-key");
    const next = await createGateway(config, resolveToken(config.token));
    try {
      expect(await until(() => ![left, measure, sheet].some(existsSync))).toBe(true);
    } finally {
      await next.stop();
    }
    expect((await space()).proxies).toEqual(before.proxies);
    expect((await space()).mediaMeasures).toEqual(before.mediaMeasures);
    await rm(file, { recursive: true });
  }, 120_000);

  it("serves no proxy that is a link, nor one through a linked folder", async () => {
    const planted = "ab".repeat(32);
    await mkdir(join(library, "acme", ".cache", "media", planted), { recursive: true });
    await symlink(join(library, "acme", "secret.txt"), join(library, "acme", ".cache", "media", planted, "proxy.mp4"));
    expect((await fetch(`${base}${await signed(`/library/acme/.cache/media/${planted}/proxy.mp4`)}`)).status).toBe(404);
    await mkdir(join(library, "linked"), { recursive: true });
    await symlink(join(library, "acme", ".cache"), join(library, "linked", ".cache"));
    const real = (await get(`${EPISODE}/media/assets/take.mp4`)).json().proxy.url as string;
    expect((await fetch(`${base}${await signed(real)}`)).status).toBe(200);
    expect((await fetch(`${base}${await signed(real.replace("/acme/", "/linked/"))}`)).status).toBe(404);
  }, 60_000);

  it("answers with nothing that is a file of another name too: each part is made again, and that file stays as it is", async () => {
    ffmpeg("-f", "lavfi", "-i", "testsrc2=size=64x36:rate=25:duration=0.4", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.4", "-c:v", "libx264", "-c:a", "aac", join(unit(), "assets", "named-twice.mp4"));
    const url = `${EPISODE}/media/assets/named-twice.mp4`;
    const words = "a person's own words";
    const persons = join(library, "acme", "settings.yaml");
    const beside = join(dir, "beside.txt");
    try {
      const hex = (await get(url)).json().hash.slice(7);
      const folder = join(library, "acme", ".cache", "media", hex);
      const address = `/library/acme/.cache/media/${hex}/proxy.mp4`;
      for (const key of [gateway.token, operator]) {
        const by = (part = "") => gateway.app.inject({ method: "GET", url: `${url}${part}`, headers: { authorization: `Bearer ${key}` } });
        const ready = () => until(async () => (await by("?part=proxy")).json().state === "ready");
        for (const target of [persons, beside]) {
          for (const name of ["poster.jpg", "peaks.json", "sheet.jpg", "measure.json", "proxy.json", "proxy.mp4"]) {
            const said = `${name} to ${target}`;
            await by("?part=sheet");
            expect(await ready(), said).toBe(true);
            await writeFile(target, `# ${words}\n`);
            const was = await stat(target);
            await rm(join(folder, name));
            await link(target, join(folder, name));
            // The mount first: nothing was asked yet that would make it again.
            const played = await fetch(`${base}${address}`, { headers: { authorization: `Bearer ${key}` } });
            expect(await played.text(), said).not.toContain(words);
            expect(played.status, said).toBe(name === "proxy.mp4" ? 404 : 200);
            for (const part of ["?part=poster", "?part=peaks", "?part=sheet", ""]) {
              const res = await by(part);
              expect([res.statusCode, res.body.includes(words)], `${said}, ${part}`).toEqual([200, false]);
            }
            expect(await ready(), said).toBe(true);
            const again = await fetch(`${base}${address}`, { headers: { authorization: `Bearer ${key}` } });
            expect([again.status, (await again.text()).includes(words)], said).toEqual([200, false]);
            for (const each of ["poster.jpg", "peaks.json", "sheet.jpg", "measure.json", "proxy.json", "proxy.mp4"]) expect((await stat(join(folder, each))).nlink, `${said}: ${each}`).toBe(1);
            expect([await readFile(target, "utf8"), (await stat(target)).ino, (await stat(target)).nlink], said).toEqual([`# ${words}\n`, was.ino, 1]);
          }
        }
      }
    } finally {
      for (const file of [persons, beside, join(unit(), "assets", "named-twice.mp4")]) await rm(file, { force: true });
    }
  }, 300_000);

  // Where the kernel says what an open file's name is now; elsewhere the look is narrower than the disk's turns, not one act (media-kept.ts).
  it.runIf(existsSync("/proc/self/fd"))("is never answered with another file's bytes while its name is given to that file and back, by another process", async () => {
    const { url } = (await get(`${EPISODE}/media/assets/take.mp4`)).json().proxy;
    expect(await until(async () => (await get(`${EPISODE}/media/assets/take.mp4?part=proxy`)).json().state === "ready")).toBe(true);
    const name = join(library, ...url.split("/").slice(2));
    const [good, other] = [join(dir, "good.mp4"), join(dir, "other.mp4")];
    await copyFile(name, good);
    await writeFile(other, "another's bytes".repeat(40));
    const by = spawn(process.execPath, ["-e", `
      const fs = require("node:fs"); const [name, good, other] = process.argv.slice(1); const next = name + ".next";
      for (let i = 0; ; i += 1) { fs.linkSync(other, next); fs.renameSync(next, name); if (i === 0) process.stdout.write("begun"); fs.copyFileSync(good, next); fs.renameSync(next, name); }`, name, good, other], { stdio: ["ignore", "pipe", "inherit"] });
    const gone = new Promise((resolve) => by.once("exit", resolve));
    try {
      await new Promise((resolve) => by.stdout.once("data", resolve));
      const address = `${base}${await signed(url)}`;
      const answers = { good: 0, none: 0, others: 0 };
      // By count, not by the clock: 20 at a time.
      for (let turn = 0; turn < 150; turn += 1) {
        await Promise.all(Array.from({ length: 20 }, async () => {
          const res = await fetch(address);
          const body = Buffer.from(await res.arrayBuffer()).toString("latin1");
          answers[body.includes("another's bytes") ? "others" : res.status === 200 ? "good" : "none"] += 1;
          if (res.status !== 200) expect(res.status).toBe(404);
        }));
      }
      expect(answers.others, JSON.stringify(answers)).toBe(0);
      expect(answers.good + answers.none).toBe(3000);
    } finally {
      by.kill("SIGKILL");
      await gone;
      for (const file of [good, other, `${name}.next`, name]) await rm(file, { force: true });
    }
    expect(await until(async () => (await get(`${EPISODE}/media/assets/take.mp4?part=proxy`)).json().state === "ready")).toBe(true);
  }, 120_000);

  it.runIf(existsSync("/proc/self/fd"))("keeps no file open for a client that has it already, asks for what it does not hold, or is refused", async () => {
    const { url } = (await get(`${EPISODE}/media/assets/take.mp4`)).json().proxy;
    expect(await until(async () => (await get(`${EPISODE}/media/assets/take.mp4?part=proxy`)).json().state === "ready")).toBe(true);
    const name = join(library, ...url.split("/").slice(2));
    const open = async () => (await Promise.all((await readdir("/proc/self/fd")).map((fd) => readlink(`/proc/self/fd/${fd}`).catch(() => "")))).filter((file) => file.includes("proxy.mp4"));
    const { etag } = (await gateway.app.inject({ method: "HEAD", url, headers: auth })).headers as { etag: string };
    expect(await until(async () => (await open()).length === 0)).toBe(true);
    // Looked at right after the answers: what is left open is closed by the collector sooner or later.
    const many = async (headers: Record<string, string>, status: number) => {
      const answers = await Promise.all(Array.from({ length: 50 }, () => gateway.app.inject({ method: "GET", url, headers: { ...auth, ...headers } })));
      expect(new Set(answers.map((res) => res.statusCode))).toEqual(new Set([status]));
      expect(await open(), String(status)).toEqual([]);
    };
    await many({ "if-none-match": etag }, 304);
    await many({ range: "bytes=99999999-" }, 416);
    await link(name, join(dir, "second.mp4"));
    await many({}, 404);
    await rm(join(dir, "second.mp4"));
  }, 60_000);

  it("is made again when what stands at its name is empty, which is not served", async () => {
    const { url } = (await get(`${EPISODE}/media/assets/take.mp4`)).json().proxy;
    const ready = () => until(async () => (await get(`${EPISODE}/media/assets/take.mp4?part=proxy`)).json().state === "ready");
    expect(await ready()).toBe(true);
    await writeFile(join(library, ...url.split("/").slice(2)), "");
    for (const headers of [{}, { range: "bytes=0-" }]) expect((await fetch(`${base}${await signed(url)}`, { headers })).status).toBe(404);
    expect((await get(`${EPISODE}/media/assets/take.mp4`)).json().proxy.state).toBe("absent");
    expect(await ready()).toBe(true);
    expect((await fetch(`${base}${await signed(url)}`)).status).toBe(200);
  }, 60_000);

  it("is played as any file of the library is: the same answer to each range, and to what a client has kept", async () => {
    const { url } = (await get(`${EPISODE}/media/assets/take.mp4`)).json().proxy;
    expect(await until(async () => (await get(`${EPISODE}/media/assets/take.mp4?part=proxy`)).json().state === "ready")).toBe(true);
    const kept = join(library, ...url.split("/").slice(2));
    const copy = join(unit(), "assets", "copy.mp4");
    await copyFile(kept, copy);
    const { atime, mtime, size } = await stat(kept);
    await utimes(copy, atime, mtime);
    const both = [url, "/library/acme/series/s1/episodes/ep-01/assets/copy.mp4"];
    const answer = async (at: string, headers: Record<string, string>, method = "GET") => {
      // Not by fetch, which adds a no-cache to what it asks for with a condition.
      const { status, got, body } = await new Promise<{ status: number; got: IncomingHttpHeaders; body: Buffer }>((resolve, reject) => {
        const asked = request(`${base}${at}`, { method, headers: { ...auth, ...headers } }, (res) => {
          const parts: Buffer[] = [];
          res.on("data", (part: Buffer) => parts.push(part)).on("error", reject).on("end", () => resolve({ status: res.statusCode!, got: res.headers, body: Buffer.concat(parts) }));
        });
        asked.on("error", reject).end();
      });
      const said = ["content-type", "content-length", "content-range", "accept-ranges", "cache-control", "etag", "last-modified"]
        // A 304 has no body to say the size or the kind of; the plugin says them of none.
        .filter((name) => status !== 304 || !/^content-(?:type|length)$/.test(name)).map((name) => [name, got[name] ?? null]);
      return { status, said: Object.fromEntries(said), bytes: status === 416 && body.length > 0 ? { ...JSON.parse(body.toString()), correlationId: null } : createHash("sha256").update(body).digest("hex") };
    };
    const first = await answer(both[1]!, {});
    const { etag, "last-modified": date } = first.said as { etag: string; "last-modified": string };
    const asks: Record<string, string>[] = [
      {}, { range: "bytes=0-0" }, { range: "bytes=100-199" }, { range: `bytes=${size - 5}-` }, { range: "bytes=-7" }, { range: `bytes=0-${size * 2}` }, { range: `bytes=-${size * 2}` },
      { range: `bytes=${size}-` }, { range: "bytes=9-3" }, { range: "bytes=" }, { range: "bytes=a-b" }, { range: "lines=1-2" }, { range: "bytes=0-1,5-6" }, { range: "bytes=-0" },
      { "if-none-match": etag }, { "if-none-match": '"another"' }, { "if-none-match": "*" }, { "if-modified-since": date }, { "if-modified-since": "Thu, 01 Jan 1970 00:00:00 GMT" },
      { "if-none-match": '"another"', "if-modified-since": date }, { "if-none-match": etag, range: "bytes=0-9" }, { "if-none-match": etag, "cache-control": "no-cache" }, { "if-modified-since": date, "cache-control": "max-age=0, no-cache" },
      { range: "bytes=0-9", "if-range": etag }, { range: "bytes=0-9", "if-range": '"another"' }, { range: "bytes=0-9", "if-range": date }, { range: "bytes=0-9", "if-range": "Thu, 01 Jan 1970 00:00:00 GMT" },
    ];
    expect([(await answer(both[0]!, { "if-none-match": etag })).status, (await answer(both[0]!, { range: "bytes=0-9" })).status, (await answer(both[0]!, {}, "HEAD")).status]).toEqual([304, 206, 200]);
    for (const ask of asks) {
      const [proxy, file] = await Promise.all(both.map((at) => answer(at, ask)));
      expect(proxy, JSON.stringify(ask)).toEqual(file);
      // The same with no body.
      const head = await answer(both[0]!, ask, "HEAD");
      expect([head.status, head.said], `HEAD ${JSON.stringify(ask)}`).toEqual([proxy!.status, proxy!.said]);
    }
    // One that leaves before the end; and none keeps the file open.
    await new Promise<void>((resolve, reject) => {
      const asked = request(`${base}${url}`, { headers: auth }, (res) => { res.once("data", () => { res.destroy(); resolve(); }); });
      asked.on("error", reject).end();
    });
    if (existsSync("/proc/self/fd")) {
      const open = async () => (await Promise.all((await readdir("/proc/self/fd")).map((fd) => readlink(`/proc/self/fd/${fd}`).catch(() => "")))).filter((file) => file.endsWith("proxy.mp4"));
      expect(await until(async () => (await open()).length === 0), "a proxy is left open").toBe(true);
    }
    await rm(copy);
  }, 60_000);

  // Last: it takes the whole cache away.
  it("changes nothing a link of its store leads to, whichever name is the link and whoever asks, and is ready afterwards", async () => {
    ffmpeg("-f", "lavfi", "-i", "testsrc2=size=64x36:rate=25:duration=0.4", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.4", "-c:v", "libx264", "-c:a", "aac", join(unit(), "assets", "linked.mp4"));
    const url = `${EPISODE}/media/assets/linked.mp4`;
    const beside = join(dir, "beside");
    const at = (...names: string[]) => join(library, ...names);
    await mkdir(join(beside, "folder"), { recursive: true });
    await mkdir(at("tide", "artifacts"), { recursive: true });
    const written = [at("acme", "settings.yaml"), at("tide", "film.yaml"), at("tide", "artifacts", "cut.json"), at("tide", "artifacts", "cut-record.json"), join(beside, "file"), join(beside, "folder", "file")];
    for (const file of written) await writeFile(file, `# ${file.length}\n`);
    const targets = [...written.slice(0, 5), at("acme", "series", "s1", "settings.yaml"), join(beside, "not-there"), join(beside, "folder")];
    const seen = () => Promise.all([...written.map((file) => readFile(file, "utf8")), ...[beside, join(beside, "folder"), at("acme", "series", "s1"), at("tide"), at("tide", "artifacts")].map((folder) => readdir(folder))]);
    const was = await seen();
    const keys = [gateway.token, operator];
    const by = (key: string, part = "") => get(`${url}${part}`, { authorization: `Bearer ${key}` });
    const hex = (await get(url)).json().hash.slice(7);
    const folder = at("acme", ".cache", "media", hex);
    let turn = 0;
    try {
      for (const name of ["proxy.json", "proxy.mp4", "measure.json", "poster.jpg", "peaks.json", "sheet.jpg", ""]) {
        for (const target of targets) {
          // By each key in turn; what is said of a proxy, by both.
          for (const key of name === "proxy.json" ? keys : [keys[(turn += 1) % 2]!]) {
            const said = `${name || "its folder"} to ${target}`;
            expect((await by(key)).statusCode, said).toBe(200);
            await rm(join(folder, "proxy.mp4"), { force: true });
            await rm(join(folder, name), { recursive: true, force: true });
            await symlink(target, join(folder, name));
            for (const part of ["", "?part=sheet", "?part=proxy", "?part=proxy"]) expect((await by(key, part)).statusCode, said).toBeLessThan(500);
            expect(await until(async () => (await by(key, "?part=proxy")).json().state === "ready"), said).toBe(true);
            expect(await seen(), said).toEqual(was);
            for (const own of ["proxy.mp4", "proxy.json"]) expect((await lstat(join(folder, own))).isFile(), said).toBe(true);
            await rm(folder, { recursive: true });
          }
        }
      }
      // The store itself, or the folder it is in.
      for (const names of [["acme", ".cache"], ["acme", ".cache", "media"]]) {
        for (const target of targets) {
          for (const key of keys) {
            await rm(at("acme", ".cache"), { recursive: true, force: true });
            await mkdir(join(at(...names), ".."), { recursive: true });
            await symlink(target, at(...names));
            for (const part of ["", "?part=sheet", "?part=proxy"]) expect([403, 409], target).toContain((await by(key, part)).statusCode);
            const space = await get(`${EPISODE}/space`, { authorization: `Bearer ${key}` });
            expect([space.statusCode, space.json().error], target).toEqual([409, "ENGINE_FOLDER"]);
            expect(await seen(), target).toEqual(was);
          }
        }
      }
    } finally {
      await rm(at("acme", ".cache"), { recursive: true, force: true });
      for (const file of [beside, at("tide"), at("acme", "settings.yaml"), join(unit(), "assets", "linked.mp4")]) await rm(file, { recursive: true, force: true });
    }
  }, 300_000);
});
