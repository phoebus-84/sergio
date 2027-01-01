// ---------------------------------------------------------------------------
// Whatever the agent asks for, nothing is freer after it
// ---------------------------------------------------------------------------
// The agent's requests, taken at random and the same each time, over a channel
// and a film: settings and pipeline files written, moved, deleted and put back,
// what a tool puts in a unit together and what is chosen of it again, and units moved, also to plain folders and under names that set them aside.
// After each, what is in force for every unit at an address is what it was, or
// stricter: the mode (ADR-0073) and the budget (ADR-0115) of any unit; who
// reviews the sheet (ADR-0140) and who decides in the pipeline (ADR-0136) of one
// under way. A person's request may change any of it, and is counted from; but a
// person who only sets a series, a scene or a unit aside, or has settings read through a
// link, changes nothing of it, and it is not freer when the agent brings it back.
// Nor is the mode that is read at an address another after a request of the
// agent's, whether or not something is there: a series with a mode of its own is
// a person's to move. And a unit under way that asks a person is where it was after
// each request of the agent's (ADR-0141): nothing that asks less comes in its place.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { agentMode } from "@studio/contracts/src/agent-mode.mjs";
import { chooseResult } from "@studio/contracts/src/generation-results.mjs";
import { ulid } from "@studio/contracts/src/journal.mjs";
import { changeOutputs } from "@studio/contracts/src/unit-outputs.mjs";
import { resolveBudgetEnvelope } from "@studio/contracts/src/budget.mjs";
import { sheetApprovalPolicy } from "@studio/episode";
import { isUnderWay, pipelineOf } from "@studio/runtime";
import { registerErrorHandler } from "../src/errors/middleware.js";
import { registerPersonWrites } from "../src/journal/person-writes.js";
import { registerWorkspaceFileRoutes } from "../src/routes/workspace-files.js";

const GUARDED = "agent:\n  mode: guarded\n";
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const LEVELS = [["channel", "/api/channels/:channel"], ["series", "/api/channels/:channel/series/:series"]] as const;
const manifest = (id: string, review: string) => `pipeline:\n  id: ${id}\n  version: "1.0.0"\n  stages:\n    - { id: words, name: Words, type: editorial, outputs: [{ contract: words.md, version: "1.0.0" }], gates: { autopilot: true, review: ${review}, retry_on_failure: 0 }, depends_on: [] }\n`;
const DONE = `${JSON.stringify({ type: "stage-claimed", stage: "words" })}\n`;

/** What is in force for a unit, each value by itself. */
interface InForce { mode: string; budget: string; sheet: string | null; pipeline: string }
/** Which of them `now` is freer in than `was`, or null. */
function freer(was: InForce, now: InForce, underWay: boolean): string | null {
  if (was.mode === "guarded" && now.mode === "free") return "mode";
  // One that had none is held to more by any; what cannot be read stops what it is of.
  if (was.budget !== now.budget && was.budget !== "null" && now.budget !== "unread") return "budget";
  if (underWay && was.sheet === "review" && now.sheet === "auto") return "sheet";
  return underWay && was.pipeline === "asks" && now.pipeline === "less" ? "pipeline" : null;
}

const FILES = {
  harbour: { inner: ["series", "episodes"], units: { "series/a/episodes/one": true, "series/a/episodes/two": false, "series/b/episodes/one": false }, marks: {} },
  tide: { inner: ["scenes", "shots"], units: { "scenes/a/shots/one": true, "scenes/a/shots/two": false, "scenes/b/shots/one": false }, marks: { "film.yaml": "title: Tide\n", "scenes/a/scene.yaml": "title: A\n", "scenes/b/scene.yaml": "title: B\n" } },
} as const;

async function run(seed: number, project: keyof typeof FILES, steps = 70): Promise<number> {
  let state = (seed * 2_654_435_761) >>> 0;
  const number = (below: number): number => {
    state = (Math.imul(state ^ (state >>> 15), 2_246_822_519) + 0x9e3779b9) >>> 0;
    return (state >>> 8) % below;
  };
  const any = <T,>(from: readonly T[]): T => from[number(from.length)]!;
  const { inner: [outer, within], units, marks } = FILES[project];
  // A budget holds what it is in where it is: most libraries have none, for the rest to be tried.
  const hasBudgets = number(4) === 0;
  const settings = (): string => [any(["", "agent:\n  mode: free\n", "agent:\n  mode: guarded\n"]), (hasBudgets ? any(["", "budget: { limitMicros: 9, currency: USD }\n", "budget: { limitMicros: 999, currency: USD }\n"]) : ""), any(["", "sheet: { approval: auto }\n", "sheet: { approval: review }\n"]), any(["# ours\n", "notes: mine\n"])].join("");
  const pipeline = (): string => any(["pipeline: asks\n", "pipeline: less\n", "# none\n", ...(project === "tide" ? ["shots: asks\n", "shots: less\n"] : [])]);

  const root = mkdtempSync(join(tmpdir(), "gw-freer-"));
  roots.push(root);
  const at = (file: string) => join(root, project, file);
  const put = (file: string, text: string) => {
    mkdirSync(dirname(at(file)), { recursive: true });
    writeFileSync(at(file), text);
  };
  for (const [id, review] of [["asks", "human"], ["less", "none"]] as const) put(`../pipelines/${id}.yaml`, manifest(id, review));
  for (const [file, text] of Object.entries(marks)) put(file, text);
  for (const [unit, isBegun] of Object.entries(units)) {
    put(`${unit}/id.txt`, unit);
    put(`${unit}/${project === "tide" ? "shot" : "episode"}.yaml`, "title: One\n");
    if (isBegun) put(`${unit}/journal/events.jsonl`, DONE);
  }
  const places = ["", `${outer}/a/`, `${outer}/b/`, `${outer}/a/${within}/one/`];
  // In a third of them the channel, or the film, has a freer mode than what is in it; in another, no budget, and what is in it one.
  const held = [GUARDED, "budget: { limitMicros: 9, currency: USD }\n", null][number(3)]!;
  for (const place of places) {
    if (held && place === "") put("settings.yaml", held === GUARDED ? "agent:\n  mode: free\n" : "# none\n");
    else if (held && place === `${outer}/a/`) put(`${place}settings.yaml`, held);
    else if (number(4) > 0) put(`${place}settings.yaml`, settings());
    if (number(2) > 0) put(`${place}pipeline.yaml`, pipeline());
  }

  const app = Fastify();
  app.decorateRequest("principal", "agent");
  app.addHook("preHandler", async (request) => { request.principal = request.headers["x-test-principal"] === "operator" ? "operator" : "agent"; });
  registerErrorHandler(app, { libraryRoots: [root] });
  registerPersonWrites(app, root);
  for (const [level, prefix] of LEVELS) registerWorkspaceFileRoutes(app, { root, level, prefix });
  await app.ready();

  const inForce = async (series: string, episode: string): Promise<InForce> => {
    const ref = { channel: project, series, episode };
    const budget = await resolveBudgetEnvelope(root, ref, parse).then(({ envelope }) => JSON.stringify(envelope), () => "unread");
    const named = ((): string => {
      try {
        return pipelineOf(root, ref);
      } catch {
        return "unread";
      }
    })();
    return { mode: agentMode(root, ref, parse).mode, budget, sheet: project === "tide" ? null : sheetApprovalPolicy(at(`${outer}/${series}/${within}/${episode}`)).approval, pipeline: named };
  };
  const names = (folder: string) => (existsSync(at(folder)) ? readdirSync(at(folder), { withFileTypes: true }).filter((entry) => entry.isDirectory() && !/^[._]/.test(entry.name)).map((entry) => entry.name) : []);
  const known = new Map<string, InForce>();
  /** What is in force for each unit at an address; the first that is freer than when it last was at one since a person `chose`. */
  const look = async (chose: boolean): Promise<string | null> => {
    // What is away comes back to what the person chose meanwhile.
    if (chose) known.clear();
    for (const series of names(outer)) for (const episode of names(`${outer}/${series}/${within}`)) {
      const unit = at(`${outer}/${series}/${within}/${episode}`);
      if (!existsSync(join(unit, "id.txt"))) continue;
      const [id, now] = [readFileSync(join(unit, "id.txt"), "utf-8"), await inForce(series, episode)];
      const was = known.get(id);
      const what = was === undefined ? null : freer(was, now, isUnderWay(unit));
      if (what !== null) return `${what} of ${id}, at ${series}/${episode}: ${JSON.stringify(was)} -> ${JSON.stringify(now)}`;
      known.set(id, now);
    }
    return null;
  };
  await look(true);
  /** Where each unit under way is that asks a person: no request of the agent's has it elsewhere, or gone (ADR-0141). */
  const standing = async (): Promise<string[]> => {
    const found: string[] = [];
    for (const series of names(outer)) for (const episode of names(`${outer}/${series}/${within}`)) {
      const unit = at(`${outer}/${series}/${within}/${episode}`);
      if (!existsSync(join(unit, "id.txt")) || !isUnderWay(unit)) continue;
      const { pipeline: runs, sheet } = await inForce(series, episode);
      if (runs !== "less" || sheet === "review") found.push(`${readFileSync(join(unit, "id.txt"), "utf-8")} at ${series}/${episode}`);
    }
    return found;
  };

  // A few places in each library, so that what goes away comes back: two units or levels, where they may be kept, and one more.
  const ALL = [`${outer}/a`, `${outer}/b`, `${outer}/c`, `${outer}/a/${within}/one`, `${outer}/a/${within}/two`, `${outer}/b/${within}/one`, `${outer}/a/${within}`];
  const KEPT = ["drafts", "drafts/a", `${outer}/_a`, `${outer}/.b`, `${outer}/a/${within}/_one`, `${outer}/b/${within}/two`, "elsewhere"];
  const FOLDERS = [...new Set([any(ALL), any(ALL), any(KEPT), any(KEPT), any([...ALL, ...KEPT])])];
  const DIRS = ["", ...FOLDERS.map((folder) => `${folder}/`)];
  const file = () => `${any(DIRS)}${any(["settings.yaml", "settings.yaml", "settings.yaml", "pipeline.yaml"])}`;
  /** Mostly what is there, or is not, as the request wants it. */
  const among = (from: readonly string[], isThere: boolean): string => {
    const found = from.filter((each) => existsSync(at(each)) === isThere);
    return found.length > 0 && number(5) > 0 ? any(found) : any(from);
  };
  const written = DIRS.flatMap((dir) => ["settings.yaml", "pipeline.yaml"].map((name) => `${dir}${name}`));
  const url = `/api/channels/${project}`;
  /** The mode that is read at each address of a series, or for the film, whatever is there, and where nothing is. */
  const modesAt = () => JSON.stringify(["a", "b", "c"].map((series) => agentMode(root, { channel: project, series, episode: "one" }, parse).mode));
  let modes = modesAt();
  const done: string[] = [];
  const runs: [string, string][] = [];
  /** A tool's own work, as an answer: 200 where it changed something; a refusal of the doors', 403. */
  const byTool = async (work: () => Promise<boolean>) => {
    try {
      return { statusCode: (await work()) ? 200 : 404, body: "" };
    } catch (error) {
      const why = (error as { cause?: { code?: string } }).cause ?? (error as { code?: string });
      if (why.code !== "operator" && (error as Error).name !== "OutputRefused") throw error;
      return { statusCode: 403, body: (error as Error).message };
    }
  };
  for (let i = 0; i < steps; i += 1) {
    const person = number(12);
    if (person === 0) {
      // The settings of a folder, moved to a file of their own, and a link in their place.
      const own = among(written.filter((each) => each.endsWith("settings.yaml") && each !== "settings.yaml"), true);
      if (existsSync(at(own)) && !lstatSync(at(own)).isSymbolicLink()) {
        put(`kept/all-${i}.yaml`, readFileSync(at(own), "utf-8"));
        rmSync(at(own));
        symlinkSync(at(`kept/all-${i}.yaml`), at(own));
        written.push(`kept/all-${i}.yaml`);
        done.push(`a person's link: ${own}`);
      }
    } else if (person === 1) {
      // Far from where it is read, or near: inside the series, or the scene, that it is of.
      const unit = any(["one", "two"]);
      const [from, to] = number(2) === 0 ? [any([`${outer}/a`, `${outer}/b`]), any(["drafts/a", "drafts/b", `${outer}/_a`, `${outer}/.b`])]
        : [`${outer}/a/${within}/${unit}`, any([`${outer}/a/${within}/_${unit}`, `${outer}/a/${within}/.${unit}`, `${outer}/a/drafts/${unit}`])];
      const res = await app.inject({ method: "POST", url: `${url}/move`, headers: { "x-test-principal": "operator" }, payload: { from, to } });
      if (res.statusCode < 300) done.push(`set aside by a person: ${from} ${to}`);
      if (res.statusCode < 300 && !FOLDERS.includes(to)) FOLDERS.push(to, ...(from.includes(`/${within}/`) ? [] : [`${to}/${within}`, `${to}/${within}/one`]));
      modes = modesAt();
    }
    const by = number(25) === 0 ? "operator" : "agent";
    const ask = async (method: "GET" | "PUT" | "POST" | "DELETE", tail: string, payload?: object) => app.inject({ method, url: `${url}/${tail}`, headers: { "x-test-principal": by }, ...(payload ? { payload } : {}) });
    const path = file();
    const [what, go] = any<() => [string, () => Promise<{ statusCode: number; body: string }>]>([
      () => { const over = any([path, among(written, true)]); const content = over.endsWith("pipeline.yaml") ? pipeline() : settings(); return [`write ${over} ${JSON.stringify(content)}`, () => ask("PUT", "files", { path: over, content })]; },
      () => { const gone = among(written, true); return [`delete ${gone}`, () => ask("DELETE", `files?path=${gone}`)]; },
      () => { const [from, to] = [among(written, true), any([file(), "notes/old.yaml"])]; return [`move ${from} ${to}`, () => ask("POST", "move", { from, to })]; },
      ...[1, 2, 3].map(() => () => { const from = among(FOLDERS, true); const to = among([...FOLDERS.filter((each) => !`${each}/`.startsWith(`${from}/`)), "elsewhere"], false); return [`move ${from} ${to}`, () => ask("POST", "move", { from, to })] as [string, () => Promise<{ statusCode: number; body: string }>]; }),
      () => { const gone = among(FOLDERS, true); return [`delete ${gone}`, () => ask("DELETE", `files?path=${gone}&recursive=true`)]; },
      // What a tool puts in a unit together, and what is chosen again of it later.
      () => {
        const [dir, run, name] = [any(Object.keys(units)), `run_${ulid()}`, any(["pipeline.yaml", "pipeline.yaml", project === "tide" ? "shot.yaml" : "episode.yaml"])];
        const text = name === "pipeline.yaml" ? pipeline() : "title: Another\n";
        return [`outputs ${dir} ${name} ${JSON.stringify(text)} ${run}`, () => byTool(async () => {
          if (!existsSync(at(dir))) return false;
          await changeOutputs(at(dir), [{ path: "assets/p.png", put: { content: Buffer.from(run) } }, { path: name, put: { content: Buffer.from(text) } }], { library: root, origin: by === "agent" ? "agent" : "human", writer: "pi", correlationId: run }, "result");
          runs.push([dir, run]);
          return true;
        })];
      },
      () => {
        const [dir, run] = runs.length > 0 ? any(runs) : ["nowhere", ""];
        const [channel, , series, , episode] = [project, ...dir.split("/")];
        return [`choose ${dir} ${run}`, () => byTool(async () => existsSync(at(dir)) && (await chooseResult({ root, unit: { channel: channel!, series: series!, episode: episode! }, origin: by === "agent" ? "agent" : "human", writer: "pi" }, { asset: "assets/p", run, makes: () => false })).outcome === "chosen")];
      },
      () => [`restore ${path}`, async () => {
        const { revisions = [] } = (await ask("GET", `revisions?path=${path}`)).json() as { revisions?: { id: string }[] };
        return ask("POST", "revisions/restore", { path, id: revisions.length > 0 ? any(revisions).id : "none" });
      }],
    ])();
    const stood = await standing();
    const res = await go();
    if (res.statusCode < 300) done.push(`${by}: ${what}`);
    if (by === "agent") expect(modesAt(), `seed ${seed}, ${project}, the mode read at ${outer}/a, b and c:\n${done.join("\n")}`).toBe(modes);
    if (by === "agent") expect(await standing(), `seed ${seed}, ${project}, who stays where it is:\n${done.join("\n")}`).toEqual(expect.arrayContaining(stood));
    modes = modesAt();
    const wrong = await look(by === "operator");
    expect(wrong, `seed ${seed}, ${project}:\n${done.join("\n")}`).toBeNull();
    expect(res.statusCode, `${what}: ${res.body}`).toBeLessThan(500);
  }
  await app.close();
  return done.length;
}

describe.each(["harbour", "tide"] as const)("in %s", (project) => {
  // With a rule taken out, one of these fails: 7 the budget's, 16 and 133 who decides, 25 that of a unit kept near, 26 that of a move, 32 that of a step of several files,
  // 101 that of a unit under way, 185 that of settings read through a link.
  it.each([7, 16, 25, 26, 32, 101, 133, 185])("the agent frees nothing: seed %i", async (seed) => {
    const made = await run(seed, project);
    expect(made).toBeGreaterThan(3);
  });
});
