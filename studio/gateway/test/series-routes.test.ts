// An episode made from the application, its own record read and changed, and
// what a series says of its episodes in one call each (ADR-0098). A whole
// gateway over a scratch library; every answer and every refusal is held to
// series-answers.schema.json.

import { afterEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parse } from "yaml";
import { createFilm, createScene, createShot } from "@studio/film";
import { listStyles } from "@studio/style";
import { JOURNAL_RELATIVE_PATH, appendJournalEvent, parseJournal } from "@studio/contracts/src/journal.mjs";
import { SERIES_REFUSALS, SERIES_ROUTES, SERIES_WAITING_LIMITS, validateSeriesAnswer } from "@studio/contracts/src/series-answers.mjs";
import type {
  EpisodeCreated, EpisodeManifestAnswer, SeriesJournal, SeriesWaiting,
} from "@studio/contracts/bindings/ts/series-answers.ts";
import { createEpisodeWorkspace } from "../../agent/src/workspace-authoring.js";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import type { GatewayEvent } from "../src/events/bus.js";
import { seriesWaiting } from "../src/runtime/series-waiting.js";
import { createGateway } from "../src/server.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
function scratch(): string {
  const dir = mkdtempSync(join(tmpdir(), "gw-series-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const SERIES = "/api/channels/harbour/series/tides";
const EPISODES = `${SERIES}/episodes`;
type Route = keyof typeof SERIES_ROUTES;
const ROUTE = {
  make: "POST /api/channels/:channel/series/:series/episodes",
  read: "GET /api/channels/:channel/series/:series/episodes/:episode/manifest",
  change: "PUT /api/channels/:channel/series/:series/episodes/:episode/manifest",
  waiting: "GET /api/channels/:channel/series/:series/waiting",
  journal: "GET /api/channels/:channel/series/:series/journal",
} as const satisfies Record<string, Route>;

async function studio() {
  const root = scratch();
  const keys = scratch();
  const series = join(root, "harbour", "series", "tides");
  mkdirSync(join(series, "episodes"), { recursive: true });
  writeFileSync(join(series, "series.json"), JSON.stringify({ slug: "tides", title: "Tides" }));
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
  const ask = async (route: keyof typeof ROUTE, url: string, options: { body?: unknown; status?: number; by?: "person" | "agent"; step?: string } = {}) => {
    const { body, status = route === "make" ? 201 : 200, by = "person", step } = options;
    const response = await gateway.app.inject({
      method: ROUTE[route].split(" ")[0] as "GET", url,
      headers: { authorization: `Bearer ${by === "person" ? operator : token}`, ...(step ? { "x-correlation-id": step } : {}) },
      ...(body === undefined ? {} : { payload: body as object }),
    });
    expect(response.statusCode, `${url}: ${response.body}`).toBe(status);
    expect(response.body).not.toContain(root);
    const answer = response.json();
    expect(validateSeriesAnswer(status < 400 ? SERIES_ROUTES[ROUTE[route]]! : SERIES_REFUSALS[ROUTE[route]]!, answer), response.body).toEqual([]);
    return answer;
  };
  const make = (body: unknown, options: { status?: number; by?: "person" | "agent"; step?: string } = {}) => ask("make", EPISODES, { body, ...options });
  const dir = (episode: string) => join(series, "episodes", episode);
  const history = (episode: string) => parseJournal(readFileSync(join(dir(episode), JOURNAL_RELATIVE_PATH), "utf-8"));
  return { root, series, gateway, operator, events, ask, make, dir, history };
}
type Studio = Awaited<ReturnType<typeof studio>>;

const tree = (dir: string, below = ""): string[] =>
  readdirSync(join(dir, below), { withFileTypes: true }).flatMap((entry) => {
    const name = join(below, entry.name);
    return entry.isDirectory() ? [name, ...tree(dir, name)] : [name];
  }).sort();

// ── An episode, made ────────────────────────────────────────────────────────

describe("POST …/series/:series/episodes", () => {
  it("makes an episode with a title alone, and answers it as the listing does", async () => {
    const s = await studio();
    const made: EpisodeCreated = await s.make({ title: "  Tides: the basics " });
    expect(made).toMatchObject({ kind: "episode", channel: "harbour", series: "tides", episode: { slug: "tides-the-basics", title: "Tides: the basics", status: "idle" } });
    const listed = (await s.gateway.app.inject({ method: "GET", url: EPISODES, headers: { authorization: `Bearer ${s.operator}` } })).json() as object[];
    const { updatedAt: _, ...episode } = made.episode;
    expect(listed).toEqual([expect.objectContaining(episode)]);
    for (const file of made.createdFiles) expect(existsSync(join(s.root, file)), file).toBe(true);
    // Its title was written bare: a colon in it made an episode.yaml no reader could parse.
    expect(parse(readFileSync(join(s.dir("tides-the-basics"), "episode.yaml"), "utf-8"))).toMatchObject({ slug: "tides-the-basics", title: "Tides: the basics" });
  });

  it("writes what the agent's tool writes, file for file", async () => {
    const s = await studio();
    const body = { title: "Neap", description: "The quiet ones.", request: "# Request\n\nShort.", pipeline: "pipeline: series-production" };
    await s.make({ ...body, slug: "by-route" });
    await createEpisodeWorkspace({ channel: "harbour", series: "tides", slug: "by-tool", title: body.title, description: body.description, episodeRequest: body.request, pipelineYaml: body.pipeline }, s.root);
    expect(tree(s.dir("by-route"))).toEqual(tree(s.dir("by-tool")));
    const same = (text: string) => text.replaceAll("by-route", "by-tool").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>");
    for (const file of tree(s.dir("by-tool"))) {
      // The route's making is a line of the journal; the tool writes its own (workspace-tools.ts).
      if (file === JOURNAL_RELATIVE_PATH) continue;
      let text: string;
      try { text = readFileSync(join(s.dir("by-tool"), file), "utf-8"); } catch { continue; }
      expect(same(readFileSync(join(s.dir("by-route"), file), "utf-8")), file).toBe(same(text));
    }
  });

  it("is the first line of the episode's journal, whose credential asked, under the request's step; and is said once on the stream", async () => {
    const s = await studio();
    await s.make({ title: "Spring" }, { step: "form_01KCAW2Q0000000000000000G1" });
    await s.make({ title: "Neap" }, { by: "agent" });
    await s.make({ title: "Neap" }, { status: 409 });
    expect(s.history("spring")).toMatchObject([{ type: "unit-created", actor: "human", correlationId: "form_01KCAW2Q0000000000000000G1", data: { kind: "episode", title: "Spring", origin: "human" } }]);
    expect(s.history("neap")).toMatchObject([{ type: "unit-created", actor: "gateway", data: { origin: "agent" } }]);
    expect(s.events.filter((event) => event.type === "unit-created").map((event) => event.data)).toEqual([
      { kind: "episode", channel: "harbour", series: "tides", episode: "spring", unit: "harbour/tides/spring" },
      { kind: "episode", channel: "harbour", series: "tides", episode: "neap", unit: "harbour/tides/neap" },
    ]);
  });

  it("refuses a name taken, by an episode or by anything else, and changes nothing", async () => {
    const s = await studio();
    await s.make({ title: "Spring", description: "The first." });
    writeFileSync(s.dir("loose"), "a file");
    const before = tree(s.series);
    expect(await s.make({ title: "SPRING!" }, { status: 409 })).toMatchObject({ error: "name-taken", details: { takenBy: "episode", unit: "harbour/tides/spring" } });
    expect(await s.make({ title: "Loose" }, { status: 409 })).toMatchObject({ details: { takenBy: "folder" } });
    expect(tree(s.series)).toEqual(before);
    expect(JSON.parse(readFileSync(join(s.dir("spring"), "episode.json"), "utf-8"))).toMatchObject({ title: "Spring", description: "The first." });
  });

  it("gives one of two made at once to one client, whole", async () => {
    const s = await studio();
    const answers = await Promise.all([1, 2, 3, 4].map(() => s.gateway.app.inject({ method: "POST", url: EPISODES, headers: { authorization: `Bearer ${s.operator}` }, payload: { title: "Spring" } })));
    expect(answers.map((a) => a.statusCode).sort()).toEqual([201, 409, 409, 409]);
    expect(s.history("spring")).toHaveLength(1);
    expect(existsSync(join(s.dir("spring"), "output", "current.json"))).toBe(true);
  });

  it("refuses what it does not take, 400, saying which field, and makes nothing", async () => {
    const s = await studio();
    for (const [body, code, field] of [
      [{}, "bad-input", "title"],
      [{ title: "  " }, "bad-input", "title"],
      [{ title: 7 }, "bad-input", "title"],
      [{ title: "x".repeat(121) }, "bad-input", "title"],
      [{ title: "波" }, "bad-slug", "slug"],
      [{ title: "Spring", slug: "../out" }, "bad-slug", "slug"],
      [{ title: "Spring", slug: "" }, "bad-slug", "slug"],
      [{ title: "Spring", description: "x".repeat(4001) }, "bad-input", "description"],
      [{ title: "Spring", request: 3 }, "bad-input", "request"],
      [{ title: "Spring", descripton: "misspelt" }, "bad-input", "descripton"],
      [{ title: "Spring", pipeline: "pipeline: 123" }, "bad-input", "pipeline"],
      // One there is not: every status of the episode would fail on it.
      [{ title: "Spring", pipeline: "pipeline: no-such-pipeline" }, "bad-input", "pipeline"],
      [["Spring"], "bad-input", "title"],
    ] as const) {
      expect(await s.make(body, { status: 400 }), JSON.stringify(body)).toMatchObject({ error: code, details: { field } });
    }
    expect(readdirSync(join(s.series, "episodes"))).toEqual([]);
  });

  it("refuses a channel or a series that is not there, and a film, on every route", async () => {
    const s = await studio();
    createFilm(s.root, { slug: "tide", title: "Tide" });
    createScene(s.root, { film: "tide", slug: "010-shore", title: "Shore" });
    const before = tree(s.root);
    for (const [channel, series, error] of [
      ["nowhere", "tides", "CHANNEL_NOT_FOUND"], ["harbour", "fog", "SERIES_NOT_FOUND"], ["tide", "010-shore", "CHANNEL_NOT_FOUND"],
    ]) {
      const at = `/api/channels/${channel}/series/${series}`;
      expect(await s.ask("make", `${at}/episodes`, { body: { title: "Spring" }, status: 404 }), at).toMatchObject({ error });
      expect(await s.ask("waiting", `${at}/waiting`, { status: 404 }), at).toMatchObject({ error });
      expect(await s.ask("journal", `${at}/journal`, { status: 404 }), at).toMatchObject({ error });
      expect(await s.ask("read", `${at}/episodes/x/manifest`, { status: 404 }), at).toMatchObject({ error });
    }
    expect(tree(s.root)).toEqual(before);
  });

  it("refuses a series that a link takes out of the library", async () => {
    const s = await studio();
    const outside = scratch();
    rmSync(join(s.series, "episodes"), { recursive: true });
    symlinkSync(outside, join(s.series, "episodes"));
    expect(await s.make({ title: "Spring" }, { status: 403 })).toMatchObject({ error: "outside-library" });
    expect(readdirSync(outside)).toEqual([]);
  });

  it("reads its series' style from the start, and is taken back when the style cannot be pinned", async () => {
    const s = await studio();
    const { applyStyle } = await import("@studio/style");
    const style = listStyles(s.root, {}).find((each) => each.levels.includes("series"))!;
    await applyStyle(s.root, { project: "harbour", series: "tides" }, { style: style.id });
    await s.make({ title: "Spring" });
    expect(readdirSync(join(s.dir("spring"), "source", "pins"))).toHaveLength(1);
    // The style's brief is a link to itself: its files cannot be read, so none can be pinned.
    rmSync(join(s.series, "style", "STYLE.md"));
    symlinkSync("STYLE.md", join(s.series, "style", "STYLE.md"));
    expect(await s.make({ title: "Neap" }, { status: 500 })).toMatchObject({ error: "write-failed", details: { unit: "harbour/tides/neap" } });
    expect(existsSync(s.dir("neap"))).toBe(false);
  });

  it("makes the series' episodes folder when it has none", async () => {
    const s = await studio();
    rmSync(join(s.series, "episodes"), { recursive: true });
    await s.make({ title: "Spring" });
    expect(s.history("spring")).toHaveLength(1);
  });
});

// ── An episode's own record ─────────────────────────────────────────────────

describe("…/episodes/:episode/manifest", () => {
  const at = (episode: string) => `${EPISODES}/${episode}/manifest`;

  it("is read whole, and changed part by part in every file that says it", async () => {
    const s = await studio();
    await s.make({ title: "Spring", description: "High water." });
    writeFileSync(join(s.dir("spring"), "episode.yaml"), `${readFileSync(join(s.dir("spring"), "episode.yaml"), "utf-8")}# kept\nseason: 2\n`);
    const read: EpisodeManifestAnswer = await s.ask("read", at("spring"));
    expect(read).toMatchObject({ title: "Spring", description: "High water.", manifest: { version: 1, slug: "spring" }, identity: { season: 2 }, problems: [] });
    const changed: EpisodeManifestAnswer = await s.ask("change", at("spring"), { body: { set: { title: " Spring: high water " }, expectedHash: read.hash }, step: "edit_01KCAW2Q0000000000000000G2" });
    expect(changed).toMatchObject({ title: "Spring: high water", description: "High water.", identity: { title: "Spring: high water", season: 2 }, problems: [] });
    expect(changed.hash).not.toBe(read.hash);
    expect(await s.ask("read", at("spring"))).toEqual(changed);
    expect(readFileSync(join(s.dir("spring"), "episode.yaml"), "utf-8")).toContain("# kept");
    // What a style's brief calls the episode by.
    expect(JSON.parse(readFileSync(join(s.dir("spring"), ".workspace", "metadata.json"), "utf-8"))).toMatchObject({ title: "Spring: high water", description: "High water." });
    expect(s.history("spring").slice(1)).toMatchObject([{ type: "manifest-changed", actor: "human", correlationId: "edit_01KCAW2Q0000000000000000G2", data: { document: "manifest", keys: ["title"], origin: "human" } }]);
    expect(s.events.filter((event) => event.type === "unit.manifest-changed")).toMatchObject([{ channel: "pipeline", data: { unit: "harbour/tides/spring" }, episodeSlug: "harbour/tides/spring" }]);
    expect(tree(s.dir("spring")).filter((name) => name.includes("sergio-"))).toEqual([]);
  });

  it("is changed only on the state it was read in: of two at once, one", async () => {
    const s = await studio();
    await s.make({ title: "Spring" });
    const { hash } = await s.ask("read", at("spring")) as EpisodeManifestAnswer;
    const put = (title: string) => s.gateway.app.inject({ method: "PUT", url: at("spring"), headers: { authorization: `Bearer ${s.operator}` }, payload: { set: { title }, expectedHash: hash } });
    const both = await Promise.all([put("One"), put("Two")]);
    expect(both.map((a) => a.statusCode).sort()).toEqual([200, 409]);
    const refused = await s.ask("change", at("spring"), { body: { set: { title: "Three" }, expectedHash: hash }, status: 409 });
    const now: EpisodeManifestAnswer = await s.ask("read", at("spring"));
    expect(refused).toMatchObject({ error: "revision-conflict", details: { expectedHash: hash, hash: now.hash } });
    expect(["One", "Two"]).toContain(now.title);
    // A hand edit of any of its files moves the state.
    appendFileSync(join(s.dir("spring"), "episode.yaml"), "# by hand\n");
    await s.ask("change", at("spring"), { body: { set: { title: "Four" }, expectedHash: now.hash }, status: 409 });
    expect(s.history("spring").filter((event) => event.type === "manifest-changed")).toHaveLength(1);
  });

  it("writes and says nothing for a change that changes nothing", async () => {
    const s = await studio();
    await s.make({ title: "Spring" });
    const { hash } = await s.ask("read", at("spring")) as EpisodeManifestAnswer;
    for (const body of [{ set: { title: "Spring" } }, { set: {} }, {}, { expectedHash: hash }]) expect(await s.ask("change", at("spring"), { body })).toMatchObject({ hash });
    expect(s.history("spring")).toHaveLength(1);
    expect(s.events.filter((event) => event.type === "unit.manifest-changed")).toEqual([]);
  });

  it("says the record moved, and journals nothing, when a change only brings a file in step", async () => {
    const s = await studio();
    await s.make({ title: "Spring" });
    writeFileSync(join(s.dir("spring"), "episode.yaml"), "title: Neap\n");
    const { problems, hash } = await s.ask("read", at("spring")) as EpisodeManifestAnswer;
    expect(problems).toMatchObject([{ file: "episode.yaml", code: "differs" }]);
    expect(await s.ask("change", at("spring"), { body: { set: { title: "Spring" }, expectedHash: hash } })).toMatchObject({ problems: [] });
    expect(s.events.filter((event) => event.type === "unit.manifest-changed")).toHaveLength(1);
    expect(s.history("spring")).toHaveLength(1);
  });

  it("tolerates a file that is missing, says it, and makes it at the next change", async () => {
    const s = await studio();
    mkdirSync(s.dir("bare"));
    const read: EpisodeManifestAnswer = await s.ask("read", at("bare"));
    expect(read).toMatchObject({ title: null, description: null, manifest: null, identity: null, hash: null });
    expect(read.problems.map(({ file, code }) => [file, code])).toEqual([["episode.json", "missing"], ["episode.yaml", "missing"], [".workspace/metadata.json", "missing"]]);
    const changed = await s.ask("change", at("bare"), { body: { set: { title: "Bare" }, expectedHash: null } });
    expect(changed).toMatchObject({ title: "Bare", manifest: { slug: "bare", series: "tides" }, identity: { slug: "bare" }, problems: [] });
    rmSync(join(s.dir("bare"), "episode.yaml"));
    expect(await s.ask("read", at("bare"))).toMatchObject({ title: "Bare", identity: null, problems: [{ file: "episode.yaml", code: "missing" }] });
  });

  it("mends the title an earlier version wrote bare, and leaves another file that does not parse as it is", async () => {
    const s = await studio();
    await s.make({ title: "Spring" });
    const yaml = join(s.dir("spring"), "episode.yaml");
    writeFileSync(yaml, "slug: spring\ntitle: Spring: the basics\n");
    expect((await s.ask("read", at("spring"))).problems).toMatchObject([{ file: "episode.yaml", code: "unreadable" }]);
    expect(await s.ask("change", at("spring"), { body: { set: { title: "Spring: again" } } })).toMatchObject({ identity: { slug: "spring", title: "Spring: again" }, problems: [] });

    writeFileSync(yaml, "slug: [spring\n");
    expect(await s.ask("change", at("spring"), { body: { set: { title: "Neap" } } })).toMatchObject({ title: "Neap", identity: null, problems: [{ file: "episode.yaml", code: "unreadable" }] });
    expect(readFileSync(yaml, "utf-8")).toBe("slug: [spring\n");

    writeFileSync(join(s.dir("spring"), "episode.json"), "{ not json");
    expect(await s.ask("read", at("spring"))).toMatchObject({ title: null, manifest: null });
    expect(await s.ask("change", at("spring"), { body: { set: { title: "Ebb" } }, status: 422 })).toMatchObject({ error: "bad-manifest" });
    expect(readFileSync(join(s.dir("spring"), "episode.json"), "utf-8")).toBe("{ not json");
  });

  it("mends any title an earlier version wrote bare, and never answers INTERNAL", async () => {
    const s = await studio();
    await s.make({ title: "Spring" });
    const yaml = join(s.dir("spring"), "episode.yaml");
    const heavy = `a: &a [x, x, x, x, x, x, x, x, x, x]\n${Array.from({ length: 6 }, (_, i) => `${"bcdefg"[i]}: &${"bcdefg"[i]} [${Array(10).fill(`*${"abcdef"[i]}`).join(", ")}]`).join("\n")}\n`;
    for (const [bare, rest] of [["*all of it", ""], ["*", ""], ["&", ""], ["a: b", ""], ["@home", ""], ["`x`", ""], ["%", ""], ["[", ""], ["Spring", heavy], ["&t Spring", "again: *t\n"]] as const) {
      writeFileSync(yaml, `slug: spring\ntitle: ${bare}\n${rest}`);
      const read: EpisodeManifestAnswer = await s.ask("read", at("spring"));
      const answer: EpisodeManifestAnswer = await s.ask("change", at("spring"), { body: { set: { title: `Neap: ${bare}` }, expectedHash: read.hash } });
      expect(answer.title, bare).toBe(`Neap: ${bare}`);
      if (rest === "") expect(answer, bare).toMatchObject({ identity: { slug: "spring", title: `Neap: ${bare}` }, problems: [] });
      if (rest === heavy) expect(readFileSync(yaml, "utf-8")).toMatch(/^title: ["']Neap: Spring["']$/m);
    }
  });

  it("is read without waiting on a file that is not a regular file, and another request is answered meanwhile", async () => {
    const s = await studio();
    await s.make({ title: "Spring" });
    await s.make({ title: "Neap" });
    const files = ["episode.json", "episode.yaml", join(".workspace", "metadata.json")];
    for (const file of files) {
      rmSync(join(s.dir("spring"), file));
      execFileSync("mkfifo", [join(s.dir("spring"), file)]);
    }
    const [read, other] = await Promise.all([s.ask("read", at("spring")), s.ask("read", at("neap"))]);
    expect(read).toMatchObject({ title: null, manifest: null, identity: null, problems: files.map((file) => ({ file, code: "unreadable", message: expect.stringContaining("not a regular file") })) });
    expect(other).toMatchObject({ title: "Neap", problems: [] });
    expect(await s.ask("change", at("spring"), { body: { set: { title: "Ebb" } }, status: 422 })).toMatchObject({ error: "bad-manifest" });
  });

  it("writes what was asked and no more: a title nobody gave stays missing", async () => {
    const s = await studio();
    mkdirSync(s.dir("bare"));
    const changed: EpisodeManifestAnswer = await s.ask("change", at("bare"), { body: { set: { description: "Low water." }, expectedHash: null } });
    expect(changed).toMatchObject({ title: null, description: "Low water." });
    expect(changed.manifest).not.toHaveProperty("title");
    expect(JSON.parse(readFileSync(join(s.dir("bare"), ".workspace", "metadata.json"), "utf-8"))).not.toHaveProperty("title");
    expect(s.history("bare")).toMatchObject([{ type: "manifest-changed", data: { keys: ["description"] } }]);
    mkdirSync(s.dir("other"));
    await s.ask("change", at("other"), { body: { set: { title: "Other" } } });
    expect(s.history("other")).toMatchObject([{ data: { keys: ["title"] } }]);
  });

  it("refuses a body it does not take, an episode that is not there, a film's shot, and a file a link takes out of the library", async () => {
    const s = await studio();
    await s.make({ title: "Spring" });
    for (const body of [{ set: { title: " " } }, { set: { slug: "neap" } }, { expectedRevision: 1 }, { set: { title: null } }, []]) {
      expect(await s.ask("change", at("spring"), { body, status: 400 }), JSON.stringify(body)).toMatchObject({ error: "bad-input" });
    }
    expect(await s.ask("read", at("fog"), { status: 404 })).toMatchObject({ error: "EPISODE_NOT_FOUND" });
    createFilm(s.root, { slug: "tide", title: "Tide" });
    createScene(s.root, { film: "tide", slug: "010-shore", title: "Shore" });
    createShot(s.root, { film: "tide", scene: "010-shore", slug: "020-close", title: "Close", source: "generated" });
    const shot = "/api/channels/tide/series/010-shore/episodes/020-close/manifest";
    expect(await s.ask("change", shot, { body: { set: { title: "Wide" } }, status: 404 })).toMatchObject({ error: "CHANNEL_NOT_FOUND" });

    const secret = join(scratch(), "secret.json");
    writeFileSync(secret, '{"title":"secret"}');
    rmSync(join(s.dir("spring"), "episode.json"));
    symlinkSync(secret, join(s.dir("spring"), "episode.json"));
    expect(JSON.stringify(await s.ask("read", at("spring"), { status: 422 }))).not.toContain("secret");
  });
});

// ── The names that address them (ADR-0097) ──────────────────────────────────

describe("a name that is no unit's", () => {
  it("is refused 400 UNIT_NAME on every route, to a person and to the agent, and by the agent's tool; nothing is made", { timeout: 60_000 }, async () => {
    const s = await studio();
    await s.make({ title: "Spring" });
    const { createToolHost, runHostedTool } = await import("../../agent/mcp/host.js");
    vi.stubEnv("AVG_LIBRARY_ROOT", s.root);
    cleanups.push(() => vi.unstubAllEnvs());
    const host = createToolHost({ mode: "mcp", cwd: s.root, modelRegistry: { getApiKeyForProvider: async () => undefined }, notify() {}, setStatus() {}, message() {} } as never);
    const { default: extension } = await import("../../agent/extensions/index.js");
    await (extension as unknown as (api: unknown) => void)(host.api);
    const before = tree(s.root);
    for (const bad of ["..", "a/b", ".x", "_x", ""]) {
      for (const word of ["channel", "series", "episode"] as const) {
        const names = { channel: "harbour", series: "tides", episode: "spring", [word]: bad };
        // A lone `..`, even encoded, is taken away by `inject` before the gateway sees it: unit-address.test.ts sends it to
        // every route over a socket. Here it is two, in one encoded name.
        const [channel, series, episode] = [names.channel, names.series, names.episode].map((name) => (name === ".." ? "%2e%2e%2f%2e%2e" : encodeURIComponent(name)));
        const at = `/api/channels/${channel}/series/${series}`;
        for (const by of ["person", "agent"] as const) {
          const asked = [
            ["read", `${at}/episodes/${episode}/manifest`, undefined], ["change", `${at}/episodes/${episode}/manifest`, { set: { title: "Out" } }],
            ...(word === "episode" ? [] : [["make", `${at}/episodes`, { title: "Out" }], ["waiting", `${at}/waiting`, undefined], ["journal", `${at}/journal`, undefined]]),
          ] as [keyof typeof ROUTE, string, object | undefined][];
          for (const [route, url, body] of asked) {
            expect(await s.ask(route, url, { by, status: 400, ...(body ? { body } : {}) }), `${route} ${url}`).toMatchObject({ error: "BAD_REQUEST", details: { reason: "UNIT_NAME" } });
          }
        }
        if (word === "episode") continue;
        const call = { channel: names.channel, series: names.series, slug: "out", title: "Out", description: "Out." };
        expect((await runHostedTool(host, "pva_create_episode", call)).thrown, `${word} ${JSON.stringify(bad)}`).toMatchObject({ code: "UNIT_NAME" });
      }
    }
    expect(tree(s.root)).toEqual(before);
  });

  it("is not a link its owner made: a series and an episode kept on another disk are read, changed and asked", async () => {
    const s = await studio();
    await s.make({ title: "Spring" });
    const disk = scratch();
    cpSync(s.series, join(disk, "far"), { recursive: true });
    symlinkSync(join(disk, "far"), join(s.root, "harbour", "series", "far"));
    symlinkSync(join(disk, "far", "episodes", "spring"), s.dir("linked"));
    const far = "/api/channels/harbour/series/far";
    expect(await s.ask("journal", `${far}/journal`)).toMatchObject({ entries: [{ unit: "harbour/far/spring" }] });
    expect(await s.ask("waiting", `${far}/waiting`)).toMatchObject({ episodesRead: 1 });
    expect(await s.ask("read", `${far}/episodes/spring/manifest`)).toMatchObject({ title: "Spring" });
    expect(await s.ask("change", `${EPISODES}/linked/manifest`, { body: { set: { title: "Far" } } })).toMatchObject({ title: "Far", problems: [] });
    expect(JSON.parse(readFileSync(join(disk, "far", "episodes", "spring", "episode.json"), "utf-8"))).toMatchObject({ title: "Far" });
  });
});

// ── Beside research (ADR-0095) ──────────────────────────────────────────────

it("a level's research changes nothing of an episode's making, of its record, nor of what waits", async () => {
  const s = await studio();
  await s.make({ title: "Spring" });
  const [{ createdFiles }, record, waits] = [await s.make({ title: "Neap" }) as EpisodeCreated, await s.ask("read", `${EPISODES}/spring/manifest`), await s.ask("waiting", `${SERIES}/waiting`)];
  for (const level of [s.series, s.dir("spring")]) {
    for (const [folder, name] of [["research/sources", "a-book.json"], ["references", "a-still.reference.json"]] as const) {
      mkdirSync(join(level, folder), { recursive: true });
      writeFileSync(join(level, folder, name), "{}\n");
    }
  }
  expect(await s.ask("read", `${EPISODES}/spring/manifest`)).toEqual(record);
  expect(await s.ask("waiting", `${SERIES}/waiting`)).toEqual(waits);
  const again = await s.make({ title: "Ebb" }) as EpisodeCreated;
  expect(again.createdFiles.map((file) => file.replace("/ebb/", "/neap/"))).toEqual(createdFiles);
});

// ── Beside the space a unit takes (ADR-0094) ────────────────────────────────

it("an episode made here has its space measured and freed, what a killed making left is in none, and the series' journal says what went", async () => {
  const s = await studio();
  const person = { authorization: `Bearer ${s.operator}` };
  const ask = async (method: "GET" | "PUT" | "POST", url: string, payload?: object) => {
    const response = await s.gateway.app.inject({ method, url, headers: person, ...(payload ? { payload } : {}) });
    expect(response.statusCode, `${url}: ${response.body}`).toBeLessThan(300);
    return response.json();
  };
  await s.make({ title: "Spring" });
  const fresh = await ask("GET", `${EPISODES}/spring/space`);
  // Beside the episode, where a making is hidden: in no unit's space.
  mkdirSync(s.dir(".neap.77.1.sergio-write"));
  writeFileSync(join(s.dir(".neap.77.1.sergio-write"), "episode.json"), "x".repeat(10_000));
  expect(await ask("GET", `${EPISODES}/spring/space`)).toEqual(fresh);

  for (const content of ["one", "two", "three"]) await ask("PUT", `${EPISODES}/spring/file/notes.md`, { content });
  const kept: SeriesJournal = await s.ask("journal", `${SERIES}/journal`);
  // The second writing replaced "one": of the versions kept, the oldest.
  const second = kept.entries.filter(({ event }) => event.type === "file-changed")[1]!;
  expect(second).toMatchObject({ undo: { kind: "restore" }, noLongerKept: null });
  expect(await ask("GET", `${EPISODES}/spring/space`)).not.toEqual(fresh);
  // The space route on a clock forty days ahead, so that what is kept is old.
  const { default: Fastify } = await import("fastify");
  const { registerSpaceRoutes } = await import("../src/routes/space.js");
  const ahead = Fastify();
  cleanups.push(() => ahead.close());
  ahead.decorateRequest("principal", "operator");
  registerSpaceRoutes(ahead, { root: s.root, now: () => Date.now() + 40 * 24 * 60 * 60_000 });
  const dropped = await ahead.inject({ method: "POST", url: `${EPISODES}/spring/space/free`, payload: { dryRun: false, keepLast: 1 } });
  expect(dropped.statusCode, dropped.body).toBe(200);
  const freed: SeriesJournal = await s.ask("journal", `${SERIES}/journal`);
  expect(freed.entries[0]!.event.type).toBe("space-freed");
  const { undo, noLongerKept } = freed.entries.find(({ event }) => event.id === second.event.id)!;
  expect([undo, noLongerKept]).toEqual([null, { id: (second.undo as { body: { id: string } }).body.id, droppedAt: expect.any(String) }]);
});

// ── The models an episode asks for (ADR-0096) ───────────────────────────────

it("an episode made here has its models chosen by its own pipeline.yaml, else its series', and one that cannot be used is refused before it is made", async () => {
  const s = await studio();
  const ROLE = "still-from-prompt";
  const choiceOf = async (episode: string) => {
    const response = await s.gateway.app.inject({ method: "GET", url: `/api/models?channel=harbour&series=tides&episode=${episode}&role=${ROLE}`, headers: { authorization: `Bearer ${s.operator}` } });
    expect(response.statusCode, response.body).toBe(200);
    return (response.json() as { choice: { binding: object | null; refused: object | null } }).choice;
  };
  const said = (model: string) => `models:\n  ${ROLE}: ${model}\n`;
  await s.make({ title: "Plain" });
  // None says a model: the rule below answers, and nothing the making wrote is refused.
  expect((await choiceOf("plain")).binding).not.toHaveProperty("from");
  writeFileSync(join(s.series, "pipeline.yaml"), said("comfyui:z-image-turbo"));
  await s.make({ title: "Under" });
  for (const episode of ["plain", "under"]) {
    expect(await choiceOf(episode), episode).toMatchObject({ refused: null, binding: { rule: "unit", from: "harbour/series/tides/pipeline.yaml", model: "comfyui:z-image-turbo" } });
  }
  const { model } = (await choiceOf("under")).binding as { model: string };
  const other = ((await choiceOf("under")) as unknown as { wouldDo: { model: string }[] }).wouldDo.map((each) => each.model).find((id) => id !== model)!;
  await s.make({ title: "Own", pipeline: said(other) });
  expect(await choiceOf("own")).toMatchObject({ refused: null, binding: { rule: "unit", from: "harbour/series/tides/episodes/own/pipeline.yaml", model: other } });
  expect(await s.make({ title: "Out", pipeline: said("fal:someone/gone@v1") }, { status: 400 })).toMatchObject({ error: "bad-input", details: { field: "pipeline" } });
  expect(existsSync(s.dir("out"))).toBe(false);
}, 60_000);

// ── What waits for a person ─────────────────────────────────────────────────

const PIPELINE = `pipeline:
  id: by-hand
  version: "1.0.0"
  description: "A test's own."
  stages:
    - { id: brief, name: "Brief", type: editorial, description: "b", inputs: [], outputs: [{ contract: brief.md, version: "1.0.0" }], gates: { autopilot: false, review: human }, depends_on: [] }
    - { id: draft, name: "Draft", type: editorial, description: "d", inputs: [], outputs: [{ contract: draft.md, version: "1.0.0" }], gates: { autopilot: true, review: none }, depends_on: [brief] }
    - { id: final, name: "Final", type: editorial, description: "f", inputs: [], outputs: [{ contract: final.md, version: "1.0.0" }], gates: { autopilot: true, review: human }, depends_on: [] }
`;

async function byHand(s: Studio, names: string[]) {
  mkdirSync(join(s.series, "pipelines"), { recursive: true });
  writeFileSync(join(s.series, "pipelines", "by-hand.yaml"), PIPELINE);
  writeFileSync(join(s.series, "pipeline.yaml"), "pipeline: by-hand\n");
  for (const name of names) await s.make({ title: name });
}
/** A stage's operation through the real route, as a person or as the agent. */
const stage = async (s: Studio, episode: string, id: string, what: string, body: object, by: "person" | "agent" = "person") => {
  const token = by === "person" ? s.operator : s.gateway.token;
  const headers = { authorization: `Bearer ${token}` };
  // A person's decision says what they were shown (ADR-0099).
  const shown = what === "approve" || what === "reject"
    ? { reviewOf: (await s.gateway.app.inject({ url: `${EPISODES}/${episode}/takes`, headers })).json().stages.find((each: { stageId: string }) => each.stageId === id).reviewOf as string }
    : {};
  const response = await s.gateway.app.inject({ method: "POST", url: `${EPISODES}/${episode}/stages/${id}/${what}`, headers, payload: { ...shown, ...body } });
  expect(response.statusCode, response.body).toBe(200);
  return response.json() as { ok: boolean; outcome: { status: string; leaseId: string } };
};
async function finished(s: Studio, episode: string, id: string) {
  const { outcome } = await stage(s, episode, id, "claim", {});
  writeFileSync(join(s.dir(episode), "artifacts", `${id}.md`), `# ${id} of ${episode}\n`);
  return stage(s, episode, id, "complete", { outputs: [`artifacts/${id}.md`], leaseId: outcome.leaseId });
}
const kinds = (answer: SeriesWaiting) => answer.waiting.map(({ ref, stage: { stageId }, kind }) => `${ref.episode} ${stageId} ${kind}`);

describe("GET …/series/:series/waiting", () => {
  it("lists each stage of each episode that waits for a person, why, and since when", async () => {
    const s = await studio();
    await byHand(s, ["one", "two", "three", "four"]);
    await finished(s, "one", "final");
    await stage(s, "one", "final", "reject", { note: "again" });
    await stage(s, "two", "brief", "claim", {});
    await stage(s, "three", "brief", "claim", { forAgent: true });
    for (let i = 0; i < 6; i += 1) {
      const { outcome } = await stage(s, "four", "final", "claim", {}, "agent");
      if (outcome.status !== "claimed") break;
      await stage(s, "four", "final", "complete", { failed: true, error: "no", leaseId: outcome.leaseId }, "agent");
    }
    for (const by of ["person", "agent"] as const) {
      const answer: SeriesWaiting = await s.ask("waiting", `${SERIES}/waiting`, { by });
      // Whoever asks: a stage only a person may take waits for one, though the agent is told it is blocked.
      expect(kinds(answer), by).toEqual(["four brief attendance", "four final retry-limit", "one brief attendance", "one final review", "two brief holder"]);
      expect(answer).toMatchObject({ next: null, episodesRead: 4, unread: [] });
    }
    const { waiting }: SeriesWaiting = await s.ask("waiting", `${SERIES}/waiting`);
    const of = (episode: string, id: string) => waiting.find((each) => each.ref.episode === episode && each.stage.stageId === id)!;
    const line = (episode: string, type: string) => s.history(episode).filter((event) => event.type === type).at(-1)!.at;
    expect(of("one", "final")).toMatchObject({ since: line("one", "stage-completed"), source: "journal", request: { origin: "policy" }, rejection: { origin: "human", note: "again" }, stage: { outputArtifacts: ["artifacts/final.md"] } });
    expect(of("one", "final").stage.reviewOf).toMatch(/^1:/);
    expect(of("two", "brief")).toMatchObject({ since: line("two", "stage-leased"), stage: { state: "running", lease: { state: "live" } } });
    expect(of("four", "final").since).toBe(line("four", "stage-failed"));
    // A first stage waits since the episode was made.
    expect(of("one", "brief").since).toBe(line("one", "unit-created"));

    // Each stage is the one the status route gives the same caller.
    const status = (await s.gateway.app.inject({ method: "GET", url: `${EPISODES}/one/status`, headers: { authorization: `Bearer ${s.operator}` } })).json() as { data: { stages: { stageId: string }[] } };
    expect(of("one", "final").stage).toEqual(status.data.stages.find((each) => each.stageId === "final"));

    // Once answered it waits no more, and what it let begin is the agent's.
    await finished(s, "one", "brief");
    await stage(s, "one", "brief", "approve", {});
    await stage(s, "one", "final", "approve", {});
    expect(kinds(await s.ask("waiting", `${SERIES}/waiting`)).filter((each) => each.startsWith("one "))).toEqual([]);
  });

  it("is paged by names, so that what is made or answered meanwhile moves nothing", async () => {
    const s = await studio();
    await byHand(s, ["a", "c", "e"]);
    for (const name of ["a", "c", "e"]) await finished(s, name, "final");
    const all = ["a brief attendance", "a final review", "c brief attendance", "c final review", "e brief attendance", "e final review"];
    const seen: string[] = [];
    let after = "";
    for (let pages = 0; pages < 9; pages += 1) {
      const page: SeriesWaiting = await s.ask("waiting", `${SERIES}/waiting?limit=1${after}`);
      expect(page.waiting).toHaveLength(1);
      seen.push(...kinds(page));
      if (page.next === null) break;
      after = `&after=${encodeURIComponent(page.next)}`;
    }
    expect(seen).toEqual(all);
    const first: SeriesWaiting = await s.ask("waiting", `${SERIES}/waiting?limit=3`);
    expect(first.next).toBe("c#brief");
    await s.make({ title: "b" });
    await stage(s, "a", "final", "approve", {});
    const rest: SeriesWaiting = await s.ask("waiting", `${SERIES}/waiting?limit=3&after=${encodeURIComponent(first.next!)}`);
    expect(kinds(rest)).toEqual(all.slice(3));
    expect(rest.next).toBeNull();
  });

  it("has a layout sheet to sign as a review of an episode whose stages follow its files, since the sheet was made", async () => {
    const root = scratch();
    const dir = join(root, "harbour", "series", "tides", "episodes", "one");
    mkdirSync(join(dir, "artifacts", "layout-sheet"), { recursive: true });
    writeFileSync(join(dir, "artifacts", "layout-sheet", "sheet.json"), JSON.stringify({ createdAt: "2026-10-08T18:24:18.796Z" }));
    const sheet = { stageId: "sheet", name: "Sheet", status: "completed", attempts: 0, outputArtifacts: [], lease: { state: "none" }, dependenciesMet: true, acceptance: { by: "person" as const }, state: "awaiting_review", stateReason: "nobody has reviewed this sheet", dependsOn: ["check"], produces: [] };
    const service = { status: async (ref: object, pipeline: string) => ({ ok: true as const, value: { ref, pipeline, stages: [sheet], source: "files" } }) } as never;
    const answer = await seriesWaiting({ root, channel: "harbour", series: "tides", service, principal: "operator" });
    expect(validateSeriesAnswer("SeriesWaiting", answer)).toEqual([]);
    expect(answer.waiting).toMatchObject([{ kind: "review", source: "files", since: "2026-10-08T18:24:18.796Z", stage: { stageId: "sheet" }, request: null, rejection: null }]);
  });

  it("names an episode it cannot read, and goes on", async () => {
    const s = await studio();
    await byHand(s, ["one", "two"]);
    appendFileSync(join(s.dir("one"), JOURNAL_RELATIVE_PATH), "{ not json\n");
    const answer: SeriesWaiting = await s.ask("waiting", `${SERIES}/waiting`);
    expect(answer.unread).toMatchObject([{ unit: "harbour/tides/one" }]);
    expect(kinds(answer)).toEqual(["two brief attendance"]);
  });

  it("refuses a query it does not take", async () => {
    const s = await studio();
    for (const query of ["limit=0", "limit=201", "limit=x", "after=..%2Fx", "before=x"]) {
      expect(await s.ask("waiting", `${SERIES}/waiting?${query}`, { status: 400 }), query).toMatchObject({ error: "BAD_REQUEST" });
    }
  });

  it("reads a bounded number of episodes a call, says where to go on, and gives the loop back between two", async () => {
    const root = scratch();
    const count = SERIES_WAITING_LIMITS.episodes + 5;
    for (let i = 0; i < count; i += 1) mkdirSync(join(root, "harbour", "series", "tides", "episodes", `e${String(i).padStart(4, "0")}`), { recursive: true });
    let asked = 0;
    let others = 0;
    // Another client's work, each turn of the loop.
    const other = setInterval(() => { others += 1; }, 0);
    const service = { status: async (ref: object, pipeline: string) => { asked += 1; const until = performance.now() + 2; while (performance.now() < until) { /* a status holds the loop a little */ } return { ok: true as const, value: { ref, pipeline, stages: [] } }; } } as never;
    const first = await seriesWaiting({ root, channel: "harbour", series: "tides", service, principal: "operator" });
    clearInterval(other);
    expect(first).toMatchObject({ waiting: [], next: "e0199#", episodesRead: SERIES_WAITING_LIMITS.episodes });
    expect(asked).toBe(SERIES_WAITING_LIMITS.episodes);
    // Held once for all of them, it would have run once or not at all.
    expect(others).toBeGreaterThan(SERIES_WAITING_LIMITS.episodes / 4);
    const second = await seriesWaiting({ root, channel: "harbour", series: "tides", service, principal: "operator", after: first.next! });
    expect(second).toMatchObject({ next: null, episodesRead: 5 });
  });
});

// ── What happened ───────────────────────────────────────────────────────────

describe("GET …/series/:series/journal", () => {
  const said = (answer: SeriesJournal) => answer.entries.map(({ unit, event }) => `${unit.split("/")[2]} ${event.type}`);
  const line = (s: Studio, episode: string, type: "tool-run" | "artifact-written", correlationId?: string) =>
    appendJournalEvent(s.dir(episode), {
      type, actor: "pi", episode: { channel: "harbour", series: "tides", episode }, ...(correlationId ? { correlationId } : {}),
      data: type === "tool-run" ? { tool: "x", origin: "agent", outcome: "completed", correlationId: correlationId ?? "s", params: {} } : { path: "a.md" },
    });

  it("merges the episodes' journals newest first, each line with its episode and its undo", async () => {
    const s = await studio();
    await s.make({ title: "one" });
    await s.make({ title: "two" });
    await line(s, "one", "artifact-written");
    await line(s, "two", "artifact-written");
    const written = await s.gateway.app.inject({ method: "PUT", url: `${EPISODES}/one/file/notes.md`, headers: { authorization: `Bearer ${s.operator}` }, payload: { content: "one" } });
    expect(written.statusCode, written.body).toBeLessThan(300);
    const answer: SeriesJournal = await s.ask("journal", `${SERIES}/journal`);
    expect(said(answer)).toEqual(["one file-changed", "two artifact-written", "one artifact-written", "two unit-created", "one unit-created"]);
    expect(answer).toMatchObject({ earlier: null, unread: [], malformed: [] });
    expect(answer.entries[0]!.undo).toMatchObject({ kind: "delete" });
    expect(answer.entries[1]!.undo).toBeNull();
  });

  it("is paged by a cursor that stays right while lines are added", async () => {
    const s = await studio();
    for (const title of ["one", "two", "three"]) await s.make({ title });
    for (let i = 0; i < 12; i += 1) await line(s, ["one", "two", "three"][i % 3]!, "artifact-written");
    const whole: SeriesJournal = await s.ask("journal", `${SERIES}/journal`);
    expect(whole.entries).toHaveLength(15);
    const ids: string[] = [];
    let before = "";
    for (let pages = 0; pages < 9; pages += 1) {
      const page: SeriesJournal = await s.ask("journal", `${SERIES}/journal?limit=4${before}`);
      ids.push(...page.entries.map(({ event }) => event.id));
      if (page.earlier === null) break;
      before = `&before=${encodeURIComponent(page.earlier)}`;
      await line(s, "two", "artifact-written");
      await s.make({ title: `new ${pages}` });
    }
    expect(ids).toEqual(whole.entries.map(({ event }) => event.id));
  });

  for (const [how, reader] of [["from its tables", undefined], ["from the files, over the reader's bound", { maxBytes: 0 }]] as const) {
    it(`takes the filters an episode's journal takes, ${how}`, async () => {
      const s = await studio();
      const { default: Fastify } = await import("fastify");
      const { registerSeriesRoutes } = await import("../src/routes/series.js");
      const { JournalReader } = await import("../src/journal/reader.js");
      const app = Fastify();
      registerSeriesRoutes(app, { root: s.root, operatorKey: null, reader: new JournalReader(reader) });
      cleanups.push(() => app.close());
      for (const title of ["one", "two"]) await s.make({ title });
      for (let i = 0; i < 6; i += 1) {
        await line(s, i % 2 ? "one" : "two", "artifact-written", i < 3 ? "step-a" : "step-b");
        await line(s, i % 2 ? "one" : "two", "tool-run", "step-a");
      }
      const read = async (query: string) => {
        const answer = (await app.inject({ method: "GET", url: `${SERIES}/journal?${query}` })).json() as SeriesJournal;
        expect(validateSeriesAnswer("SeriesJournal", answer)).toEqual([]);
        return answer;
      };
      const all = (await read("")).entries;
      const is = (query: { type?: string; step?: string }) =>
        all.filter(({ event }) => (!query.type || event.type === query.type) && (!query.step || event.correlationId === query.step)).map(({ event }) => event.id);
      for (const query of [{ type: "tool-run" }, { type: "unit-created" }, { step: "step-a" }, { type: "artifact-written", step: "step-a" }, { type: "tool-run", step: "step-b" }, { type: "none" }]) {
        const filter = `${query.type ? `&type=${query.type}` : ""}${"step" in query ? `&correlationId=${query.step}` : ""}`;
        const ids: string[] = [];
        let before = "";
        for (let pages = 0; pages < 20; pages += 1) {
          const page = await read(`limit=2${filter}${before}`);
          ids.push(...page.entries.map(({ event }) => event.id));
          if (page.earlier === null) break;
          before = `&before=${encodeURIComponent(page.earlier)}`;
        }
        expect(ids, filter).toEqual(is(query));
      }
    });
  }

  it("takes back the cursor it gave, whatever an episode's folder is called", async () => {
    const s = await studio();
    const names = ["Vol #1", "Vol #1#2", "a@b", "@", "x#7", "Caffè"];
    for (const name of names) {
      mkdirSync(s.dir(name));
      await line(s, name, "artifact-written");
      await line(s, name, "artifact-written");
    }
    const ids: string[] = [];
    let before = "";
    for (let pages = 0; pages < 20; pages += 1) {
      const page: SeriesJournal = await s.ask("journal", `${SERIES}/journal?limit=1${before}`);
      ids.push(...page.entries.map(({ event }) => event.id));
      if (page.earlier === null) break;
      before = `&before=${encodeURIComponent(page.earlier)}`;
    }
    expect(ids).toEqual(names.flatMap((name) => s.history(name).map((event) => event.id)).reverse());
  });

  it("names the episodes it cannot read, counts lines that are none, and refuses a query it does not take", async () => {
    const s = await studio();
    for (const title of ["one", "two"]) await s.make({ title });
    rmSync(join(s.dir("one"), JOURNAL_RELATIVE_PATH));
    mkdirSync(join(s.dir("one"), JOURNAL_RELATIVE_PATH));
    appendFileSync(join(s.dir("two"), JOURNAL_RELATIVE_PATH), "{ not json\n");
    const answer: SeriesJournal = await s.ask("journal", `${SERIES}/journal`);
    expect(answer).toMatchObject({ unread: [{ unit: "harbour/tides/one" }], malformed: [{ unit: "harbour/tides/two", lines: 1 }] });
    expect(said(answer)).toEqual(["two unit-created"]);
    for (const query of ["limit=0", "before=x", "after=x", "type="]) expect(await s.ask("journal", `${SERIES}/journal?${query}`, { status: 400 }), query).toMatchObject({ error: "BAD_REQUEST" });
  });
});
