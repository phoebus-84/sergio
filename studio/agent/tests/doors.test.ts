// What the agent's tools write in a library asks the same doors as the
// gateway's file routes (contracts doors.mjs), in the tools' own process too:
// a person's settings, kept through a link where a tool would write, are not
// the agent's to change; and a run a person asks for is that person's.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askedThrough, inOneGo } from "@studio/contracts/src/doors.mjs";
import { moveFolder, putCopy, putFile, putFiles, putMade, takeAway, takeFolder } from "@studio/contracts/src/guarded-write.mjs";
import { runHostedTool } from "../mcp/host.js";
import { createPvaServer } from "../mcp/server.js";
import { putInUnit } from "../src/unit-writes.js";

const saved = process.env.AVG_LIBRARY_ROOT;
let root: string;
let pva: Awaited<ReturnType<typeof createPvaServer>>;
const at = (...parts: string[]) => join(root, ...parts);
const GUARDED = "agent: {mode: guarded}\n";

const run = async (name: string, params: object, origin: "agent" | "human" = "agent") => {
  const answer = await runHostedTool(pva.host, name, params, origin === "agent" ? {} : { context: { origin, actor: "human", correlationId: "run_1" } });
  return { failed: answer.isError, text: (answer.content as { text?: string }[]).map((each) => each.text ?? "").join("\n") };
};
/** The channel's settings, kept where `file` is. */
const keptAt = (file: string, text: string | null = GUARDED) => {
  rmSync(at("c/settings.yaml"), { force: true });
  mkdirSync(join(at(file), ".."), { recursive: true });
  if (text !== null) writeFileSync(at(file), text);
  symlinkSync(at(file), at("c/settings.yaml"));
};

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "agent-doors-")));
  process.env.AVG_LIBRARY_ROOT = root;
  pva = await createPvaServer({ cwd: root, log: () => {} });
  expect((await run("pva_create_channel", { slug: "c", title: "C", description: "A channel" })).failed).toBe(false);
  expect((await run("pva_create_series", { channel: "c", slug: "s", title: "S", description: "A series" })).failed).toBe(false);
  expect((await run("pva_create_episode", { channel: "c", series: "s", slug: "e", title: "E", description: "An episode" })).failed).toBe(false);
}, 60_000);

afterAll(async () => {
  await pva?.stop();
  rmSync(root, { recursive: true, force: true });
  if (saved === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = saved;
});

describe("the tools ask before they write", () => {
  it("a source's README, a new unit's own files: not where a person's settings would be read", async () => {
    keptAt("c/sources/kit/README.md", null);
    const source = { channel: "c", name: "kit", title: "agent: {mode: free}" };
    expect((await run("pva_create_source", source)).text).toMatch(/a person's/);
    expect(existsSync(at("c/sources/kit/README.md"))).toBe(false);
    keptAt("c/series/new/README.md", null);
    const series = { channel: "c", slug: "new", title: "New", description: "A series" };
    expect((await run("pva_create_series", series)).text).toMatch(/a person's/);
    expect(existsSync(at("c/series/new/README.md"))).toBe(false);
    // A person's run of the same tool is a person's.
    expect((await run("pva_create_source", source, "human")).failed).toBe(false);
  });

  it("what is put in a unit through its history", async () => {
    keptAt("c/series/s/episodes/e/artifacts/notes.md");
    const unit = at("c/series/s/episodes/e");
    const put = (path: string) => putInUnit(root, unit, [{ path: join(unit, path), content: "agent: {mode: free}\n" }]);
    await expect(put("artifacts/notes.md")).rejects.toThrow(/a person's/);
    expect(readFileSync(at("c/settings.yaml"), "utf-8")).toBe(GUARDED);
    await put("artifacts/other.md");
    expect(existsSync(join(unit, "artifacts", "other.md"))).toBe(true);
  });
});

describe("who decides in a film under way is a person's to lower (ADR-0136)", () => {
  const SHOT = "f/scenes/010/shots/a";
  const AUTO = "pipeline: film-shot-auto\n";
  const LAX = `pipeline:\n  id: film-shot\n  version: "1.0.0"\n  stages:\n    - { id: media, name: Takes, type: editorial, outputs: [{ contract: takes.md, version: "1.0.0" }], gates: { autopilot: true, review: none, retry_on_failure: 0 }, depends_on: [] }\n`;
  const put = (file: string, text: string) => { mkdirSync(join(at(file), ".."), { recursive: true }); writeFileSync(at(file), text); };
  beforeAll(() => {
    for (const [file, text] of Object.entries({ "f/film.yaml": "title: F\n", "f/scenes/010/scene.yaml": "title: S\n", [`${SHOT}/shot.yaml`]: "title: A\n", [`${SHOT}/journal/events.jsonl`]: '{"type":"stage-leased"}\n', "f/scenes/010/shots/b/shot.yaml": "title: B\n", "made/auto.yaml": AUTO, "made/lax/lax.yaml": LAX })) put(file, text);
  });
  const says = /would change who decides in f\/010\/a, where work is under way: .* is a person's to choose/;

  // Each function that a tool of the agent's writes by; asked again as a person's run, it is done.
  it.each<[string, () => void]>([
    ["a file written", () => putFile(at(SHOT, "pipeline.yaml"), AUTO)],
    ["several written", () => putFiles([{ file: at(SHOT, "notes.md"), content: "x" }, { file: at(SHOT, "pipeline.yaml"), content: AUTO }])],
    ["a copy", () => putCopy(at("made/auto.yaml"), at(SHOT, "pipeline.yaml"))],
    ["what was made beside its place", () => { putFileBeside("made/again.yaml", AUTO); putMade(at("made/again.yaml"), at(SHOT, "pipeline.yaml")); }],
    ["a folder of manifests moved in", () => { putFileBeside("made/more/lax.yaml", LAX); moveFolder(at("made/more"), at("f/pipelines"), ["lax.yaml"]); }],
  ])("%s", async (_what, write) => {
    const as = (by: "agent" | "human") => askedThrough({ by, entry: "a test" }, () => inOneGo(root, write));
    const clean = () => { rmSync(at(SHOT, "pipeline.yaml"), { force: true }); rmSync(at("f/pipelines"), { recursive: true, force: true }); };
    await expect(as("agent")).rejects.toMatchObject({ code: "operator", message: expect.stringMatching(says) });
    expect([existsSync(at(SHOT, "pipeline.yaml")), existsSync(at("f/pipelines"))]).toEqual([false, false]);
    await as("human");
    clean();
  });
  const putFileBeside = (file: string, text: string) => put(file, text);

  it("several files written at once are asked of together: each alone would do, and both ask a person less", async () => {
    const as = (by: "agent" | "human", files: Record<string, string>) => askedThrough({ by, entry: "a test" }, () => inOneGo(root, () => putFiles(Object.entries(files).map(([file, content]) => ({ file: at(file), content })))));
    const own = `${SHOT}/pipeline.yaml`;
    const both = { "f/pipeline.yaml": "shots: film-shot-auto\n", [own]: "# none\n" };
    const reset = () => { put(own, "pipeline: film-shot\n"); rmSync(at("f/pipeline.yaml"), { force: true }); };
    for (const alone of Object.entries(both)) {
      reset();
      await as("agent", Object.fromEntries([alone]));
    }
    reset();
    await expect(as("agent", both)).rejects.toMatchObject({ code: "operator", message: expect.stringMatching(says) });
    expect([readFileSync(at(own), "utf-8"), existsSync(at("f/pipeline.yaml"))]).toEqual(["pipeline: film-shot\n", false]);
    await as("human", both);
    for (const file of [own, "f/pipeline.yaml"]) rmSync(at(file));
  });

  it.each<[string, (made: string, to: string) => void]>([
    ["put", (made, to) => putMade(made, to)], ["moved", (made, to) => moveFolder(made, to, ["top.yaml", "base.yaml"])],
  ])("a folder that is %s is asked of with all its files together: each alone would do, and both ask a person less", async (_how, go) => {
    const as = (by: "agent" | "human", work: () => void) => askedThrough({ by, entry: "a test" }, () => inOneGo(root, work));
    const of = (id: string, review: string, base = "") => `pipeline:\n  id: ${id}\n  version: "1.0.0"\n${base}  stages:\n    - { id: ${base === "" ? "media" : "more"}, name: Takes, type: editorial, outputs: [{ contract: takes.md, version: "1.0.0" }], gates: { autopilot: true, review: ${review}, retry_on_failure: 0 }, depends_on: [${base === "" ? "" : "media"}] }\n`;
    const files = { "top.yaml": of("top", "none", '  extends: { pipeline: base, version: "1.0.0" }\n'), "base.yaml": of("base", "none") };
    put("pipelines/top.yaml", of("top", "human"));
    put("pipelines/base.yaml", of("base", "human"));
    put(`${SHOT}/pipeline.yaml`, "pipeline: top\n");
    const make = (names: readonly (keyof typeof files)[]) => { rmSync(at("made/both"), { recursive: true, force: true }); for (const name of names) put(`made/both/${name}`, files[name]); };
    for (const alone of ["top.yaml", "base.yaml"] as const) {
      make([alone]);
      await as("agent", () => go(at("made/both"), at("f/pipelines")));
      rmSync(at("f/pipelines"), { recursive: true });
    }
    make(["top.yaml", "base.yaml"]);
    await expect(as("agent", () => go(at("made/both"), at("f/pipelines")))).rejects.toMatchObject({ code: "operator", message: expect.stringMatching(says) });
    expect([existsSync(at("f/pipelines")), existsSync(at("made/both/top.yaml"))]).toEqual([false, true]);
    await as("human", () => go(at("made/both"), at("f/pipelines")));
    for (const gone of ["f/pipelines", "pipelines", `${SHOT}/pipeline.yaml`]) rmSync(at(gone), { recursive: true });
  });

  it("a declaration, or a folder of manifests, taken away", async () => {
    const as = (by: "agent" | "human", work: () => void) => askedThrough({ by, entry: "a test" }, () => inOneGo(root, work));
    put(`${SHOT}/pipeline.yaml`, "pipeline: film-shot-directed\n");
    await expect(as("agent", () => takeAway(at(SHOT, "pipeline.yaml")))).rejects.toMatchObject({ message: expect.stringMatching(says) });
    await as("human", () => takeAway(at(SHOT, "pipeline.yaml")));
    put(`${SHOT}/pipeline.yaml`, "pipeline: mine\n");
    put("f/pipelines/mine.yaml", LAX.replace("id: film-shot", "id: mine").replace("review: none", "review: human"));
    await expect(as("agent", () => takeFolder(at("f/pipelines")))).rejects.toMatchObject({ message: expect.stringMatching(says) });
    rmSync(at(SHOT, "pipeline.yaml"));
    rmSync(at("f/pipelines"), { recursive: true });
  });

  it("through a unit's history, where one is under way and not where none is", async () => {
    const into = (shot: string, content: string) => putInUnit(root, at("f/scenes/010/shots", shot), [{ path: at("f/scenes/010/shots", shot, "pipeline.yaml"), content }]);
    await expect(into("a", AUTO)).rejects.toThrow(says);
    await into("a", "pipeline: film-shot-directed\n");
    await into("b", AUTO);
    expect(readFileSync(at("f/scenes/010/shots/b/pipeline.yaml"), "utf-8")).toBe(AUTO);
  });
});
