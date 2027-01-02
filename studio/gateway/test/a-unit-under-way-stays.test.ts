// ---------------------------------------------------------------------------
// A unit under way that asks a person is a person's to move (ADR-0141)
// ---------------------------------------------------------------------------
// The agent neither moves, renames nor deletes an episode, a shot or a scene
// where work is under way and a person is asked, nor a folder that holds one,
// nor the file that says it is one. A person does. Where nothing is under way, or
// nobody is asked, it is the agent's as before, and so is what is in such a unit.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { changeTogether, deleteFile, moveFile, revisionOf } from "@studio/contracts/src/file-history.mjs";
import { moveFolder, takeFolder } from "@studio/contracts/src/guarded-write.mjs";
import { changeOutputs } from "@studio/contracts/src/unit-outputs.mjs";
import { validateLevelFiles } from "@studio/contracts/src/level-files.mjs";
import { JournalReader } from "../src/journal/reader.js";
import { registerErrorHandler } from "../src/errors/middleware.js";
import { registerPersonWrites } from "../src/journal/person-writes.js";
import { registerGenerationRoutes } from "../src/routes/generations.js";
import { registerWorkspaceFileRoutes } from "../src/routes/workspace-files.js";

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
type By = "operator" | "agent";
type Answer = { statusCode: number; body: string; json(): unknown };

const manifest = (id: string, gates: string) => `pipeline:\n  id: ${id}\n  version: "1.0.0"\n  stages:\n    - { id: words, name: Words, type: editorial, outputs: [{ contract: words.md, version: "1.0.0" }], gates: { ${gates}, retry_on_failure: 0 }, depends_on: [] }\n`;
const line = (type: string) => `${JSON.stringify({ type, stage: "words" })}\n`;
const AUTO = "sheet: { approval: auto }\n";
const PROJECTS = [
  { project: "harbour", outer: "series", inner: "episodes", record: "episode.yaml", keys: ["pipeline"] },
  { project: "tide", outer: "scenes", inner: "shots", record: "shot.yaml", keys: ["pipeline", "scenes", "shots"] },
] as const;
type Project = (typeof PROJECTS)[number];

/** A project with two units in `a`, `one` with the journal given, and one in `b`; each runs `runs`, and no sheet is a person's to read. */
async function library({ project, outer, inner, record, keys }: Project, { runs = "asks", journal = line("stage-claimed"), files = {} }: { runs?: string; journal?: string | null; files?: Record<string, string> } = {}) {
  const root = mkdtempSync(join(tmpdir(), "gw-stays-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const at = (file: string) => join(root, project, file);
  const put = (file: string, text: string) => {
    mkdirSync(dirname(at(file)), { recursive: true });
    writeFileSync(at(file), text);
  };
  for (const [id, gates] of [["asks", "autopilot: true, review: human"], ["unknown", "autopilot: true, review: auto"], ["keeps", "autopilot: false, review: none"], ["agents", "autopilot: true, review: skill"], ["nobody", "autopilot: true, review: none"]] as const) if (id === runs) put(`../pipelines/${id}.yaml`, manifest(id, gates));
  put("pipeline.yaml", keys.map((key) => `${key}: ${runs}\n`).join(""));
  put("settings.yaml", AUTO);
  if (project === "tide") for (const [file, text] of [["film.yaml", "title: Tide\n"], [`${outer}/a/scene.yaml`, "title: A\n"], [`${outer}/b/scene.yaml`, "title: B\n"]] as const) put(file, text);
  for (const unit of [`a/${inner}/one`, `a/${inner}/two`, `b/${inner}/one`]) {
    put(`${outer}/${unit}/${record}`, "title: One\n");
    put(`${outer}/${unit}/notes/a.md`, "x");
  }
  if (journal !== null) put(`${outer}/a/${inner}/one/journal/events.jsonl`, journal);
  for (const [file, text] of Object.entries(files)) put(file, text);
  const app = Fastify();
  cleanups.push(() => app.close());
  app.decorateRequest("principal", "agent");
  app.addHook("preHandler", async (request) => { request.principal = request.headers["x-test-principal"] === "operator" ? "operator" : "agent"; });
  registerErrorHandler(app, { libraryRoots: [root] });
  registerPersonWrites(app, root);
  registerGenerationRoutes(app, { root, reader: new JournalReader(), hashOf: async () => "0".repeat(64), live: () => null });
  registerWorkspaceFileRoutes(app, { root, level: "channel", prefix: "/api/channels/:channel" });
  registerWorkspaceFileRoutes(app, { root, level: "series", prefix: "/api/channels/:channel/series/:series" });
  registerWorkspaceFileRoutes(app, { root, level: "episode", prefix: "/api/channels/:channel/series/:series/episodes/:episode" });
  await app.ready();
  const ask = async (by: By, method: "PUT" | "POST" | "DELETE", url: string, payload?: object): Promise<Answer> => app.inject({ method, url: `/api/channels/${project}/${url}`, headers: { "x-test-principal": by }, ...(payload ? { payload } : {}) });
  const move = (by: By, from: string, to: string) => ask(by, "POST", "move", { from, to });
  const remove = (by: By, path: string) => ask(by, "DELETE", `files?path=${path}&recursive=true`);
  const tree = () => readdirSync(at(""), { recursive: true }).map(String).filter((name) => !name.startsWith("journal")).sort();
  const ok = (res: Answer, what = "") => expect([200, 201], `${what}: ${res.body}`).toContain(res.statusCode);
  /** Refused to the agent, and nothing is changed by it. */
  const no = async (go: () => Promise<Answer>, unit: string | RegExp, what = "") => {
    const was = tree();
    const res = await go();
    expect([res.statusCode, (res.json() as { error: string }).error], `${what}: ${res.body}`).toEqual([403, "operator"]);
    expect((res.json() as { message: string }).message, what).toMatch(unit);
    expect(validateLevelFiles("FileRefusal", res.json())).toEqual([]);
    expect(res.body).not.toContain(root);
    expect(tree(), what).toEqual(was);
  };
  return { root, at, put, ask, move, remove, ok, no };
}

describe.each(PROJECTS)("in $project", (its) => {
  const { project, outer, inner, record } = its;
  const ONE = `${outer}/a/${inner}/one`;
  const HELD = new RegExp(`was not (moved|deleted): it holds ${project}/a/one, where work is under way and a person is asked \\(ADR-0141\\)\\. A person does this, with the operator's key\\. Nothing was changed$`);
  /** The unit, what it is in, and what that is in. */
  const GOES = [ONE, `${outer}/a/${inner}`, `${outer}/a`, outer];

  it("the agent does not move it, rename it or delete it, nor what it is in; a person does", async () => {
    for (const goes of GOES) {
      for (const to of [`${goes}2`, `${dirname(goes) === "." ? "" : `${dirname(goes)}/`}_kept`, "drafts/kept"]) {
        const t = await library(its);
        await t.no(() => t.move("agent", goes, to), HELD, `${goes} ${to}`);
        t.ok(await t.move("operator", goes, to), `${goes} ${to}, by a person`);
      }
      const t = await library(its);
      await t.no(() => t.remove("agent", goes), HELD, `${goes} deleted`);
      t.ok(await t.remove("operator", goes), `${goes} deleted, by a person`);
    }
    const t = await library(its);
    await t.no(() => t.move("agent", ONE, `${outer}/b/${inner}/three`), HELD, "to another");
    await t.no(() => t.ask("agent", "POST", "series/a/move", { from: `${inner}/one`, to: `${inner}/three` }), HELD, "asked of its level");
  });

  it.each(["stage-claimed", "stage-completed", "approval-requested", "approval-rejected", "attempt-recorded", "take-selected"])("it is under way by its journal's %s", async (type) => {
    const t = await library(its, { journal: line("file-changed") + line(type) });
    await t.no(() => t.move("agent", ONE, `${ONE}2`), HELD);
    await t.no(() => t.remove("agent", ONE), HELD);
  });

  it("it is under way where its journal cannot be read, and that is said", async () => {
    const t = await library(its, { journal: null });
    mkdirSync(t.at(`${ONE}/journal/events.jsonl`), { recursive: true });
    for (const go of [() => t.move("agent", ONE, `${ONE}2`), () => t.remove("agent", outer)]) await t.no(go, new RegExp(`${project}/a/one, whose journal cannot be read`));
    const u = await library(its, { journal: "{ not a line\n" });
    await u.no(() => u.move("agent", ONE, `${ONE}2`), HELD);
  });

  it.each(["journal", "journal/events.jsonl"])("it is under way where its %s is a link to what is not there", async (link) => {
    const t = await library(its, { journal: null });
    if (link !== "journal") mkdirSync(t.at(`${ONE}/journal`));
    symlinkSync(join(t.root, "away", link), t.at(`${ONE}/${link}`));
    const SAYS = new RegExp(`${project}/a/one, whose journal cannot be read, so that work counts as under way`);
    for (const goes of GOES) {
      await t.no(() => t.move("agent", goes, "elsewhere"), SAYS, goes);
      await t.no(() => t.remove("agent", goes), SAYS, goes);
    }
    await t.no(() => t.remove("agent", `${ONE}/${record}`), /is the record of/);
    t.put("../pipelines/nobody.yaml", manifest("nobody", "autopilot: true, review: none"));
    await t.no(() => t.ask("agent", "PUT", "files", { path: `${ONE}/pipeline.yaml`, content: "pipeline: nobody\n" }), /would change who decides/);
    expect((await t.ask("agent", "POST", "files", { path: ONE, kind: "directory" })).statusCode).toBe(409);
    t.ok(await t.remove("operator", ONE), "by a person");
  });

  it("a unit, or what holds units, that is a link to what is not there stays, and the folder it is in", async () => {
    for (const [at, holds] of [[`${outer}/b/${inner}/two`, `${outer}/b`], [`${outer}/b/${inner}/_two`, `${outer}/b/${inner}`], [`${outer}/c`, outer], [`${outer}/c/${inner}`, `${outer}/c`]] as const) {
      const t = await library(its, { journal: null });
      mkdirSync(dirname(t.at(at)), { recursive: true });
      symlinkSync(t.at("away"), t.at(at));
      for (const goes of [at, holds]) for (const go of [() => t.move("agent", goes, "elsewhere"), () => t.remove("agent", goes)]) {
        const res = await go();
        expect([res.statusCode, (res.json() as { error: string }).error], `${goes}: ${res.body}`).toEqual([403, "operator"]);
      }
      await t.no(() => t.move("agent", holds, "elsewhere"), new RegExp(`holds ${project}/${at}, whose journal cannot be read`));
      t.ok(await t.remove("operator", at), "by a person");
    }
    // Folders of such names in a unit are its own, whatever they hold.
    for (const name of ["shots", "scenes", "series", "episodes"]) {
      const t = await library(its);
      mkdirSync(t.at(`${ONE}/assets/${name}`), { recursive: true });
      symlinkSync(t.at("away"), t.at(`${ONE}/assets/${name}/b.png`));
      t.ok(await t.move("agent", `${ONE}/assets/${name}`, `${ONE}/assets/old`), `${name}, moved`);
      t.ok(await t.move("agent", `${ONE}/assets/old`, `${ONE}/assets/${name}`), `${name}, back`);
      t.ok(await t.remove("agent", `${ONE}/assets/${name}`), name);
      mkdirSync(t.at(`${ONE}/assets/${name}`), { recursive: true });
      symlinkSync(t.at("away"), t.at(`${ONE}/assets/${name}/b.png`));
      t.ok(await t.remove("agent", `${ONE}/assets`), "assets");
    }
    // One elsewhere is any link.
    const t = await library(its, { journal: null });
    symlinkSync(t.at("away"), t.at("notes"));
    t.ok(await t.remove("agent", "notes"));
  });

  it("a second name that a link gives it, beside others, stays as it does", async () => {
    const t = await library(its);
    const second = `${outer}/b/${inner}/second`;
    symlinkSync(t.at(ONE), t.at(second));
    await t.no(() => t.remove("agent", second), new RegExp(`holds ${project}/b/second, where work is under way`));
    // What it would be asked by another such name is said first (ADR-0136).
    await t.no(() => t.move("agent", second, `${outer}/b/${inner}/third`), /would change who decides|holds .*second, where work is under way/);
    t.ok(await t.remove("operator", second), "by a person");
  });

  it.each([["a review that is a person's", { runs: "asks" }], ["a review that nobody can name", { runs: "unknown" }], ["a stage kept for a person", { runs: "keeps" }], ["a pipeline that there is none of", { runs: "nowhere" }], ["a declaration that cannot be read", { runs: "nobody", files: { [`${ONE}/pipeline.yaml`]: "pipeline: [\n" } }]])("a person is asked by %s", async (_what, options) => {
    const t = await library(its, options);
    // What it is asked elsewhere cannot be told either, which is said first (ADR-0136).
    await t.no(() => t.move("agent", ONE, `${ONE}2`), options.files ? /what it asks a person cannot be told/ : HELD);
    await t.no(() => t.remove("agent", `${outer}/a`), HELD);
  });

  it("where nothing is under way, or nobody is asked, the agent tidies as before", async () => {
    let free = 0;
    const FREE = [{ journal: null }, { journal: line("file-changed") + line("manifest-changed") }, { runs: "nobody" }, { runs: "agents" }];
    for (const options of FREE) {
      for (const goes of GOES.slice(0, 3)) {
        const t = await library(its, options);
        const to = goes.endsWith(inner) ? "drafts/kept" : `${goes}2`;
        t.ok(await t.move("agent", goes, to), `${JSON.stringify(options)} ${goes}`);
        free += 1;
        if ("runs" in options && to.startsWith("drafts")) {
          // In a plain folder nothing says what it runs: work under way there is a person's, whatever it ran.
          await t.no(() => t.remove("agent", to), /holds .*drafts\/kept\/one, where work is under way/);
          continue;
        }
        t.ok(await t.remove("agent", to), `${JSON.stringify(options)} ${goes}, deleted`);
        free += 1;
      }
    }
    // One beside it is no less the agent's.
    const t = await library(its);
    t.ok(await t.move("agent", `${outer}/a/${inner}/two`, `${outer}/b/${inner}/two`));
    t.ok(await t.remove("agent", `${outer}/b`));
    expect(free).toBe(22);
  });

  it("one that a person set aside is a person's too, among the units and in a plain folder", async () => {
    for (const [from, aside, holds, unit] of [
      [ONE, `${outer}/a/${inner}/_one`, `${outer}/a`, `${project}/a/_one`], [ONE, `${outer}/a/${inner}/.one`, `${outer}/a/${inner}`, `${project}/a/\\.one`],
      [`${outer}/a`, `${outer}/_a`, `${outer}/_a/${inner}`, `${project}/_a/one`],
      [ONE, `${outer}/a/drafts/one`, `${outer}/a/drafts`, `${project}/${outer}/a/drafts/one`], [ONE, "drafts/deep/one", "drafts", `${project}/drafts/deep/one`], [`${outer}/a`, "drafts/a", `drafts/a/${inner}`, `${project}/drafts/a/${inner}/one`],
    ] as const) {
      const t = await library(its);
      t.ok(await t.move("operator", from, aside));
      for (const goes of [aside, holds]) {
        await t.no(() => t.move("agent", goes, "elsewhere"), new RegExp(`holds ${unit}, where work`), goes);
        await t.no(() => t.remove("agent", goes), new RegExp(`holds ${unit}, where work`), goes);
      }
      t.ok(await t.move("operator", aside, from), "back, by a person");
    }
  });

  it("one that is read through a link is held by the link and by where it is", async () => {
    const t = await library(its);
    renameSync(t.at(ONE), t.at("store"));
    symlinkSync(t.at("store"), t.at(ONE));
    for (const goes of [ONE, "store"]) {
      for (const go of [() => t.move("agent", goes, `${goes}2`), () => t.remove("agent", goes)]) {
        const res = await go();
        expect([res.statusCode, (res.json() as { error: string }).error], res.body).toEqual([403, expect.stringMatching(/^(operator|ENGINE_RECORD)$/)]);
      }
    }
    // A link on the way to it, with the unit's records under no link of their own.
    const u = await library(its);
    renameSync(u.at(`${outer}/a`), u.at("whole"));
    symlinkSync(u.at("whole"), u.at(`${outer}/a`));
    for (const go of [() => u.remove("agent", "whole"), () => u.move("agent", "whole", "whole2")]) expect((await go()).statusCode).toBe(403);
    expect(existsSync(u.at(ONE))).toBe(true);
  });

  it("the file that says it is a unit stays with it, and with none in it it is one still", async () => {
    for (const name of [record, "episode.json"]) {
      const t = await library(its, { files: { [`${ONE}/${name}`]: "{}\n" } });
      const SAYS = new RegExp(`was not (moved|deleted): it is the record of ${project}/a/one, where work is under way`);
      await t.no(() => t.move("agent", `${ONE}/${name}`, `${ONE}/was.txt`), SAYS, "renamed");
      await t.no(() => t.move("agent", `${ONE}/${name}`, `notes/${name}`), SAYS, "moved");
      await t.no(() => t.remove("agent", `${ONE}/${name}`), SAYS, "deleted");
      t.ok(await t.ask("agent", "PUT", "files", { path: `${ONE}/${name}`, content: "" }), "written by the agent, as before");
      await t.no(() => t.move("agent", ONE, `${ONE}2`), HELD, "with an empty one");
      t.ok(await t.remove("operator", `${ONE}/${name}`), "by a person");
      await t.no(() => t.move("agent", ONE, `${ONE}2`), HELD, "with none");
      // Its journal is the engine's.
      for (const go of [() => t.remove("agent", `${ONE}/journal`), () => t.move("agent", `${ONE}/journal`, "notes/journal")]) expect((await go()).json()).toMatchObject({ error: "ENGINE_RECORD" });
      t.put(`${outer}/a/${inner}/two/${name}`, "{}\n");
      t.ok(await t.remove("agent", `${outer}/a/${inner}/two/${name}`), "of one that is not under way");
    }
  });

  it("what is in it is the agent's as before, where it was and where a person moved it", async () => {
    const t = await library(its, { files: { [`${ONE}/work/deep/a.md`]: "x", [`${ONE}/work/b.md`]: "x" } });
    const works = async (unit: string) => {
      t.ok(await t.ask("agent", "PUT", "files", { path: `${unit}/work/c.md`, content: "x" }));
      t.ok(await t.move("agent", `${unit}/work`, `${unit}/draft`), "a folder");
      t.ok(await t.move("agent", `${unit}/draft/b.md`, `${unit}/b.md`), "a file");
      t.ok(await t.remove("agent", `${unit}/draft/deep`), "a folder, deleted");
      t.ok(await t.remove("agent", `${unit}/b.md`), "a file, deleted");
      t.put(`${unit}/work/deep/a.md`, "x");
      t.put(`${unit}/work/b.md`, "x");
      rmSync(t.at(`${unit}/draft`), { recursive: true });
    };
    await works(ONE);
    t.ok(await t.move("operator", ONE, `${outer}/b/${inner}/three`));
    await works(`${outer}/b/${inner}/three`);
    await t.no(() => t.move("agent", `${outer}/b/${inner}/three`, ONE), new RegExp(`${project}/b/three`));
    // Nothing of it stays with the address: another made there is the agent's.
    t.ok(await t.ask("agent", "POST", "files", { path: `${ONE}/${record}`, content: "title: New\n" }));
    t.ok(await t.remove("agent", ONE));
  });

  it("another is made in its place only where a person took it away", async () => {
    const t = await library(its, { journal: line("approval-requested") + line("approval-rejected") });
    await t.no(() => t.remove("agent", ONE), HELD);
    expect((await t.ask("agent", "POST", "files", { path: ONE, kind: "directory" })).statusCode).toBe(409);
    t.ok(await t.remove("operator", ONE));
    t.ok(await t.ask("agent", "POST", "files", { path: `${ONE}/${record}`, content: "title: New\n" }));
  });

  it("a step that made its record is a person's to undo, to do again, to finish and to drop, and a result a person's to choose, by the routes", async () => {
    const t = await library(its, { journal: null });
    rmSync(t.at(`${ONE}/${record}`));
    t.ok(await t.ask("agent", "POST", "series/a/episodes/one/files", { path: record, content: "title: Made\n" }));
    const last = () => JSON.parse(readFileSync(t.at(`${ONE}/journal/events.jsonl`), "utf-8").trim().split("\n").at(-1)!) as { type: string; correlationId: string };
    const made = last().correlationId;
    writeFileSync(t.at(`${ONE}/journal/events.jsonl`), line("stage-claimed"), { flag: "a" });
    const route = (by: By, what: string, body: object) => t.ask(by, "POST", `series/a/episodes/one/generations/${what}`, body);
    const refused = async (what: string, body: object) => {
      const was = [readFileSync(t.at(`${ONE}/journal/events.jsonl`), "utf-8"), existsSync(t.at(`${ONE}/${record}`))];
      const res = await route("agent", what, body);
      expect([res.statusCode, (res.json() as { error: string }).error], `${what}: ${res.body}`).toEqual([403, "OPERATOR_REQUIRED"]);
      expect([readFileSync(t.at(`${ONE}/journal/events.jsonl`), "utf-8"), existsSync(t.at(`${ONE}/${record}`))], what).toEqual(was);
    };
    await refused("undo", { step: made });
    const undone = await route("operator", "undo", { step: made });
    t.ok(undone, "undone by a person");
    expect(existsSync(t.at(`${ONE}/${record}`))).toBe(false);
    const { step } = undone.json() as { step: string };
    await refused("undo", { step });
    t.ok(await route("operator", "undo", { step }), "done again by a person");
    expect(readFileSync(t.at(`${ONE}/${record}`), "utf-8")).toBe("title: Made\n");
    // None was left undone and none made a picture: a person is told so, and the agent is refused before.
    for (const [what, body] of [["finish", { step: made }], ["drop", { step: made }], ["choose", { asset: "assets/images/s1", run: "run_01KCAW2Q0000000000000000G1", expectedRevision: null }]] as const) {
      await refused(what, body);
      expect((await route("operator", what, body)).statusCode, what).toBe(404);
    }
  });

  it("a step that changes several files together asks for all of them at once, and none is changed", async () => {
    const LAX = manifest("nobody", "autopilot: true, review: none");
    const DECLARES = `${ONE}/pipeline.yaml`;
    const t = await library(its, { files: { [`${ONE}/a.png`]: "x", [DECLARES]: "pipeline: asks\n", "../pipelines/nobody.yaml": LAX } });
    const history = { root: t.root, levelDir: t.at(""), unit: null, writer: "pi", origin: "agent" as const };
    const read = (path: string) => (existsSync(t.at(path)) ? readFileSync(t.at(path), "utf-8") : null);
    const other = { path: `${ONE}/a.png`, put: { content: Buffer.from("y") } };
    const STEPS: [string, { path: string; put: { content: Buffer } | null }[], RegExp][] = [
      ["who decides", [other, { path: DECLARES, put: { content: Buffer.from("pipeline: nobody\n") } }], /would change who decides/],
      ["its record", [other, { path: `${ONE}/${record}`, put: null }], /is the record of/],
    ];
    for (const [what, changes, says] of STEPS) {
      const was = changes.map(({ path }) => read(path));
      await expect(changeTogether(history, changes), what).rejects.toMatchObject({ code: "operator", message: expect.stringMatching(says) });
      await expect(changeOutputs(t.at(ONE), changes.map(({ path, put }) => ({ path: relative(ONE, path), put })), { root: t.root, origin: "agent", writer: "pi" }, "result"), `${what}, as outputs`).rejects.toThrow(says);
      expect(changes.map(({ path }) => read(path)), what).toEqual(was);
      expect((await changeTogether({ ...history, origin: "human" }, changes)).outcome, `${what}, by a person`).toBe("changed");
      for (const [i, { path }] of changes.entries()) t.put(path, was[i]!);
    }
    // One that the step only counts on is no change of it.
    expect((await changeTogether(history, [{ ...other, put: { content: Buffer.from("z") } }, { path: `${ONE}/${record}`, put: { as: revisionOf(Buffer.from(read(`${ONE}/${record}`)!)) } } as never])).outcome).toBe("changed");
    // What asks as much goes through, with the rest.
    expect((await changeTogether(history, [other, { path: DECLARES, put: { content: Buffer.from("pipeline: asks\nmodels: {}\n") } }])).outcome).toBe("changed");
  });

  it("the history and the agent's tools say the same", async () => {
    const t = await library(its);
    const history = { root: t.root, levelDir: t.at(""), unit: null, writer: "pi", origin: "agent" as const };
    const go = (work: () => unknown) => askedThrough({ by: "agent", entry: "a test" }, () => atTheDoors(t.root, work as () => Promise<unknown>));
    for (const goes of GOES) for (const [what, work] of Object.entries<() => unknown>({
      moved: () => moveFile(history, { from: goes, to: "elsewhere" }), deleted: () => deleteFile(history, { path: goes, recursive: true }),
      "moved by a tool": () => go(() => moveFolder(t.at(goes), t.at("elsewhere"))), "deleted by a tool": () => go(() => takeFolder(t.at(goes))),
    })) {
      await expect((async () => work())(), `${goes} ${what}`).rejects.toMatchObject({ code: "operator" });
      expect(existsSync(t.at(`${ONE}/${record}`))).toBe(true);
    }
    for (const work of [() => moveFile(history, { from: `${ONE}/${record}`, to: "was.txt" }), () => deleteFile(history, { path: `${ONE}/${record}` })]) await expect(work()).rejects.toMatchObject({ code: "operator", message: expect.stringMatching(/is the record of/) });
    expect((await moveFile({ ...history, origin: "human" }, { from: ONE, to: `${ONE}2` })).outcome).toBe("moved");
  });
});

it("an episode asks a person by its layout sheet alone, and a film's unit has none", async () => {
  const [harbour, tide] = PROJECTS;
  for (const [file, text, asks] of [["settings.yaml", "# none\n", true], ["settings.yaml", AUTO, false], ["series/a/settings.yaml", "sheet: { approval: review }\n", true]] as const) {
    const t = await library(harbour, { runs: "nobody", files: { [file]: text } });
    const go = () => t.move("agent", "series/a/episodes/one", "series/a/episodes/three");
    if (asks) await t.no(go, /it holds harbour\/a\/one, where work is under way and a person is asked/);
    else t.ok(await go());
  }
  const t = await library(tide, { runs: "nobody", files: { "settings.yaml": "sheet: { approval: review }\n" } });
  t.ok(await t.move("agent", "scenes/a/shots/one", "scenes/a/shots/three"));
});

it("a scene with work of its own is held as its shots are", async () => {
  const t = await library(PROJECTS[1], { journal: null, files: { "scenes/a/journal/events.jsonl": line("stage-claimed") } });
  for (const goes of ["scenes/a", "scenes"]) {
    await t.no(() => t.move("agent", goes, "elsewhere"), /it holds tide\/a, where work is under way/);
    await t.no(() => t.remove("agent", goes), /it holds tide\/a, where work is under way/);
  }
  await t.no(() => t.remove("agent", "scenes/a/scene.yaml"), /is the record of tide\/a, where/);
  t.ok(await t.move("agent", "scenes/a/shots/one", "scenes/b/shots/three"), "a shot of it, where nothing is under way");
});
