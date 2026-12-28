// ---------------------------------------------------------------------------
// Making a unit takes a request's key, and is made once (ADR-0125)
// ---------------------------------------------------------------------------
// A whole gateway over a scratch library, on a real port. Every kind of unit a
// route makes is asked for in the same ways: twice with a key, at once, with a
// first request that comes late, with a disk that refuses, by two gateways.
// Nothing waits a time: a request is held at a named point, and let go.
// ---------------------------------------------------------------------------

import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { validateFilmUnits } from "@studio/contracts/src/film-units.mjs";
import { validateLibraryAnswer } from "@studio/contracts/src/library-answers.mjs";
import { validateSeriesAnswer } from "@studio/contracts/src/series-answers.mjs";
import { validateGatewayError } from "@studio/contracts/src/gateway-error.mjs";
import { REPLAYED_HEADER, REQUEST_KEY_HEADER, UNIT_MAKING_ROUTES, newRequestKey, takesRequestKey } from "@studio/contracts/src/request-key.mjs";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { loadConfig } from "../src/config/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { RuntimeClient } from "../src/runtime/client.js";
import { DoorRefused } from "@studio/contracts/src/doors.mjs";
import { StyleError } from "@studio/style";
import { notMade } from "../src/requests/making.js";
import { MadeUnfinished } from "../src/workspace/create-units.js";
import { FileSystemWorkspaceService } from "../src/workspace/filesystem-service.js";

/** Where a making is held or fails: `disk`, before the unit has its name; `after`, once it has. */
/** What the disk does as a test asks it to: before a file is put or taken away, and once a unit has its name. */
const disk = vi.hoisted(() => ({ put: null as ((file: string) => void) | null, take: null as ((file: string) => void) | null, named: null as ((file: string) => void) | null, styled: null as (() => unknown) | null, pinning: null as (() => void) | null, look: null as ((file: string) => void) | null, gone: null as ((file: string) => void) | null, applied: null as (() => void) | null, away: null as ((file: string) => void) | null, unnamed: null as ((file: string) => void) | null, looks: [] as (() => void)[] }));
/** Between what a taking back has looked at and what it takes: the library is looked at for it, each time by the next of `looks`. */
vi.mock("@studio/contracts/src/doors.mjs", async (original) => {
  const real = await original<typeof import("@studio/contracts/src/doors.mjs")>();
  return { ...real, inOneGo: (async (root: string, work: () => unknown) => { disk.looks.shift()?.(); return real.inOneGo(root, work); }) as typeof real.inOneGo };
});
const stale = vi.hoisted(() => ({ to: null as string | null, removed: [] as string[] }));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof import("node:fs")>();
  const lstatSync = ((file: string, ...rest: [never]) => { disk.look?.(String(file)); return real.lstatSync(file, ...rest); }) as unknown as typeof real.lstatSync;
  // What the gateway removes whole, by its name, while a test holds that an old name leads to a folder that has a new one.
  const rmSync = ((file: string, ...rest: [never]) => { if (stale.to !== null && String(file).includes(".sergio-write")) { stale.removed.push(String(file)); return; } real.rmSync(file, ...rest); }) as unknown as typeof real.rmSync;
  return { ...real, lstatSync, rmSync, default: { ...real, lstatSync, rmSync } };
});
const step = vi.hoisted(() => ({ disk: false, after: false, reached: 0, gate: null as Promise<void> | null }));
vi.mock("@studio/contracts/src/guarded-write.mjs", async (original) => {
  const real = await original<typeof import("@studio/contracts/src/guarded-write.mjs")>();
  const refused = (at: string) => { if (step.disk) throw Object.assign(new Error(`EIO: i/o error, '${at}'`), { code: "EIO", syscall: "write", path: at }); };
  return {
    ...real,
    putFile: ((file: string, ...rest: [never]) => { if (file.endsWith("metadata.json")) refused(file); disk.put?.(file); return real.putFile(file, ...rest); }) as typeof real.putFile,
    putMade: ((from: string, file: string, ...rest: [never]) => { refused(file); disk.unnamed?.(file); real.putMade(from, file, ...rest); disk.named?.(file); }) as typeof real.putMade,
    takeAway: ((file: string, ...rest: [never]) => { disk.take?.(file); real.takeAway(file, ...rest); disk.away?.(file); }) as typeof real.takeAway,
    takeFolder: ((file: string, ...rest: [never]) => { disk.take?.(file); real.takeFolder(file, ...rest); disk.gone?.(file); }) as typeof real.takeFolder,
  };
});
vi.mock("@studio/style", async (original) => {
  const real = await original<typeof import("@studio/style")>();
  return {
    ...real,
    syncStylePin: (async (...asked: Parameters<typeof real.syncStylePin>) => { await disk.styled?.(); if (disk.pinning) disk.looks = [disk.pinning]; return real.syncStylePin(...asked); }) as typeof real.syncStylePin,
    applyStyle: (async (...asked: Parameters<typeof real.applyStyle>) => { await disk.styled?.(); const applied = await real.applyStyle(...asked); disk.applied?.(); return applied; }) as typeof real.applyStyle,
  };
});
const made = vi.hoisted(() => async () => {
  step.reached += 1;
  await step.gate;
  if (step.after) throw new Error("the loop fell over");
});
vi.mock("../src/workspace/made-style.js", async (original) => {
  const real = await original<typeof import("../src/workspace/made-style.js")>();
  return {
    ...real,
    applyToMade: (async (...asked: Parameters<typeof real.applyToMade>) => { await made(); return real.applyToMade(...asked); }) as typeof real.applyToMade,
    pinned: (async (...asked: Parameters<typeof real.pinned>) => { await made(); return real.pinned(...asked); }) as typeof real.pinned,
  };
});

interface Running { gateway: GatewayInstance; base: string; operator: string; token: string }
let dir: string;
let library: string;
let one: Running;

async function open(): Promise<Running> {
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [library] });
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.agentChoiceFile = join(dir, "keys", "agent-choice.json");
  config.logging.level = "silent" as "error";
  const token = resolveToken(config.token);
  const gateway = await createGateway(config, token);
  return { gateway, base: await gateway.start(), token, operator: resolveOperatorKey(config.operatorKey.file) };
}

interface Asked { key?: string; as?: "operator" | "agent"; to?: Running }
async function post(url: string, body: unknown, { key, as = "operator", to = one }: Asked = {}) {
  const response = await fetch(to.base + url, {
    method: "POST",
    headers: { authorization: `Bearer ${as === "operator" ? to.operator : to.token}`, "content-type": "application/json", ...(key === undefined ? {} : { [REQUEST_KEY_HEADER]: key }) },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  const json = JSON.parse(text);
  if (response.status >= 400) expect(validateGatewayError(json), text).toEqual([]);
  expect(text).not.toContain(library);
  if (key) expect(text).not.toContain(key);
  return { status: response.status, text, json, replayed: response.headers.get(REPLAYED_HEADER) };
}

beforeAll(async () => {
  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  dir = mkdtempSync(join(tmpdir(), "gw-unit-keys-"));
  library = join(dir, "library");
  mkdirSync(library);
  mkdirSync(join(dir, "keys"));
  const summary = FileSystemWorkspaceService.prototype.episodeSummary;
  vi.spyOn(FileSystemWorkspaceService.prototype, "episodeSummary").mockImplementation(async function (this: FileSystemWorkspaceService, ...asked) {
    await made();
    return summary.apply(this, asked);
  });
  one = await open();
  const there = async (url: string, body: unknown) => expect((await post(url, body)).status, url).toBe(201);
  for (const slug of ["harbour", "quay"]) {
    await there("/api/channels", { slug, title: "Harbour" });
    await there(`/api/channels/${slug}/series`, { slug: "tides", title: "Tides" });
  }
  for (const slug of ["storm", "calm"]) {
    await there("/api/films", { slug, title: "Storm" });
    await there(`/api/films/${slug}/scenes`, { slug: "010-shore", title: "The shore" });
  }
}, 60_000);
afterAll(async () => {
  await one?.gateway.stop();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
let release = () => {};
/** Hold every making once its unit is on the disk, until what this answers is called; a test's end calls it too. */
const held = () => { step.reached = 0; step.gate = new Promise((resolve) => { release = resolve; }); return () => release(); };
afterEach(() => { release(); Object.assign(step, { disk: false, after: false, reached: 0, gate: null }); Object.assign(disk, { put: null, take: null, named: null, styled: null, look: null, gone: null, applied: null, away: null, pinning: null, unnamed: null, looks: [] }); });

interface Kind {
  /** Where it is asked for, in one parent and in another; a channel and a film have the library alone. */
  url: string;
  other?: string;
  /** Its parent, not there yet. */
  nowhere?: [url: string, make: () => Promise<unknown>];
  more?: object;
  /** Its folder in the library, and the file that says what it is. */
  at: (slug: string) => string;
  file: string;
  /** As its answers name it. */
  unit: (slug: string) => string;
}
const KINDS: Record<string, Kind> = {
  channel: { url: "/api/channels", at: (slug) => slug, file: "channel.json", unit: (slug) => slug },
  series: {
    url: "/api/channels/harbour/series", other: "/api/channels/quay/series", at: (slug) => `harbour/series/${slug}`, file: "series.json", unit: (slug) => `harbour/${slug}`,
    nowhere: ["/api/channels/later-a/series", () => post("/api/channels", { slug: "later-a", title: "Later" })],
  },
  episode: {
    url: "/api/channels/harbour/series/tides/episodes", other: "/api/channels/quay/series/tides/episodes", at: (slug) => `harbour/series/tides/episodes/${slug}`, file: "episode.json", unit: (slug) => `harbour/tides/${slug}`,
    nowhere: ["/api/channels/harbour/series/later/episodes", () => post("/api/channels/harbour/series", { slug: "later", title: "Later" })],
  },
  film: { url: "/api/films", at: (slug) => slug, file: "film.yaml", unit: (slug) => slug },
  scene: {
    url: "/api/films/storm/scenes", other: "/api/films/calm/scenes", at: (slug) => `storm/scenes/${slug}`, file: "scene.yaml", unit: (slug) => `storm/${slug}`,
    nowhere: ["/api/films/later-b/scenes", () => post("/api/films", { slug: "later-b", title: "Later" })],
  },
  shot: {
    url: "/api/films/storm/scenes/010-shore/shots", other: "/api/films/calm/scenes/010-shore/shots", more: { source: "generated" }, at: (slug) => `storm/scenes/010-shore/shots/${slug}`, file: "shot.yaml", unit: (slug) => `storm/010-shore/${slug}`,
    nowhere: ["/api/films/storm/scenes/later/shots", () => post("/api/films/storm/scenes", { slug: "later", title: "Later" })],
  },
};

/** The disk, once: it refuses with `code`. */
const failing = (code: string) => (at: string) => { throw Object.assign(new Error(`${code}: refused, '${at}'`), { code, syscall: "write", path: at }); };

/** An episode the runtime makes, in a process of its own: it ensures one, and answers 200. */
const INIT = "/api/channels/harbour/series/tides/episodes/begun/init";

it("every route that makes a unit has its case here", () => {
  const asked = [...Object.values(KINDS).map(({ url }) => url), INIT].map((url) => UNIT_MAKING_ROUTES.filter((route) => new RegExp(`^POST ${route.slice(5).replace(/:[a-z]+/g, "[^/]+")}$`).test(`POST ${url}`)));
  expect(asked.flat().sort()).toEqual([...UNIT_MAKING_ROUTES].sort());
  for (const { url } of Object.values(KINDS)) expect(takesRequestKey("POST", url), url).toBe(true);
});

/** Leave the key taken since `before` as a gateway killed before it answered does. */
function killed(before: string[]): void {
  const kept = join(library, ".requests", keyFiles().find((name) => !before.includes(name))!);
  writeFileSync(kept, JSON.stringify({ ...JSON.parse(readFileSync(kept, "utf-8")), answer: null, by: { host: "another", pid: 1, id: "gone" }, takenAt: "2026-01-01T00:00:00.000Z" }));
  utimesSync(kept, new Date(0), new Date(0));
}

const keyFiles = () => readdirSync(join(library, ".requests")).filter((name) => /^[0-9a-f]{64}\.json$/.test(name));

describe.each(Object.entries(KINDS))("a %s", (kind, { url, other, nowhere, more, at, file, unit }) => {
  const body = (slug: string, title = "One") => ({ slug, title, ...more });
  const folder = (slug: string) => join(library, at(slug));
  const beside = () => readdirSync(dirname(folder("x"))).filter((name) => name !== ".requests" && name !== ".locks").sort();

  it("asked for again with its key is made once, and answered as the first was", async () => {
    const [key, slug] = [newRequestKey(), `${kind}-again`];
    const first = await post(url, body(slug), { key });
    expect([first.status, first.replayed], first.text).toEqual([201, null]);
    const [there, manifest] = [beside(), readFileSync(join(folder(slug), file), "utf-8")];
    const second = await post(url, body(slug), { key });
    expect([second.status, second.text, second.replayed]).toEqual([201, first.text, "true"]);
    expect([beside(), readFileSync(join(folder(slug), file), "utf-8")]).toEqual([there, manifest]);
    // Its fields in another order are the same request.
    expect((await post(url, Object.fromEntries(Object.entries(body(slug)).reverse()), { key })).replayed).toBe("true");
  });

  it("asked for eight times at once with a key is made once, each answered alike", async () => {
    const [key, slug] = [newRequestKey(), `${kind}-at-once`];
    const answers = await Promise.all(Array.from({ length: 8 }, () => post(url, body(slug), { key })));
    expect(new Set(answers.map(({ status, text }) => `${status} ${text}`)).size, JSON.stringify(answers.map(({ status }) => status))).toBe(1);
    expect(answers[0]!.status).toBe(201);
    expect(answers.filter(({ replayed }) => replayed === "true")).toHaveLength(7);
  });

  it("asked for again while it is being made waits, and is answered as the first is", async () => {
    const letGo = held();
    const [key, slug] = [newRequestKey(), `${kind}-waits`];
    const first = post(url, body(slug), { key });
    await vi.waitFor(() => expect(step.reached).toBe(1), { timeout: 30_000 });
    // It is on the disk, and the answer is not out: here a client without a key was told that the name is taken.
    expect(existsSync(folder(slug))).toBe(true);
    const second = post(url, body(slug), { key });
    letGo();
    expect((await first).status).toBe(201);
    expect(await second).toMatchObject({ status: 201, text: (await first).text, replayed: "true" });
    expect(step.reached).toBe(1);
  });

  it("asked for by a first request that comes after its repeat is made once, and the late one gets the same answer", async () => {
    const [key, slug] = [newRequestKey(), `${kind}-late`];
    const { hostname, port } = new URL(one.base);
    const sent = JSON.stringify(body(slug));
    const socket = connect(Number(port), hostname);
    let answer = "";
    socket.on("data", (chunk) => { answer += String(chunk); });
    const closed = new Promise((resolve) => { socket.once("close", resolve); });
    // The first is at the gateway, but for the last byte of its body.
    socket.write(`POST ${url} HTTP/1.1\r\nHost: ${hostname}:${port}\r\nConnection: close\r\nAuthorization: Bearer ${one.operator}\r\nContent-Type: application/json\r\n${REQUEST_KEY_HEADER}: ${key}\r\nContent-Length: ${Buffer.byteLength(sent)}\r\n\r\n${sent.slice(0, -1)}`);
    const second = await post(url, body(slug), { key });
    expect([second.status, second.replayed], second.text).toEqual([201, null]);
    const there = beside();
    socket.write(sent.slice(-1));
    await closed;
    expect(answer).toMatch(/^HTTP\/1\.1 201 /);
    expect(answer.toLowerCase()).toContain(`${REPLAYED_HEADER.toLowerCase()}: true`);
    expect(answer).toContain(second.text);
    expect(beside()).toEqual(there);
  });

  it("is refused with a key sent before for another: another name, title, parent or kind", async () => {
    const [key, slug] = [newRequestKey(), `${kind}-first`];
    expect((await post(url, body(slug), { key })).status).toBe(201);
    const next = Object.values(KINDS).find((each) => each.url !== url)!;
    for (const [to, asked] of [[url, body(`${kind}-second`)], [url, body(slug, "Two")], ...(other ? [[other, body(slug)] as const] : []), [next.url, { ...body(slug), ...next.more }]] as const) {
      const refused = await post(to, asked, { key });
      expect([refused.status, refused.json.error, refused.replayed], `${to}: ${refused.text}`).toEqual([422, "REQUEST_KEY_REUSED", null]);
    }
    expect(existsSync(folder(`${kind}-second`))).toBe(false);
    if (other) expect(existsSync(folder(slug).replace("harbour", "quay").replace("storm", "calm"))).toBe(false);
  });

  it("refused is not made by a request with its key that comes later, though its name is free by then; a new key makes it", async () => {
    const [key, slug] = [newRequestKey(), `${kind}-taken`];
    mkdirSync(folder(slug));
    const first = await post(url, body(slug), { key });
    expect([first.status, first.json.error, first.json.details.unit], first.text).toEqual([409, "name-taken", unit(slug)]);
    rmSync(folder(slug), { recursive: true });
    const late = await post(url, body(slug), { key });
    expect([late.status, first.json.details.requestKey, late.json.details.requestKey], late.text).toEqual([409, "freed", "freed"]);
    expect(existsSync(folder(slug))).toBe(false);
    expect((await post(url, body(slug), { key: newRequestKey() })).status).toBe(201);
  });

  it.skipIf(!nowhere)("refused for a parent that is not there is not made by a request with its key that comes once there is one", async () => {
    const [to, make] = nowhere!;
    const key = newRequestKey();
    const first = await post(to, body("one"), { key });
    expect(first.status, first.text).toBe(404);
    await make();
    const late = await post(to, body("one"), { key });
    expect(late.status, late.text).toBeGreaterThanOrEqual(400);
    expect(late.status, late.text).toBeLessThan(500);
    // That it made nothing: its name is free for a new key.
    expect((await post(to, body("one"), { key: newRequestKey() })).status).toBe(201);
  });

  it("that could not be written leaves nothing, says that its key is freed, and is made with a new one, never with that", async () => {
    const [key, slug, there] = [newRequestKey(), `${kind}-disk`, beside()];
    step.disk = true;
    const failed = await post(url, body(slug), { key });
    expect([failed.status, failed.json.details.requestKey], failed.text).toEqual([500, "freed"]);
    expect(beside()).toEqual(there);
    step.disk = false;
    const late = await post(url, body(slug), { key });
    expect([late.status, late.json.error, late.json.details.requestKey], late.text).toEqual([409, "REQUEST_KEY_LET_GO", "freed"]);
    expect(beside()).toEqual(there);
    const next = newRequestKey();
    const again = await post(url, body(slug), { key: next });
    expect([again.status, again.replayed], again.text).toEqual([201, null]);
    expect(again.json.createdFiles).toContain(join(at(slug), file));
    expect((await post(url, body(slug), { key: next })).text).toBe(again.text);
    expect(again.text).not.toContain(library);
  });

  it("that is there when its making fails is named as there, and asked for again with its key is not made again", async () => {
    const [key, slug] = [newRequestKey(), `${kind}-unfinished`];
    step.after = true;
    const failed = await post(url, body(slug), { key });
    expect([failed.status, failed.json.error, failed.json.details], failed.text).toEqual([500, "made-unfinished", { unit: unit(slug), kind, made: true, requestKey: "kept" }]);
    expect(failed.json.message).toContain(unit(slug));
    expect(kind === "episode" ? validateSeriesAnswer("EpisodeCreationRefusal", failed.json) : ["channel", "series"].includes(kind) ? validateLibraryAnswer("UnitCreationRefusal", failed.json) : validateFilmUnits("FilmRefusal", failed.json)).toEqual([]);
    expect(existsSync(join(folder(slug), file))).toBe(true);
    step.after = false;
    expect(await post(url, body(slug), { key })).toMatchObject({ status: 500, text: failed.text, replayed: "true" });
    expect((await post(url, body(slug), { key: newRequestKey() })).json).toMatchObject({ error: "name-taken", details: { unit: unit(slug), takenBy: kind } });
  });

  it("whose name was given, though the disk said that it was not, is said to be there", async () => {
    const [key, slug] = [newRequestKey(), `${kind}-renamed`];
    for (const code of ["EIO", "EPERM"]) {
      const each = `${slug}-${code.toLowerCase()}`;
      disk.named = failing(code);
      const failed = await post(url, body(each), { key: code === "EIO" ? key : newRequestKey() });
      expect([failed.status, failed.json.error, failed.json.details], failed.text).toEqual([500, "made-unfinished", { unit: unit(each), kind, made: true, requestKey: "kept" }]);
      expect(existsSync(join(folder(each), file))).toBe(true);
      disk.named = null;
    }
    expect(beside().filter((name) => name.startsWith("."))).toEqual([]);
  });

  it("whose name was given, where the folder it was built in cannot be looked for, is said to be there", async () => {
    const [key, slug] = [newRequestKey(), `${kind}-unseen`];
    disk.named = () => { disk.look = (at) => { if (at.includes(".sergio-write")) failing("EIO")(at); }; failing("EIO")(""); };
    const failed = await post(url, body(slug), { key });
    expect([failed.status, failed.json.error, failed.json.details], failed.text).toEqual([500, "made-unfinished", { unit: unit(slug), kind, made: true, requestKey: "kept" }]);
    expect(existsSync(join(folder(slug), file))).toBe(true);
  });

  it("whose place cannot be looked at once its name was given is said not to be known", async () => {
    const [key, slug] = [newRequestKey(), `${kind}-blind`];
    disk.named = () => { disk.look = failing("EIO"); failing("EIO")(""); };
    const failed = await post(url, body(slug), { key });
    expect([failed.status, failed.json.error, failed.json.details], failed.text).toEqual([500, "making-not-known", { unit: unit(slug), kind, requestKey: "kept" }]);
    expect(failed.json.message).toMatch(/not known/);
    expect(kind === "episode" ? validateSeriesAnswer("EpisodeCreationRefusal", failed.json) : ["channel", "series"].includes(kind) ? validateLibraryAnswer("UnitCreationRefusal", failed.json) : validateFilmUnits("FilmRefusal", failed.json)).toEqual([]);
  });

  it("whose answer was not kept says where to read it, and that address answers", async () => {
    const [key, slug, before] = [newRequestKey(), `${kind}-large`, keyFiles()];
    expect((await post(url, body(slug), { key })).status).toBe(201);
    const kept = join(library, ".requests", keyFiles().find((name) => !before.includes(name))!);
    writeFileSync(kept, JSON.stringify({ ...JSON.parse(readFileSync(kept, "utf-8")), answer: null, done: 201 }));
    const again = await post(url, body(slug), { key });
    expect([again.status, again.json.error, again.json.details.status], again.text).toEqual([409, "REQUEST_KEY_ANSWER_NOT_KEPT", 201]);
    const answer = await fetch(one.base + again.json.details.read, { headers: { authorization: `Bearer ${one.operator}` } });
    expect([answer.status, (await answer.text()).includes(slug)], again.json.details.read).toEqual([200, true]);
  });

  it("whose key says nothing that can be read is not spoken of as work that is paid", async () => {
    const [key, slug, before] = [newRequestKey(), `${kind}-torn`, keyFiles()];
    expect((await post(url, body(slug), { key })).status).toBe(201);
    writeFileSync(join(library, ".requests", keyFiles().find((name) => !before.includes(name))!), "{\"requ");
    const torn = await post(url, body(slug), { key });
    expect([torn.status, torn.json.error, torn.json.details.requestKey], torn.text).toEqual([409, "REQUEST_KEY_UNANSWERED", "kept"]);
    expect(torn.json.message).not.toMatch(/paid|pay/);
    expect(torn.json.message).toMatch(/look in the library/i);
  });

  it("whose gateway was gone, and a folder that is not it has its name, is not said to be there", async () => {
    const [key, slug, before] = [newRequestKey(), `${kind}-folder`, keyFiles()];
    expect((await post(url, body(slug), { key })).status).toBe(201);
    killed(before);
    rmSync(folder(slug), { recursive: true });
    mkdirSync(folder(slug));
    const gone = await post(url, body(slug), { key });
    expect(gone.json.details, gone.text).toMatchObject({ started: [{ what: "unit", id: unit(slug), state: "not-started" }], work: "not-begun", requestKey: "freed" });
    // As `name-taken` names it: a folder that the listing shows is not one to remove.
    const listed = !["scene", "shot"].includes(kind);
    expect(gone.json.message).toMatch(listed ? new RegExp(`is a${kind === "episode" ? "n episode" : kind === "series" ? " series" : " channel"} of the library`) : /move it away or remove it/);
    if (listed) expect(gone.json.message).not.toMatch(/remove/);
  });

  it("whose gateway was gone before it answered is said to be there or not, and is not made by its key", async () => {
    const [key, slug, before] = [newRequestKey(), `${kind}-gone`, keyFiles()];
    expect((await post(url, body(slug), { key })).status).toBe(201);
    killed(before);
    const there = await post(url, body(slug), { key });
    expect([there.status, there.json.error], there.text).toEqual([409, "REQUEST_KEY_UNANSWERED"]);
    expect(there.json.details).toMatchObject({ started: [{ what: "unit", id: unit(slug), state: "completed" }], work: "not-known", requestKey: "kept" });
    expect(there.json.message).toContain(unit(slug));
    // What comes after the making is not known: a gateway can be gone before it.
    expect(there.json.message).toMatch(/not known: .*sequence.*style/);
    expect(there.json.message).not.toMatch(/nothing more/i);
    expect(there.json.message).not.toMatch(/paid|pay/);
    expect(validateGatewayError(there.json, "RequestKeyRefusal")).toEqual([]);
    rmSync(folder(slug), { recursive: true });
    const gone = await post(url, body(slug), { key });
    expect(gone.json.details).toMatchObject({ started: [{ what: "unit", id: unit(slug), state: "not-started" }], work: "not-begun", requestKey: "freed" });
    expect(existsSync(folder(slug))).toBe(false);
  });

  it("asked for of two gateways on one library with a key is made by one", { timeout: 60_000 }, async () => {
    const two = await open();
    try {
      const letGo = held();
      const [key, slug] = [newRequestKey(), `${kind}-two`];
      const first = post(url, body(slug), { key });
      await vi.waitFor(() => expect(step.reached).toBe(1), { timeout: 30_000 });
      const meanwhile = await post(url, body(slug), { key, to: two });
      expect([meanwhile.status, meanwhile.json.error, meanwhile.json.retryable]).toEqual([409, "REQUEST_KEY_AT_WORK", true]);
      letGo();
      expect((await first).status).toBe(201);
      expect(await post(url, body(slug), { key, to: two })).toMatchObject({ status: 201, text: (await first).text, replayed: "true" });
      expect(step.reached).toBe(1);
    } finally {
      await two.gateway.stop();
    }
  });

  it("that is there is refused, and a file it lacks is not made", async () => {
    const slug = `${kind}-lacks`;
    const first = await post(url, body(slug));
    expect(first.status).toBe(201);
    const lacking = (first.json.createdFiles as string[]).filter((each) => !each.endsWith(file)).map((each) => join(library, each));
    expect(lacking.length).toBeGreaterThan(2);
    for (const each of lacking) {
      const was = readFileSync(each);
      rmSync(each);
      const again = await post(url, body(slug, "Another"));
      expect([again.status, again.json.error, again.json.details], `${each}: ${again.text}`).toEqual([409, "name-taken", { takenBy: kind, unit: unit(slug) }]);
      expect(existsSync(each), each).toBe(false);
      writeFileSync(each, was);
    }
  });

  it("keeps nothing of a request without a key", async () => {
    const before = keyFiles();
    expect((await post(url, body(`${kind}-plain`))).status).toBe(201);
    expect((await post(url, body(`${kind}-plain`))).status).toBe(409);
    expect(keyFiles()).toEqual(before);
  });

  it("answers its key to the credential that sent it alone", async () => {
    const [key, slug] = [newRequestKey(), `${kind}-whose`];
    expect((await post(url, body(slug), { key })).status).toBe(201);
    expect(await post(url, body(slug), { key, as: "agent" })).toMatchObject({ status: 409, json: { error: "name-taken" }, replayed: null });
  });
});

describe("a scene that joins a sequence of its film", () => {
  const url = "/api/films/storm/scenes";
  const at = (slug: string) => join(library, "storm/scenes", slug);
  const scene = (slug: string) => ({ slug, title: "Joins", sequence: "one" });
  /** Its film cannot be told of it. */
  const silent = (meanwhile = () => {}) => { disk.put = (file) => { if (file.endsWith("film.yaml")) { meanwhile(); failing("EROFS")(file); } }; };

  it("whose film cannot be told of it, and that cannot be taken back, is said to be there", async () => {
    const [key, slug] = [newRequestKey(), "040-stays"];
    silent();
    disk.take = failing("EROFS");
    const failed = await post(url, scene(slug), { key });
    expect([failed.status, failed.json.error, failed.json.details], failed.text).toEqual([500, "made-unfinished", { unit: `storm/${slug}`, kind: "scene", made: true, requestKey: "kept" }]);
    expect(failed.json.message).toMatch(/sequence/);
    expect(existsSync(join(at(slug), "scene.yaml"))).toBe(true);
    Object.assign(disk, { put: null, take: null });
    expect((await post(url, scene(slug), { key: newRequestKey() })).json.details).toMatchObject({ takenBy: "scene", unit: `storm/${slug}` });
  });

  it("taken back whole, where its place cannot be looked at after, is said not to be known", async () => {
    const [key, slug] = [newRequestKey(), "060-blind"];
    silent();
    disk.gone = (folder) => { if (folder === at(slug)) disk.look = (file) => { if (file.startsWith(at(slug))) failing("EIO")(file); }; };
    const failed = await post(url, scene(slug), { key });
    expect([failed.status, failed.json.error, failed.json.details], failed.text).toEqual([500, "making-not-known", { unit: `storm/${slug}`, kind: "scene", requestKey: "kept" }]);
    disk.look = null;
    expect(existsSync(at(slug))).toBe(false);
  });

  it("taken back by one file alone is said to be a scene still, as the next that asks for it is told", async () => {
    const slug = "070-most";
    silent();
    let taken = 0;
    disk.take = (file) => { if ((taken += 1) > 1) failing("EROFS")(file); };
    const failed = await post(url, scene(slug), { key: newRequestKey() });
    expect([failed.status, failed.json.error, failed.json.details.left], failed.text).toEqual([500, "write-failed", [`storm/scenes/${slug}`]]);
    expect(failed.json.message).toMatch(/shows it as a scene/);
    expect(failed.json.message).not.toMatch(/remove/);
    Object.assign(disk, { put: null, take: null });
    expect((await post(url, scene(slug), { key: newRequestKey() })).json.message).toMatch(/is already a scene/);
  });

  it("taken back, but for what somebody wrote in its folder meanwhile, is not said to be there, and what stayed is", async () => {
    const [key, slug] = [newRequestKey(), "050-shared"];
    silent(() => writeFileSync(join(at(slug), "notes.md"), "theirs"));
    const failed = await post(url, scene(slug), { key });
    expect([failed.status, failed.json.error, failed.json.details], failed.text).toEqual([500, "write-failed", { unit: `storm/${slug}`, left: [`storm/scenes/${slug}`], requestKey: "kept" }]);
    expect(failed.json.message).toMatch(/stayed.*move it away or remove it/);
    expect(readdirSync(at(slug))).toEqual(["notes.md"]);
    // The way out it says is one.
    disk.put = null;
    rmSync(at(slug), { recursive: true });
    expect((await post(url, scene(slug), { key: newRequestKey() })).status).toBe(201);
  });

  it("is not made where its film cannot be told of it", async () => {
    const [key, film] = [newRequestKey(), join(library, "storm/film.yaml")];
    const was = readFileSync(film, "utf-8");
    const bad = await post(url, { slug: "030-joins", title: "Joins", sequence: "Not A Name" });
    expect([bad.status, bad.json.error]).toEqual([400, "bad-slug"]);
    expect(existsSync(join(library, "storm/scenes/030-joins"))).toBe(false);
    // Its manifest does not hold: nothing is added to it.
    writeFileSync(film, was.replace("title: Storm", "title: 7"));
    const refused = await post(url, { slug: "030-joins", title: "Joins", sequence: "one" }, { key });
    expect(refused.status, refused.text).toBeGreaterThanOrEqual(400);
    expect(existsSync(join(library, "storm/scenes/030-joins"))).toBe(false);
    writeFileSync(film, was);
    const joined = await post(url, { slug: "030-joins", title: "Joins", sequence: "one" }, { key: newRequestKey() });
    expect([joined.status, validateFilmUnits("SceneCreated", joined.json)], joined.text).toEqual([201, []]);
    expect(readFileSync(film, "utf-8")).toContain("030-joins");
  });
});

describe("an episode the runtime begins", () => {
  const episode = () => join(library, "harbour/series/tides/episodes/begun");

  it("asked for again with its key is begun once, and answered as the first was", { timeout: 60_000 }, async () => {
    const key = newRequestKey();
    const first = await post(INIT, {}, { key });
    expect([first.status, first.replayed], first.text).toEqual([200, null]);
    expect(first.json.data.path).toBe(join("harbour", "series", "tides", "episodes", "begun"));
    const yaml = join(episode(), "episode.yaml");
    const made = statSync(yaml).mtimeMs;
    // Its answer again: the runtime is not asked.
    expect(await post(INIT, {}, { key })).toMatchObject({ status: 200, text: first.text, replayed: "true" });
    expect(statSync(yaml).mtimeMs).toBe(made);
    expect((await post(INIT, { pipeline: "narrated-short" }, { key })).json.error).toBe("REQUEST_KEY_REUSED");
    // With another key the one that is there is found, and nothing of it is changed: a 200, never the 201 of a unit made.
    expect((await post(INIT, {}, { key: newRequestKey() })).status).toBe(200);
    expect(statSync(yaml).mtimeMs).toBe(made);
  });
});

it("a channel that was not made, whose gateway was gone, and a film made since by its name: the film is named, and never to be removed", async () => {
  const [key, before] = [newRequestKey(), keyFiles()];
  expect((await post("/api/channels", { slug: "since", title: "One" }, { key })).status).toBe(201);
  killed(before);
  rmSync(join(library, "since"), { recursive: true });
  expect((await post("/api/films", { slug: "since", title: "Theirs" })).status).toBe(201);
  const gone = await post("/api/channels", { slug: "since", title: "One" }, { key });
  expect(gone.json.details, gone.text).toMatchObject({ started: [{ state: "not-started" }], requestKey: "freed" });
  expect(gone.json.message).toMatch(/since is a film of the library/);
  expect(gone.json.message).not.toMatch(/remove|move/);
});

describe("a unit taken back half way", () => {
  it.each([
    ["an episode", "/api/channels/harbour/series/tides/episodes", "harbour/series/tides/episodes", "harbour/tides", {}],
    ["a series", "/api/channels/harbour/series", "harbour/series", "harbour", { style: "risograph" }],
    ["a channel", "/api/channels", "", "", { style: "risograph" }],
  ] as const)("%s is not said to be there, and what stayed of it is", async (what, url, within, above, more) => {
    const slug = `${what.split(" ")[1]}-half`;
    disk.styled = () => { throw new StyleError("the style does not hold", "bad-style"); };
    let taken = 0;
    disk.take = (file) => { if ((taken += 1) > 2) failing("EROFS")(file); };
    const failed = await post(url, { slug, title: "Half", ...more }, { key: newRequestKey() });
    expect([failed.status, failed.json.error, failed.json.details], failed.text).toEqual([500, "write-failed", { unit: join(above, slug), left: [join(within, slug)], requestKey: "kept" }]);
    expect(failed.json.message).toMatch(new RegExp(`shows it as ${what}`));
    expect(failed.json.message).not.toMatch(/remove/);
    expect(existsSync(join(library, within, slug))).toBe(true);
  });

  it.each([
    ["an episode", "/api/channels/harbour/series/tides/episodes", "harbour/series/tides/episodes", {}],
    ["a series", "/api/channels/harbour/series", "harbour/series", { style: "risograph" }],
    ["a channel", "/api/channels", "", { style: "risograph" }],
  ] as const)("%s refused for its style, where somebody wrote in its folder meanwhile, keeps its key and says what stayed", async (what, url, within, more) => {
    for (const refusal of [() => new StyleError("the style does not hold", "bad-style"), () => new DoorRefused("operator", "a file of it is a person's", {})]) {
      const slug = `${what.split(" ")[1]}-shared-${refusal() instanceof DoorRefused ? "door" : "style"}`;
      disk.styled = () => { writeFileSync(join(library, within, slug, "notes.md"), "theirs"); throw refusal(); };
      const refused = await post(url, { slug, title: "Shared", ...more }, { key: newRequestKey() });
      expect(refused.status, refused.text).toBeGreaterThanOrEqual(400);
      expect([refused.json.error, refused.json.details.left, refused.json.details.requestKey], refused.text).toEqual([what === "an episode" && slug.endsWith("style") ? "write-failed" : refusal().code, [join(within, slug)], "kept"]);
      expect(refused.json.message).toMatch(new RegExp(`shows it as ${what}`));
      expect(readdirSync(join(library, within, slug))).toEqual(["notes.md"]);
    }
  });

  it.each([
    ["an episode", "/api/channels/harbour/series/tides/episodes", {}],
    ["a series", "/api/channels/harbour/series", { style: "risograph" }],
    ["a channel", "/api/channels", { style: "risograph" }],
  ] as const)("%s refused for its style, whose place cannot be looked at after, is not said to be made", async (what, url, more) => {
    const slug = `${what.split(" ")[1]}-dark`;
    disk.styled = () => { throw new StyleError("the style does not hold", "bad-style"); };
    disk.gone = (folder) => { if (folder.endsWith(`/${slug}`)) disk.look = (at) => { if (at.includes(slug)) failing("EIO")(at); }; };
    const refused = await post(url, { slug, title: "Dark", ...more }, { key: newRequestKey() });
    expect([refused.status, refused.json.error, refused.json.details.made, refused.json.details.requestKey], refused.text).toEqual([500, "making-not-known", undefined, "kept"]);
  });

  /** Every file under a folder, with its bytes. */
  const bytes = (at: string) => Object.fromEntries((readdirSync(at, { recursive: true, encoding: "utf-8" })).filter((name) => statSync(join(at, name)).isFile()).sort().map((name) => [name, readFileSync(join(at, name), "utf-8")]));
  const SCENES = "/api/films/storm/scenes";
  const TAKEN_BACK = [
    ["an episode", "/api/channels/harbour/series/tides/episodes", "harbour/series/tides/episodes", "episode.json", {}],
    ["a series", "/api/channels/harbour/series", "harbour/series", "series.json", { style: "risograph" }],
    ["a channel", "/api/channels", "", "channel.json", { style: "risograph" }],
    ["a scene", SCENES, "storm/scenes", "scene.yaml", { sequence: "one" }],
  ] as const;
  /** Have what comes after the making fail for good, once `meanwhile` is done. */
  const failsAfter = (what: string, meanwhile: () => void) => {
    if (what === "a scene") disk.put = (file) => { if (file.endsWith("film.yaml")) { disk.put = null; meanwhile(); failing("EROFS")(file); } };
    else disk.styled = () => { disk.styled = null; meanwhile(); throw new StyleError("the style does not hold", "bad-style"); };
  };

  it.each(TAKEN_BACK)("%s taken back leaves a file of it that somebody wrote in meanwhile, and says so", async (what, url, within, file, more) => {
    const slug = `${what.split(" ")[1]}-written`;
    const place = join(within, slug);
    // Of the length it had, so that its bytes alone tell.
    let theirs = "";
    failsAfter(what, () => {
      theirs = readFileSync(join(library, place, file), "utf-8").replace("Written", "Theirs!");
      writeFileSync(join(library, place, file), theirs);
    });
    const refused = await post(url, { slug, title: "Written", ...more }, { key: newRequestKey() });
    expect([refused.status >= 400, refused.json.details.left, refused.json.details.requestKey, refused.json.details.made], refused.text).toEqual([true, [place, join(place, file)], "kept", undefined]);
    expect(refused.json.message).toContain(`${join(place, file)} stayed`);
    expect(refused.json.message).not.toMatch(/nothing of it was kept|remove/);
    expect(bytes(join(library, place))).toEqual({ [file]: theirs });
    expect(theirs).toContain("Theirs!");
  });

  it.each(TAKEN_BACK)("%s whose place somebody's own was moved to meanwhile leaves that whole, and says that the name is taken", async (what, url, within, _file, more) => {
    const [slug, theirs] = [`${what.split(" ")[1]}-swapped`, `${what.split(" ")[1]}-theirs`];
    expect((await post(url, { slug: theirs, title: "Theirs", ...more })).status).toBe(201);
    writeFileSync(join(library, within, theirs, "notes.md"), "theirs");
    const before = bytes(join(library, within, theirs));
    failsAfter(what, () => {
      renameSync(join(library, within, slug), join(dir, `aside-${slug}`));
      renameSync(join(library, within, theirs), join(library, within, slug));
    });
    const refused = await post(url, { slug, title: "Mine", ...more }, { key: newRequestKey() });
    expect([refused.status, refused.json.error, refused.json.details.takenBy, refused.json.details.left, refused.json.details.requestKey], refused.text).toEqual([409, "name-taken", what.split(" ")[1], [join(within, slug)], "kept"]);
    expect(refused.json.message).not.toMatch(/taken back|nothing of it was kept|remove/);
    expect(bytes(join(library, within, slug))).toEqual(before);
  });

  it("a channel whose style failed leaves the binding to another style that somebody put in it", async () => {
    const at = join(library, "channel-bound/style/style.yaml");
    failsAfter("a channel", () => {
      mkdirSync(dirname(at), { recursive: true });
      writeFileSync(at, "kind: StyleBinding\ntemplate: { id: theirs }\n");
    });
    const refused = await post("/api/channels", { slug: "channel-bound", title: "Mine", style: "risograph" }, { key: newRequestKey() });
    expect([refused.json.details.left, refused.json.details.requestKey], refused.text).toEqual([["channel-bound", join("channel-bound", "style")], "kept"]);
    expect(readFileSync(at, "utf-8")).toContain("theirs");
  });

  /** Units that a style is copied into, and then refused, or could not be copied whole. */
  const STYLED = [
    ["a series", "/api/channels/harbour/series", "harbour/series", 422],
    ["a channel", "/api/channels", "", 422],
    ["a film", "/api/films", "", 201],
  ] as const;
  /** Have a style fail once its files are there, and `then` done as the library is looked at to take them back: at the first look, or a later one. */
  const styledThen = (what: string, then: () => void, look = 0) => {
    const arm = () => { disk.looks = [...Array.from({ length: look }, () => () => {}), then]; };
    if (what === "a film") disk.put = (file) => { if (file.endsWith("style/style.yaml")) { disk.put = null; arm(); failing("EIO")(file); } };
    else disk.applied = () => { disk.applied = null; arm(); throw new StyleError("the style does not hold", "bad-style"); };
  };

  it.each(STYLED)("%s whose style failed leaves a file of it that somebody writes in as it is taken back", async (what, url, within, status) => {
    const slug = `${what.split(" ")[1]}-page`;
    const page = join(within, slug, "style/STYLE.md");
    let theirs = "";
    styledThen(what, () => {
      theirs = readFileSync(join(library, page), "utf-8").replace(/[a-z]/, "#");
      writeFileSync(join(library, page), theirs);
    });
    const answer = await post(url, { slug, title: "Page", style: "risograph" }, { key: newRequestKey() });
    expect(answer.status, answer.text).toBe(status);
    expect(theirs).not.toBe("");
    expect(readFileSync(join(library, page), "utf-8")).toBe(theirs);
    expect(readdirSync(join(library, within, slug, "style"))).toEqual(["STYLE.md"]);
    if (what === "a film") {
      expect(answer.json.styleNotApplied.message).toMatch(/is made, without its style/);
      return expect(answer.json.styleNotApplied.message).toMatch(new RegExp(`${page}.* stayed: something else wrote into it`));
    }
    expect([answer.json.details.left, answer.json.details.requestKey]).toEqual([[join(within, slug), join(within, slug, "style"), page], "kept"]);
    expect(answer.json.message).toContain(`${page} stayed`);
  });

  it.each(STYLED.flatMap((each) => (each[0] === "a film" ? [[...each, 0] as const] : [[...each, 0] as const, [...each, 1] as const])))("%s whose place somebody's own of the same style is moved to as it is taken back leaves that whole (%s%s%s, look %s)", async (what, url, within, _status, look) => {
    const [slug, theirs] = [`${what.split(" ")[1]}-late-${look}`, `${what.split(" ")[1]}-own-${look}`];
    expect((await post(url, { slug: theirs, title: "Own", style: "risograph" })).status).toBe(201);
    // One that lacks a file each of them is made with is another's all the same.
    rmSync(join(library, within, theirs, "README.md"));
    const before = bytes(join(library, within, theirs));
    styledThen(what, () => {
      renameSync(join(library, within, slug), join(dir, `aside-${slug}`));
      renameSync(join(library, within, theirs), join(library, within, slug));
    }, look);
    const refused = await post(url, { slug, title: "Mine", style: "risograph" }, { key: newRequestKey() });
    expect([refused.status, refused.json.error, refused.json.details?.left, refused.json.details?.requestKey], refused.text).toEqual([409, "name-taken", [join(within, slug)], "kept"]);
    expect(bytes(join(library, within, slug))).toEqual(before);
  });

  it.each([
    ["its style's files", "away", (at: string) => at.includes("/style/")],
    ["its own files", "away", (at: string) => !at.includes("/style/")],
    ["its style's folders", "gone", (at: string) => at.includes("/style/")],
    ["its own folders", "gone", (at: string) => !at.includes("/style")],
  ] as const)("another process that moves its own there between two of %s has nothing of it taken, a file or an empty folder", async (what, taken, of) => {
    const word = what.replace(/[^a-z]+/g, "-");
    const [slug, theirs] = [`half-${word}`, `other-${word}`];
    expect((await post("/api/channels", { slug: theirs, title: "Own", style: "risograph" })).status).toBe(201);
    // A style of theirs with nothing in it yet: its folders are as empty as the ones being taken back.
    if (what === "its style's folders") for (const at of readdirSync(join(library, theirs, "style"))) {
      rmSync(join(library, theirs, "style", at), { recursive: true });
    }
    const all = () => readdirSync(join(library, slug), { recursive: true, encoding: "utf-8" }).sort();
    let before: string[] = [];
    styledThen("a channel", () => {
      disk[taken] = (at) => {
        if (!of(at)) return;
        disk[taken] = null;
        renameSync(join(library, slug), join(dir, `aside-${slug}`));
        renameSync(join(library, theirs), join(library, slug));
        before = all();
      };
    });
    const refused = await post("/api/channels", { slug, title: "Mine", style: "risograph" }, { key: newRequestKey() });
    expect([refused.status, refused.json.error, refused.json.details?.requestKey], refused.text).toEqual([409, "name-taken", "kept"]);
    expect(before.length).toBeGreaterThan(5);
    expect(all()).toEqual(before);
  });

  it.each(STYLED)("%s that somebody else gave the same style first is made, says that its own was not applied, and leaves theirs whole", async (what, url, within) => {
    const slug = `${what.split(" ")[1]}-outrun`;
    const theirs = join(library, within, slug, "style");
    let [status, before] = [0, {}];
    disk.styled = async () => {
      disk.styled = null;
      // Asked as it is: this route's answer says where the style is on the machine (#307), which `post` refuses.
      status = (await fetch(`${one.base}/api/style/${what === "a series" ? `harbour/${slug}` : `${slug}/_`}`, {
        method: "POST", headers: { authorization: `Bearer ${one.operator}`, "content-type": "application/json" }, body: JSON.stringify({ style: "risograph" }),
      })).status;
      before = bytes(theirs);
    };
    const answer = await post(url, { slug, title: "Mine", style: "risograph" }, { key: newRequestKey() });
    expect([status, answer.status, answer.json.style, answer.json.styleNotApplied?.code], answer.text).toEqual([201, 201, null, "style-exists"]);
    expect(answer.json.styleNotApplied.message).toMatch(/is made.*already has risograph/);
    expect(answer.json.styleNotApplied.message).not.toMatch(/taken back|without its style/);
    expect(Object.keys(before).length).toBeGreaterThan(3);
    expect(bytes(theirs)).toEqual(before);
    // The unit's own files stay under it.
    for (const file of answer.json.createdFiles as string[]) expect(existsSync(join(library, file)), file).toBe(true);
  });

  it.each([
    ["an episode", "/api/channels/harbour/series/pinned/episodes", "harbour/series/pinned/episodes", {}],
    ["a scene", "/api/films/pinned/scenes", "pinned/scenes", {}],
    ["a shot", "/api/films/pinned/scenes/one/shots", "pinned/scenes/one/shots", { source: "generated" }],
  ] as const)("%s whose place somebody's own is moved to as the style it reads is noted has no pin added there, nor its own replaced", async (what, url, within, more) => {
    for (const [at, body] of [["/api/channels/harbour/series", { slug: "pinned" }], ["/api/films", { slug: "pinned" }], ["/api/films/pinned/scenes", { slug: "one" }]] as const) {
      if (!existsSync(join(library, at.includes("channels") ? "harbour/series/pinned" : at.endsWith("scenes") ? "pinned/scenes/one" : "pinned"))) {
        expect((await post(at, { ...body, title: "Pinned", ...(at.endsWith("scenes") ? {} : { style: "risograph" }) })).status, at).toBe(201);
      }
    }
    for (const pin of ["none", "theirs"]) {
      const [slug, theirs] = [`${what.split(" ")[1]}-pin-${pin}`, `${what.split(" ")[1]}-own-pin-${pin}`];
      expect((await post(url, { slug: theirs, title: "Own", ...more })).status).toBe(201);
      const file = join(library, within, theirs, "source/pins/style.json");
      if (pin === "none") rmSync(file);
      else writeFileSync(file, readFileSync(file, "utf-8").replace(/"project": "[^"]+"|"path": "[^"]+"|"channel": "[^"]+"/, (was) => was.replace(/: ".*"/, ': "elsewhere"')).replace(/"pinnedAt": "[^"]+"/, '"pinnedAt": "2020-01-01T00:00:00.000Z"'));
      const before = bytes(join(library, within, theirs));
      disk.pinning = () => {
        disk.pinning = null;
        renameSync(join(library, within, slug), join(dir, `aside-${slug}`));
        renameSync(join(library, within, theirs), join(library, within, slug));
      };
      const refused = await post(url, { slug, title: "Mine", ...more }, { key: newRequestKey() });
      expect([refused.status, refused.json.error, refused.json.details?.requestKey], refused.text).toEqual([409, "name-taken", "kept"]);
      expect(bytes(join(library, within, slug))).toEqual(before);
    }
  });

  it.each(["none", "theirs"])("a film whose place somebody's own is moved to between its style and its pin has none written there (their pin: %s)", async (pin) => {
    const [slug, theirs] = [`film-between-${pin}`, `film-between-own-${pin}`];
    expect((await post("/api/films", { slug: theirs, title: "Own", ...(pin === "none" ? {} : { style: "risograph" }) })).status).toBe(201);
    const before = bytes(join(library, theirs));
    expect(existsSync(join(library, theirs, "source/pins/style.json"))).toBe(pin === "theirs");
    let swapped = 0;
    disk.put = (file) => {
      if (!file.endsWith(join(slug, "style", "style.yaml"))) return;
      disk.put = null;
      // The next look is the pin's: the style is copied whole by then.
      disk.looks = [() => {
        swapped += 1;
        expect(existsSync(join(library, slug, "style/style.yaml"))).toBe(true);
        renameSync(join(library, slug), join(dir, `aside-${slug}`));
        renameSync(join(library, theirs), join(library, slug));
      }];
    };
    const refused = await post("/api/films", { slug, title: "Mine", style: "risograph" }, { key: newRequestKey() });
    expect(swapped).toBe(1);
    expect([refused.status, refused.json.error, refused.json.details?.requestKey], refused.text).toEqual([409, "name-taken", "kept"]);
    expect(bytes(join(library, slug))).toEqual(before);
  });

  it.each(STYLED)("%s whose place somebody's own, with no style, is moved to before the style is copied has none written in it", async (what, url, within) => {
    const [slug, theirs] = [`${what.split(" ")[1]}-early`, `${what.split(" ")[1]}-unstyled`];
    expect((await post(url, { slug: theirs, title: "Plain" })).status).toBe(201);
    const before = bytes(join(library, within, theirs));
    disk.styled = () => {
      disk.styled = null;
      disk.looks = [() => {
        renameSync(join(library, within, slug), join(dir, `aside-${slug}`));
        renameSync(join(library, within, theirs), join(library, within, slug));
      }];
    };
    const refused = await post(url, { slug, title: "Mine", style: "risograph" }, { key: newRequestKey() });
    expect([refused.status, refused.json.error, refused.json.details?.requestKey], refused.text).toEqual([409, "name-taken", "kept"]);
    expect(bytes(join(library, within, slug))).toEqual(before);
  });

  it.each(STYLED.slice(0, 2))("%s whose style failed leaves its binding where somebody edited it", async (what, url, within) => {
    const slug = `${what.split(" ")[1]}-binding`;
    const at = join(within, slug, "style/style.yaml");
    styledThen(what, () => writeFileSync(join(library, at), `${readFileSync(join(library, at), "utf-8")}note: theirs\n`));
    const refused = await post(url, { slug, title: "Bound", style: "risograph" }, { key: newRequestKey() });
    expect([refused.status, refused.json.details.left, refused.json.details.requestKey], refused.text).toEqual([422, [join(within, slug), join(within, slug, "style"), at], "kept"]);
    expect(readFileSync(join(library, at), "utf-8")).toContain("note: theirs");
  });

  it.each([
    ["an episode", "/api/channels/harbour/series/tides/episodes", "harbour/series/tides/episodes", {}],
    ["a scene", SCENES, "storm/scenes", {}],
    ["a shot", "/api/films/storm/scenes/010-shore/shots", "storm/scenes/010-shore/shots", { source: "generated" }],
  ] as const)("%s whose place somebody's own was moved to before it was answered is not said to be made", async (what, url, within, more) => {
    const [slug, theirs] = [`${what.split(" ")[1]}-moved`, `${what.split(" ")[1]}-other`];
    expect((await post(url, { slug: theirs, title: "Other", ...more })).status).toBe(201);
    const before = bytes(join(library, within, theirs));
    disk.styled = () => {
      disk.styled = null;
      renameSync(join(library, within, slug), join(dir, `aside-${slug}`));
      renameSync(join(library, within, theirs), join(library, within, slug));
    };
    const refused = await post(url, { slug, title: "Mine", ...more }, { key: newRequestKey() });
    expect([refused.status, refused.json.error, refused.json.details?.takenBy, refused.json.details?.requestKey], refused.text).toEqual([409, "name-taken", what.split(" ")[1], "kept"]);
    expect(bytes(join(library, within, slug))).toEqual(before);
  });

  it("whose rename did not happen, where that cannot be told, leaves what was built, whole and shown nowhere", async () => {
    disk.unnamed = () => { disk.look = failing("EIO"); failing("EIO")(""); };
    const failed = await post("/api/channels", { slug: "never-told", title: "Mine" }, { key: newRequestKey() });
    expect([failed.status, failed.json.error], failed.text).toEqual([500, "making-not-known"]);
    disk.look = null;
    const built = readdirSync(library).filter((name) => name.includes("never-told"));
    expect(built).toEqual([expect.stringMatching(/^\..*\.sergio-write$/)]);
    expect(existsSync(join(library, built[0]!, "channel.json"))).toBe(true);
    const listed = await (await fetch(`${one.base}/api/channels`, { headers: { authorization: `Bearer ${one.operator}` } })).text();
    expect(listed).not.toContain("never-told");
    rmSync(join(library, built[0]!), { recursive: true });
  });

  it("a film whose place somebody's own was moved to, its style failing, keeps the style that one has", async () => {
    expect((await post("/api/films", { slug: "film-theirs", title: "Theirs", style: "risograph" })).status).toBe(201);
    const before = bytes(join(library, "film-theirs"));
    disk.styled = () => {
      disk.styled = null;
      renameSync(join(library, "film-swapped"), join(dir, "aside-film"));
      renameSync(join(library, "film-theirs"), join(library, "film-swapped"));
      throw new StyleError("the style does not hold", "bad-style");
    };
    const refused = await post("/api/films", { slug: "film-swapped", title: "Mine", style: "risograph" }, { key: newRequestKey() });
    expect([refused.status, refused.json.error, refused.json.details.requestKey], refused.text).toEqual([409, "name-taken", "kept"]);
    expect(bytes(join(library, "film-swapped"))).toEqual(before);
  });

  it("whose folder was gone from its place, where somebody made one, is told that the name is taken", async () => {
    const at = join(library, "taken-since");
    disk.named = () => { renameSync(at, join(dir, "aside-since")); mkdirSync(at); writeFileSync(join(at, "notes.md"), "theirs"); failing("EIO")(at); };
    const refused = await post("/api/channels", { slug: "taken-since", title: "Mine" }, { key: newRequestKey() });
    expect([refused.status, refused.json.error, refused.json.details], refused.text).toEqual([409, "name-taken", { unit: "taken-since", takenBy: "channel", left: ["taken-since"], requestKey: "kept" }]);
    expect(refused.json.message).not.toMatch(/taken back/);
    expect(readdirSync(at)).toEqual(["notes.md"]);
  });

  it("whose name was given though the disk said not has nothing removed by the name it was built under", async () => {
    // As a stale view of a network disk has it: the old name still leads to the folder.
    disk.named = (file) => { stale.to = file; failing("EIO")(file); };
    try {
      const failed = await post("/api/channels", { slug: "stale-view", title: "Mine" }, { key: newRequestKey() });
      expect([failed.status, failed.json.error], failed.text).toEqual([500, "made-unfinished"]);
      expect(stale.removed).toEqual([]);
      expect(existsSync(join(library, "stale-view", "channel.json"))).toBe(true);
    } finally {
      stale.to = null;
    }
  });

  it("with nobody else's in it, takes back the folder it was to be in too, where its making made that", async () => {
    expect((await post("/api/channels/harbour/series", { slug: "bare-alone", title: "Bare" })).status).toBe(201);
    const episodes = join(library, "harbour/series/bare-alone/episodes");
    rmSync(episodes, { recursive: true });
    failsAfter("an episode", () => {});
    const refused = await post("/api/channels/harbour/series/bare-alone/episodes", { slug: "mine", title: "Mine" }, { key: newRequestKey() });
    expect([refused.status, refused.json.details], refused.text).toEqual([500, { unit: "harbour/bare-alone/mine", requestKey: "freed" }]);
    expect(existsSync(episodes)).toBe(false);
  });

  it("does not name the folder it was to be in, which holds another's", async () => {
    expect((await post("/api/channels/harbour/series", { slug: "bare", title: "Bare" })).status).toBe(201);
    const episodes = join(library, "harbour/series/bare/episodes");
    rmSync(episodes, { recursive: true });
    disk.styled = () => {
      mkdirSync(join(episodes, "theirs"));
      writeFileSync(join(episodes, "theirs/episode.json"), "{}");
      throw new StyleError("the style does not hold", "bad-style");
    };
    const refused = await post("/api/channels/harbour/series/bare/episodes", { slug: "mine", title: "Mine" }, { key: newRequestKey() });
    expect([refused.status, refused.json.details], refused.text).toEqual([500, { unit: "harbour/bare/mine", requestKey: "freed" }]);
    expect(refused.json.message).not.toMatch(/stayed|remove/);
    expect(readdirSync(episodes)).toEqual(["theirs"]);
  });
});

it("what is logged of a unit that is there names no place of the machine", () => {
  const error = vi.fn();
  notMade({ log: { error } } as never, new MadeUnfinished("film", "storm", Object.assign(new Error("EROFS: read-only, open '/srv/library/storm/film.yaml'"), { code: "EROFS", path: "/srv/library/storm/film.yaml" })));
  expect(error).toHaveBeenCalledTimes(1);
  expect(error.mock.calls[0]![0]).toEqual({ unit: "storm", code: "EROFS" });
});

describe("an episode the runtime begins, not to its end", () => {
  const at = (slug: string) => join(library, "harbour/series/tides/episodes", slug);
  const init = (slug: string) => `/api/channels/harbour/series/tides/episodes/${slug}/init`;

  it("whose gateway was killed once it had its folder, and no file yet, is not said to be made", async () => {
    const [key, before, id] = [newRequestKey(), keyFiles(), "harbour/tides/begun-killed"];
    const runtime = vi.spyOn(RuntimeClient.prototype, "init").mockImplementation(async () => {
      mkdirSync(at("begun-killed"));
      return { ok: true, data: {} } as never;
    });
    try {
      expect((await post(init("begun-killed"), {}, { key })).status).toBe(200);
      killed(before);
      const there = await post(init("begun-killed"), {}, { key });
      expect([there.status, there.json.error, there.json.details.started, there.json.details.work], there.text).toEqual([409, "REQUEST_KEY_UNANSWERED", [{ what: "unit", id, state: "not-known" }], "not-known"]);
      expect(there.json.message).not.toMatch(/paid|pay/);
      rmSync(at("begun-killed"), { recursive: true });
      const gone = await post(init("begun-killed"), {}, { key });
      expect([gone.json.details.started, gone.json.details.work]).toEqual([[{ what: "unit", id, state: "not-started" }], "not-begun"]);
      expect(runtime).toHaveBeenCalledTimes(1);
    } finally {
      runtime.mockRestore();
    }
  });

  it("that is there when what asked for it fails keeps its key, and a new one finds it and changes nothing of it", { timeout: 60_000 }, async () => {
    const [key, real] = [newRequestKey(), RuntimeClient.prototype.init];
    const runtime = vi.spyOn(RuntimeClient.prototype, "init").mockImplementationOnce(async function (this: RuntimeClient, ...asked) {
      expect((await real.apply(this, asked)).ok).toBe(true);
      throw new Error("the loop fell over");
    });
    try {
      const failed = await post(init("begun-failed"), {}, { key });
      expect([failed.status, failed.json.details.requestKey], failed.text).toEqual([500, "kept"]);
      expect(await post(init("begun-failed"), {}, { key })).toMatchObject({ status: 500, text: failed.text, replayed: "true" });
      const yaml = join(at("begun-failed"), "episode.yaml");
      const made = statSync(yaml).mtimeMs;
      const again = await post(init("begun-failed"), {}, { key: newRequestKey() });
      expect([again.status, again.replayed], again.text).toEqual([200, null]);
      expect(statSync(yaml).mtimeMs).toBe(made);
    } finally {
      runtime.mockRestore();
    }
  });
});

describe("the keys of the makings", () => {
  it("are read by no route, at the library's top as at a level's", async () => {
    expect((await post("/api/channels", { slug: "for-its-key", title: "One" }, { key: newRequestKey() })).status).toBe(201);
    const name = keyFiles()[0]!;
    for (const url of [`/library/.requests/${name}`, `/library/harbour/..%2F.requests%2F${name}`, "/api/channels/.requests/files"]) {
      const answer = await fetch(one.base + url, { headers: { authorization: `Bearer ${one.operator}` } });
      const text = await answer.text();
      expect(answer.status, `${url}: ${text}`).toBeGreaterThanOrEqual(400);
      expect(text).not.toContain("takenAt");
    }
    const listed = await (await fetch(`${one.base}/api/channels`, { headers: { authorization: `Bearer ${one.operator}` } })).text();
    expect(listed).not.toContain(".requests");
  });
});
