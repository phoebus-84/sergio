// How a series is meant to be made and what an episode corrects of it, from
// the application (ADR-0082): a whole gateway over a scratch library, every
// answer and every refusal held to series-answers.schema.json. And a film with
// scenes, whose answers are held as they were before a series had any.

import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import { validateLibraryAnswer } from "@studio/contracts/src/library-answers.mjs";
import { SERIES_REFUSALS, SERIES_ROUTES, validateSeriesAnswer } from "@studio/contracts/src/series-answers.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import type { GatewayEvent } from "../src/events/bus.js";
import { createGateway } from "../src/server.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "gw-series-approach-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const CHANNEL = "/api/channels/harbour";
const SERIES = `${CHANNEL}/series/tides`;
const EPISODE = `${SERIES}/episodes/spring`;
const APPROACH = { picture: { sources: ["stock", "graphics"], mostly: "stock" }, sound: { voice: "cloned", music: "code" }, direction: "Short sentences." };
const from = (level: string, value: unknown) => ({ value, from: level });
const FROM_SERIES = {
  picture: from("series", APPROACH.picture),
  sound: { voice: from("series", "cloned"), music: from("series", "code"), effects: null, ambience: null },
  direction: from("series", APPROACH.direction),
};
const ROUTE_OF = { series: "/api/channels/:channel/series/:series/manifest", episode: "/api/channels/:channel/series/:series/episodes/:episode/manifest" } as const;

async function studio() {
  const root = scratch();
  const keys = scratch();
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [root] });
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.logging.level = "fatal";
  const token = resolveToken(config.token);
  const operator = resolveOperatorKey(config.operatorKey.file);
  const gateway = await createGateway(config, token);
  cleanups.push(() => gateway.stop());
  const events: GatewayEvent[] = [];
  gateway.events.bus.subscribe({ send: (event) => events.push(event), close: () => {}, isAlive: () => true });
  const send = async (method: "GET" | "PUT" | "POST", url: string, body?: unknown, by: "person" | "agent" = "person", step?: string) => {
    const response = await gateway.app.inject({ method, url, headers: { authorization: `Bearer ${by === "person" ? operator : token}`, ...(step ? { "x-correlation-id": step } : {}) }, ...(body === undefined ? {} : { payload: body as object }) });
    return { status: response.statusCode, body: response.json() };
  };
  /** A manifest route's answer or refusal, held to its definition. */
  const ask = async (method: "GET" | "PUT", level: keyof typeof ROUTE_OF, url: string, body?: unknown, status = 200, by: "person" | "agent" = "person", step?: string) => {
    const answer = await send(method, url, body, by, step);
    expect(answer.status, `${method} ${url}: ${JSON.stringify(answer.body)}`).toBe(status);
    // No answer says where the library is on the machine.
    expect(JSON.stringify(answer.body)).not.toContain(root);
    const route = `${method} ${ROUTE_OF[level]}`;
    expect(validateSeriesAnswer(status < 400 ? SERIES_ROUTES[route]! : SERIES_REFUSALS[route]!, answer.body), JSON.stringify(answer.body)).toEqual([]);
    return answer.body;
  };
  const make = async (approach?: unknown) => {
    expect((await send("POST", "/api/channels", { slug: "harbour", title: "Harbour" })).status).toBe(201);
    expect((await send("POST", `${CHANNEL}/series`, { slug: "tides", title: "Tides", ...(approach === undefined ? {} : { approach }) })).status).toBe(201);
    expect((await send("POST", `${SERIES}/episodes`, { slug: "spring", title: "Spring" })).status).toBe(201);
  };
  const series = join(root, "harbour", "series", "tides");
  const episode = join(series, "episodes", "spring");
  const history = () => parseJournal(readFileSync(join(episode, JOURNAL_RELATIVE_PATH), "utf-8")).filter((line) => line.type === "manifest-changed");
  return { root, series, episode, events, send, ask, make, history, gateway };
}

describe("a series' and an episode's approach, at their making", () => {
  it("is kept as asked: the episode reads its series' where it says nothing", async () => {
    const s = await studio();
    await s.make({ ...APPROACH, direction: `  ${APPROACH.direction}  ` });
    expect(JSON.parse(readFileSync(join(s.series, "series.json"), "utf-8")).approach).toEqual(APPROACH);
    expect(await s.ask("GET", "series", `${SERIES}/manifest`)).toMatchObject({ unit: { channel: "harbour", series: "tides" }, approach: FROM_SERIES, approachUnread: [], problems: [] });
    expect(await s.ask("GET", "episode", `${EPISODE}/manifest`)).toMatchObject({ approach: FROM_SERIES, approachUnread: [], problems: [] });
    expect((await s.send("POST", `${SERIES}/episodes`, { slug: "neap", title: "Neap", approach: { sound: { music: "none" } } })).status).toBe(201);
    expect((await s.ask("GET", "episode", `${SERIES}/episodes/neap/manifest`)).approach).toEqual({ ...FROM_SERIES, sound: { ...FROM_SERIES.sound, music: from("episode", "none") } });
  });

  it("is refused where it does not hold, and to a channel, and nothing is made", async () => {
    const s = await studio();
    await s.make();
    const bad = { picture: { sources: ["stock"], mostly: "screen" } };
    const series = await s.send("POST", `${CHANNEL}/series`, { slug: "ebb", title: "Ebb", approach: bad });
    expect(series).toMatchObject({ status: 400, body: { error: "bad-input", details: { field: "approach", problems: [{ path: "$.approach.picture.mostly" }] } } });
    expect(validateLibraryAnswer("UnitCreationRefusal", series.body)).toEqual([]);
    expect(existsSync(join(s.root, "harbour", "series", "ebb"))).toBe(false);
    const episode = await s.send("POST", `${SERIES}/episodes`, { slug: "ebb", title: "Ebb", approach: bad });
    expect(episode).toMatchObject({ status: 400, body: { error: "bad-input", details: { field: "approach" } } });
    expect(validateSeriesAnswer("EpisodeCreationRefusal", episode.body)).toEqual([]);
    expect(existsSync(join(s.series, "episodes", "ebb"))).toBe(false);
    const channel = await s.send("POST", "/api/channels", { slug: "shore", title: "Shore", approach: APPROACH });
    expect(channel).toMatchObject({ status: 400, body: { error: "bad-input", details: { field: "approach" } } });
    expect(existsSync(join(s.root, "shore"))).toBe(false);
  });
});

describe("a series' approach changed", () => {
  it("is merged part by part, holds for its episodes at once, and what it replaced is kept and can be put back", async () => {
    const s = await studio();
    await s.make(APPROACH);
    const { hash } = await s.ask("GET", "series", `${SERIES}/manifest`);
    const changed = await s.ask("PUT", "series", `${SERIES}/manifest`, { set: { approach: { sound: { music: null, ambience: "own" }, direction: "Slow." } }, expectedHash: hash });
    expect(changed.approach).toEqual({ picture: FROM_SERIES.picture, sound: { voice: from("series", "cloned"), music: null, effects: null, ambience: from("series", "own") }, direction: from("series", "Slow.") });
    expect(changed.manifest).toMatchObject({ title: "Tides", slug: "tides" });
    expect((await s.ask("GET", "episode", `${EPISODE}/manifest`)).approach).toEqual(changed.approach);
    expect(await s.ask("PUT", "series", `${SERIES}/manifest`, { set: { approach: null }, expectedHash: hash }, 409)).toMatchObject({ error: "revision-conflict", details: { expectedHash: hash, hash: changed.hash } });

    const { revisions } = (await s.send("GET", `${SERIES}/revisions?path=series.json`)).body;
    expect(revisions).toHaveLength(1);
    expect((await s.send("POST", `${SERIES}/revisions/restore`, { path: "series.json", id: revisions[0].id })).status).toBe(200);
    expect(await s.ask("GET", "series", `${SERIES}/manifest`)).toMatchObject({ approach: FROM_SERIES, hash });
    // The episodes' journals say nothing of it: nothing of theirs changed.
    expect(s.history()).toEqual([]);
  });

  it("is a person's and the agent's to change, as a film's is; not through a link to a file that is a person's", async () => {
    const s = await studio();
    await s.make();
    expect((await s.ask("PUT", "series", `${SERIES}/manifest`, { set: { approach: { direction: "The agent's." } } }, 200, "agent")).approach.direction).toEqual(from("series", "The agent's."));
    expect((await s.ask("PUT", "episode", `${EPISODE}/manifest`, { set: { approach: { direction: "Its own." } } }, 200, "agent")).approach.direction).toEqual(from("episode", "Its own."));
    expect(s.history()).toMatchObject([{ actor: "gateway", data: { keys: ["approach"], origin: "agent" } }]);
    writeFileSync(join(s.series, "settings.yaml"), "{}\n");
    rmSync(join(s.series, "series.json"));
    symlinkSync("settings.yaml", join(s.series, "series.json"));
    expect(await s.ask("PUT", "series", `${SERIES}/manifest`, { set: { approach: { direction: "Over." } } }, 403, "agent")).toMatchObject({ error: "operator" });
    expect(readFileSync(join(s.series, "settings.yaml"), "utf-8")).toBe("{}\n");
  });

  it("is a line of the series' own journal, with who asked, and its undo puts back what it replaced", async () => {
    const s = await studio();
    await s.make(APPROACH);
    const own = async () => (await s.send("GET", `${SERIES}/journal?own=true`)).body.entries as { unit: string; event: { type: string; actor: string; data: Record<string, unknown> }; undo: { method: "POST"; path: string; body: unknown } }[];
    expect(await own()).toEqual([]);
    await s.ask("PUT", "series", `${SERIES}/manifest`, { set: { approach: { direction: "Slow." } } });
    await s.ask("PUT", "series", `${SERIES}/manifest`, { set: { approach: { sound: { music: "none" } } } }, 200, "agent");
    // What changes nothing, and what is refused, are no lines.
    await s.ask("PUT", "series", `${SERIES}/manifest`, { set: { approach: { direction: "Slow." } } });
    await s.ask("PUT", "series", `${SERIES}/manifest`, { set: { approach: { sound: { music: "loud" } } } }, 422);
    const lines = await own();
    expect(lines).toMatchObject([["gateway", "agent"], ["human", "human"]].map(([actor, origin]) => ({
      unit: "harbour/tides/_", event: { type: "file-changed", actor, data: { change: "written", path: "series.json", origin, previous: expect.any(String) } },
    })));
    const { undo } = lines[0]!;
    expect((await s.send(undo.method, undo.path, undo.body)).status).toBe(200);
    expect((await s.ask("GET", "series", `${SERIES}/manifest`)).approach).toEqual({ ...FROM_SERIES, direction: from("series", "Slow.") });
    expect((await s.ask("GET", "episode", `${EPISODE}/manifest`)).approach.sound).toEqual(FROM_SERIES.sound);
    // The episode's own journal has none of it.
    expect(s.history()).toEqual([]);
  });

  it("is a line of the step its request names, and the line that makes the file has no undo", async () => {
    const s = await studio();
    await s.make();
    rmSync(join(s.series, "series.json"));
    const steps = ["edit_01KCAW2Q0000000000000000G2", "edit_01KCAW2Q0000000000000000G3"];
    for (const [i, step] of steps.entries()) await s.ask("PUT", "series", `${SERIES}/manifest`, { set: { approach: { direction: `Take ${i}.` } } }, 200, "person", step);
    const { entries } = (await s.send("GET", `${SERIES}/journal?own=true`)).body;
    expect(entries).toMatchObject([
      { event: { correlationId: steps[1], data: { change: "written", path: "series.json" } }, undo: { method: "POST" } },
      { event: { correlationId: steps[0], data: { change: "created", path: "series.json" } }, undo: null },
    ]);
  });

  it("is not written through a link to a record only the engine writes, whoever asks", async () => {
    const s = await studio();
    await s.make();
    const record = join(s.series, "templates", "tide-short", "references", "first.json");
    mkdirSync(join(record, ".."), { recursive: true });
    writeFileSync(record, '{"signed":true}\n');
    rmSync(join(s.series, "series.json"));
    symlinkSync(record, join(s.series, "series.json"));
    for (const by of ["person", "agent"] as const) {
      expect(await s.ask("PUT", "series", `${SERIES}/manifest`, { set: { approach: { direction: "Over." } } }, 403, by)).toMatchObject({ error: "ENGINE_RECORD" });
    }
    expect(readFileSync(record, "utf-8")).toBe('{"signed":true}\n');
  });

  it("refuses a bad approach where it is, a body it does not take, and what is not there", async () => {
    const s = await studio();
    await s.make(APPROACH);
    const before = readFileSync(join(s.series, "series.json"), "utf-8");
    for (const [approach, path] of [[{ picture: { sources: ["footage"] } }, "$.approach.picture.mostly"], [{ sound: { voice: 3 } }, "$.approach.sound.voice"], ["loud", "$.approach"]] as const) {
      for (const [level, url] of [["series", SERIES], ["episode", EPISODE]] as const) {
        if (level === "episode" && path.endsWith("mostly")) continue; // the episode has no `mostly` of its own to go against
        const refused = await s.ask("PUT", level, `${url}/manifest`, { set: { approach } }, 422);
        expect(refused).toMatchObject({ error: "bad-manifest", details: { problems: [expect.objectContaining({ path }), ...(path.endsWith("voice") ? [expect.anything()] : [])] } });
      }
    }
    for (const body of [{ set: { title: "Ebb" } }, { approach: APPROACH }, { set: [] }, { expectedHash: "abc" }, []]) {
      expect(await s.ask("PUT", "series", `${SERIES}/manifest`, body, 400), JSON.stringify(body)).toMatchObject({ error: "bad-input", message: expect.stringMatching(/`approach`\), and nothing else$/) });
    }
    expect(readFileSync(join(s.series, "series.json"), "utf-8")).toBe(before);
    expect(await s.ask("GET", "series", `${CHANNEL}/series/fog/manifest`, undefined, 404)).toMatchObject({ error: "SERIES_NOT_FOUND" });
    expect(await s.ask("PUT", "series", `/api/channels/fog/series/tides/manifest`, {}, 404)).toMatchObject({ error: "CHANNEL_NOT_FOUND" });
  });

  it("of eight at once, each of another field or part, every one holds", async () => {
    const s = await studio();
    await s.make();
    const each = [{ sound: { voice: "none" } }, { sound: { music: "own" } }, { sound: { effects: "code" } }, { sound: { ambience: "stock" } }, { direction: "Slow." }, { picture: { sources: ["screen"] } }, { direction: "Slow." }, { sound: { voice: "none" } }];
    await Promise.all(each.map((approach) => s.ask("PUT", "series", `${SERIES}/manifest`, { set: { approach } })));
    expect((await s.ask("GET", "series", `${SERIES}/manifest`)).manifest.approach).toEqual({ sound: { voice: "none", music: "own", effects: "code", ambience: "stock" }, direction: "Slow.", picture: { sources: ["screen"] } });
  });
});

describe("an episode's approach changed", () => {
  it("corrects one field, takes it back, and is journaled and said as the episode's record is", async () => {
    const s = await studio();
    await s.make(APPROACH);
    const set = await s.ask("PUT", "episode", `${EPISODE}/manifest`, { set: { approach: { sound: { voice: "recorded" } } } });
    expect(set.approach).toEqual({ ...FROM_SERIES, sound: { ...FROM_SERIES.sound, voice: from("episode", "recorded") } });
    const back = await s.ask("PUT", "episode", `${EPISODE}/manifest`, { set: { approach: { sound: { voice: null } } }, expectedHash: set.hash });
    expect(back.approach).toEqual(FROM_SERIES);
    // Taken back again, there is nothing to say.
    await s.ask("PUT", "episode", `${EPISODE}/manifest`, { set: { approach: null } });
    expect(s.history()).toMatchObject([1, 2].map(() => ({ actor: "human", data: { document: "manifest", keys: ["approach"], origin: "human" } })));
    expect(s.events.filter((event) => event.type === "unit.manifest-changed")).toHaveLength(2);
  });

  it("answers its own parts when its series' file is a pipe nobody writes to, and says the rest unread", async () => {
    const s = await studio();
    await s.make(APPROACH);
    await s.ask("PUT", "episode", `${EPISODE}/manifest`, { set: { approach: { sound: { voice: "recorded" } } } });
    rmSync(join(s.series, "series.json"));
    execFileSync("mkfifo", [join(s.series, "series.json")]);
    expect(await s.ask("GET", "episode", `${EPISODE}/manifest`)).toMatchObject({
      approach: { picture: null, sound: { voice: from("episode", "recorded"), music: null }, direction: null },
      approachUnread: ["series"], problems: [{ file: "series.json", code: "unreadable" }],
    });
    expect(await s.ask("GET", "series", `${SERIES}/manifest`)).toMatchObject({ approachUnread: ["series"], hash: null });
    expect(await s.ask("PUT", "series", `${SERIES}/manifest`, { set: { approach: null } }, 422)).toMatchObject({ error: "bad-manifest" });
  });
});

describe("a series its owner keeps on another disk, through a link", () => {
  it("says how it is made, and is changed there", async () => {
    const s = await studio();
    await s.make(APPROACH);
    const disk = scratch();
    execFileSync("cp", ["-r", s.series, join(disk, "far")]);
    symlinkSync(join(disk, "far"), join(s.root, "harbour", "series", "far"));
    const far = `${CHANNEL}/series/far`;
    expect((await s.ask("PUT", "series", `${far}/manifest`, { set: { approach: { direction: "Far." } } })).approach.direction).toEqual(from("series", "Far."));
    expect((await s.ask("GET", "episode", `${far}/episodes/spring/manifest`)).approach.direction).toEqual(from("series", "Far."));
    expect(JSON.parse(readFileSync(join(disk, "far", "series.json"), "utf-8")).approach.direction).toBe("Far.");
  });
});

describe("a channel's approach", () => {
  it("is refused as a level is asked for what it has not, read or changed; a film and what is not there, 404", async () => {
    const s = await studio();
    await s.make(APPROACH);
    for (const [method, body] of [["GET", undefined], ["PUT", { set: { approach: APPROACH } }]] as const) {
      for (const by of ["person", "agent"] as const) {
        const refused = await s.send(method, `${CHANNEL}/manifest`, body, by);
        expect(refused).toMatchObject({ status: 400, body: { error: "bad-unit", details: { level: "channel", unit: "harbour" } } });
        expect(validateSeriesAnswer("SeriesManifestRefusal", refused.body)).toEqual([]);
      }
      expect((await s.send(method, "/api/channels/fog/manifest", body)).body).toMatchObject({ error: "CHANNEL_NOT_FOUND" });
    }
    expect((await s.send("POST", "/api/films", { slug: "tide", title: "Tide" })).status).toBe(201);
    expect((await s.send("GET", "/api/channels/tide/manifest")).status).toBe(404);
    expect((await s.send("GET", "/api/channels/tide/series/_/manifest")).status).toBe(404);
    expect(readFileSync(join(s.root, "harbour", "channel.json"), "utf-8")).not.toContain("approach");
  });
});

describe("a film with scenes", () => {
  it("answers as it did before a series and an episode said how they are made", async () => {
    const s = await studio();
    const post = async (url: string, body: object) => expect((await s.send("POST", url, body)).status, url).toBe(201);
    await post("/api/films", { slug: "tide", title: "Tide", approach: { picture: { sources: ["footage", "graphics"], mostly: "footage" }, sound: { voice: "recorded", music: "code" }, direction: "The camera waits." } });
    await post("/api/films/tide/scenes", { slug: "010-shore", title: "Shore", approach: { picture: { sources: ["stock"] }, sound: { music: "none", ambience: "own" } } });
    await post("/api/films/tide/scenes", { slug: "020-deck", title: "Deck" });
    await post("/api/films/tide/scenes", { slug: "030-hold", title: "Hold", approach: { direction: "Close, and still." } });
    await post("/api/films/tide/scenes/010-shore/shots", { slug: "010-sky", title: "Sky", source: "generated" });

    // What the engine answered to this very film before the change, taken from it then.
    const film = {
      picture: { value: { sources: ["footage", "graphics"], mostly: "footage" }, from: "film" },
      sound: { voice: { value: "recorded", from: "film" }, music: { value: "code", from: "film" }, effects: null, ambience: null },
      direction: { value: "The camera waits.", from: "film" },
    };
    const shore = {
      picture: { value: { sources: ["stock"] }, from: "scene" },
      sound: { voice: { value: "recorded", from: "film" }, music: { value: "none", from: "scene" }, effects: null, ambience: { value: "own", from: "scene" } },
      direction: { value: "The camera waits.", from: "film" },
    };
    const hold = { ...film, direction: { value: "Close, and still.", from: "scene" } };
    for (const [unit, approach] of [["_/_", film], ["010-shore/_", shore], ["010-shore/010-sky", shore], ["020-deck/_", film], ["030-hold/_", hold]] as const) {
      const { body } = await s.send("GET", `/api/films/tide/units/${unit}/manifest`);
      expect(Object.keys(body), unit).toEqual(["unit", "level", "manifest", "problems", "approach", "hash"]);
      expect(JSON.stringify(body.approach), unit).toBe(JSON.stringify(approach));
      expect(body.problems).toEqual([]);
    }
    const { body: tree } = await s.send("GET", "/api/films/tide/tree");
    expect(Object.keys(tree)).toEqual(["level", "ref", "key", "slug", "title", "path", "manifest", "manifestProblems", "approach", "status", "render", "scenes", "missingScenes", "totals", "url", "renderUrl", "posterUrl", "next", "rendering"]);
    expect(tree.approach).toEqual(film);
    expect(tree.scenes.map((scene: { slug: string; approach: unknown; shots: { approach: unknown }[] }) => [scene.slug, scene.approach, scene.shots.map((shot) => shot.approach)]))
      .toEqual([["010-shore", shore, [shore]], ["020-deck", film, []], ["030-hold", hold, []]]);
    // And a change of a scene's is merged as it was.
    const changed = await s.send("PUT", "/api/films/tide/units/010-shore/_/manifest", { set: { approach: { sound: { music: null }, picture: null, direction: " Wide. " } } });
    expect(changed.body.manifest.approach).toEqual({ sound: { ambience: "own" }, direction: "Wide." });
  });
});
