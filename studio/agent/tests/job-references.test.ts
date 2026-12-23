// A job is held to the files it will read, once its names have become files
// (ADR-0095). Through the tool itself, for each kind of declaration and each
// way of naming a picture. No shell runs: the one given here only says that
// it was asked, which is where a job would have started.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { load as loadYaml } from "js-yaml";
import { parseJob } from "@av/jobs";
import { referenceRecordPath } from "@studio/contracts/src/research.mjs";
import { UNRESOLVED } from "../src/job-references.js";
import { registerJobTools, setJobDeps, STUDIO_JOBS_DIR } from "../src/job-tools.js";
import { refusingReferences } from "../src/reference-door.js";

const EPISODE = { channel: "lessons", series: "physics", episode: "tides" };
const DIR = "lessons/series/physics/episodes/tides";
const STILL = Buffer.from("a frame of somebody's film");
let root: string;
let started: number;
const before = process.env.AVG_LIBRARY_ROOT;

const put = (path: string, content: string | Buffer): void => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
};
const record = (level: string): void => {
  put(`${level}/references/x1.png`, STILL);
  put(`${level}/${referenceRecordPath("x1")}`, JSON.stringify({
    apiVersion: "studio.video/v1alpha1", kind: "ReferencePicture", id: "x1", use: "reference-only", useSetBy: "human",
    file: { path: "references/x1.png", hash: `sha256:${createHash("sha256").update(STILL).digest("hex")}`, bytes: STILL.length, mime: "image/png", width: 2, height: 2 },
    from: { kind: "film", title: "A made-up film" }, addedAt: "2026-01-10T10:00:00Z", addedBy: "human",
  }));
};

/** Declarations by what they read: one thing the call names, all that is under it, a fixed folder, the whole unit, a thing they do not declare, nothing. */
const job = (name: string, inputs: string[], { command = "make {{still}} {{out}}/made.mp4", params = "  still: { type: string }", final = "" } = {}): void =>
  put(`lessons/kits/film/jobs/${name}.job.yaml`, `name: ${name}\nrole: heavy-cpu\nparams:\n${params}\ninputs: ${JSON.stringify(inputs)}\ncommand: ${JSON.stringify(command)}\noutputs: ["*.mp4"]\n${final}`);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "job-references-"));
  process.env.AVG_LIBRARY_ROOT = root;
  started = 0;
  setJobDeps({ localExec: async () => { started += 1; return { code: 1, stdout: "", stderr: "no test runs a job" }; }, studioJobsDir: STUDIO_JOBS_DIR });
  put(`${DIR}/episode.yaml`, "title: Tides\n");
  record(DIR);
  put(`${DIR}/clean/a.png`, "mine");
  job("one", ["{{still}}"]);
  job("under", ["{{still}}/**"]);
  job("fixed", ["references/**", "clean/**"]);
  job("all", ["**"]);
  job("undeclared", ["clean/**"]);
  job("nothing", [], { params: "  size: { type: integer, default: 2 }", command: "make {{size}} {{out}}/made.mp4" });
});
afterEach(() => {
  setJobDeps();
  rmSync(root, { recursive: true, force: true });
  if (before === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = before;
});

/** What a call answers, and whether anything of it started. */
async function run(name: string, params: Record<string, string | number>, { at = "dir", ...unit }: { at?: "dir" | "top"; dir?: string; outputDir?: string } = {}, more: Record<string, unknown> = {}): Promise<{ said: string; started: number }> {
  let tool: { execute(...args: unknown[]): Promise<{ content: { text: string }[] }> } | undefined;
  registerJobTools(refusingReferences({ registerTool: (one: never) => { tool = one; } }) as never);
  started = 0;
  const call = { job: name, executor: "local", approvedLocalShell: true, wait: true, ...(at === "top" ? EPISODE : { channel: "lessons" }), units: [{ id: "a", ...(at === "dir" ? { dir: DIR } : {}), ...unit, params }], ...more };
  const said = await tool!.execute("1", call, undefined, undefined).then((answer) => answer.content[0]!.text, (error: Error) => error.message);
  return { said, started };
}
const REFUSED = /x1\.png.*is kept as a reference only|copy1?\.png.*is kept as a reference only|link\.png.*is kept as a reference only/s;

/** Each way of naming a picture: what is put in the folder besides, and the text; `among`, with ordinary files that the same text names. */
const NAMED: Record<string, { text: string; under?: string; put?(dir: string, among: boolean): void }> = {
  file: { text: "references/x1.png", under: "references" },
  "a folder in one word": { text: "references", under: "references" },
  "a folder with a slash in it": { text: "in/deep", under: "in/deep", put: (dir) => put(`${dir}/in/deep/copy.png`, STILL) },
  "a glob": { text: "references/*.png", under: "references" },
  "a glob of folders": { text: "ref*/x?.png", under: "references" },
  "braces": { text: "{clean,references}/{a,x1}.png", under: "{clean,references}" },
  "folders at any depth": { text: "**/x1.png", under: "**" },
  "a numbered name": { text: "refs/copy%d.png", under: "refs", put: (dir) => { put(`${dir}/refs/copy%d.png`, "a name"); put(`${dir}/refs/copy1.png`, STILL); } },
  "a list of files": { text: "lists/list.txt", under: "lists", put: (dir, among) => put(`${dir}/lists/list.txt`, `${among ? "file '../clean/a.png'\n" : ""}file '${root}/${DIR}/references/x1.png'\n`) },
  "a link": { text: "links/link.png", under: "links", put: (dir, among) => { if (among) return; mkdirSync(join(root, dir, "links"), { recursive: true }); symlinkSync(join(root, DIR, "references/x1.png"), join(root, dir, "links/link.png")); } },
};

describe("a job's files, tried before it starts", () => {
  it("refuses a folder named in one word, and a glob: each made a video", async () => {
    for (const [name, still, at] of [["under", "references", "dir"], ["one", "references/*.png", "dir"], ["one", "references/*.png", "top"]] as const) {
      const { said, started } = await run(name, { still }, { at });
      expect(said, still).toMatch(REFUSED);
      expect(started).toBe(0);
    }
  });

  for (const [way, named] of Object.entries(NAMED)) {
    it(`refuses one named by ${way}, alone and among ordinary files, whatever the declaration, wherever the unit is named`, async () => {
      for (const among of [false, true]) {
        named.put?.(DIR, among);
        if (among) for (const folder of ["references", "refs", "links", "lists", "in/deep"]) put(`${DIR}/${folder}/ordinary1.png`, "mine");
        for (const at of ["dir", "top"] as const) {
          for (const [name, still] of [["one", named.text], ["under", named.under], ["all", "clean"], ["fixed", named.text], ["undeclared", named.text]] as const) {
            if (still === undefined) continue;
            // A folder is no file of a job that asks for one: nothing of it would be read.
            const { said, started } = await run(name, { still }, { at });
            expect(started, `${name} ${still} ${at}`).toBe(0);
            if (name === "one" && /^(references|in\/deep)$/.test(still)) expect(said).toMatch(/is not in|reference only/);
            else expect(said, `${name} ${still} ${at}`).toMatch(name === "undeclared" ? /reference only|references only/ : REFUSED);
          }
        }
      }
    });
  }

  it("starts one that reads ordinary files beside a reference, however they are named", async () => {
    put(`${DIR}/lists/list.txt`, "file '../clean/a.png'\n");
    for (const [name, still] of [["one", "clean/a.png"], ["one", "clean/*.png"], ["one", "{clean,none}/a.png"], ["one", "lists/list.txt"], ["under", "clean"]] as const) {
      for (const at of ["dir", "top"] as const) expect((await run(name, { still }, { at })).started, `${name} ${still}`).toBeGreaterThan(0);
    }
  });

  it("refuses here a job that says no file it reads, or takes a text that is none of its inputs, while the project keeps a reference; not elsewhere", async () => {
    for (const [name, params, why] of [["undeclared", { still: "a title" }, /still/], ["undeclared", { still: "clean" }, /still/], ["nothing", {}, /declares no inputs/]] as const) {
      const { said, started } = await run(name, params);
      expect(started, name).toBe(0);
      expect(said).toMatch(why);
      expect(said).toContain(UNRESOLVED);
      expect(said).toMatch(/put (it|a text) in a file of the unit and name that file in the declaration's `inputs`/);
    }
    // A text in an input that is only left out is no input; one that names a second place beside it is not only that input.
    job("skips", ["clean/**", "!{{still}}"]);
    expect((await run("skips", { still: "clean/b.png" })).said).toContain(UNRESOLVED);
    expect((await run("one", { still: "{clean/a.png,/elsewhere/a.png}" })).said).toContain(UNRESOLVED);
    // With no reference kept in the project there is nothing to hold.
    rmSync(join(root, DIR, "references"), { recursive: true });
    for (const [name, params] of [["undeclared", { still: "a title" }], ["nothing", {}]] as const) expect((await run(name, params)).started, name).toBeGreaterThan(0);
  });

  it("holds the final step, which runs here whatever the executor, to its texts and to the folder it lands in", async () => {
    job("titled", ["clean/**"], { final: 'final: { command: "finish {{still}} {{final}}" }\n' });
    job("lands", ["{{still}}"], { final: 'final: { command: "finish {{output}} {{final}}" }\n' });
    expect((await run("titled", { still: "a title" })).said).toContain(UNRESOLVED);
    put(`${DIR}/made/copy.png`, STILL);
    expect((await run("lands", { still: "clean/a.png" }, { outputDir: `${DIR}/made` })).said).toMatch(REFUSED);
    expect((await run("lands", { still: "clean/a.png" })).started).toBeGreaterThan(0);
  });

  it("looks at the kit's files, at a copy, and at a reference of another project reached through a link", async () => {
    put("lessons/kits/film/tools/x.png", STILL);
    job("kit", ["{{still}}"]);
    put("lessons/kits/film/jobs/kit.job.yaml", `${readFileSync(join(root, "lessons/kits/film/jobs/kit.job.yaml"), "utf-8")}kitRoot: ".."\ninstall: { kit: ["tools/*"] }\n`);
    expect((await run("kit", { still: "clean/a.png" })).said).toMatch(/x\.png.*reference only/);
    put("other/references/none.txt", "");
    record("other");
    rmSync(join(root, DIR, "references"), { recursive: true });
    mkdirSync(join(root, DIR, "links"));
    symlinkSync(join(root, "other/references/x1.png"), join(root, DIR, "links/link.png"));
    expect((await run("under", { still: "links" })).said).toMatch(REFUSED);
  });

  it("says the same when only the plan is asked, and holds each declaration the studio ships", async () => {
    expect((await run("under", { still: "references" }, {}, { action: "plan" })).said).toMatch(REFUSED);
    const shipped = [STUDIO_JOBS_DIR, join(STUDIO_JOBS_DIR, "examples")].flatMap((dir) => readdirSync(dir).filter((name) => name.endsWith(".job.yaml")).map((name) => join(dir, name)));
    expect(shipped.length).toBeGreaterThan(2);
    for (const file of shipped) {
      const { name, params, inputs } = parseJob(loadYaml(readFileSync(file, "utf-8")), file);
      // Every text one takes is one of its inputs, so none is refused for what it does not declare.
      for (const [param, { type }] of Object.entries(params)) if (type === "string") expect(inputs, `${name} ${param}`).toContain(`{{${param}}}`);
      expect(inputs.length, name).toBeGreaterThan(0);
    }
    expect((await run("liveportrait-video", { source: "references/*.png", driving: "clean/a.png" })).said).toMatch(REFUSED);
  });

  it("starts in an episode of 21,000 frames, its folder named or its frames", async () => {
    mkdirSync(join(root, DIR, "frames"), { recursive: true });
    for (let at = 0; at < 21_000; at += 1) writeFileSync(join(root, DIR, "frames", `${at}.png`), "x");
    for (const at of ["dir", "top"] as const) {
      expect((await run("one", { still: "clean/a.png" }, { at })).started).toBeGreaterThan(0);
    }
    expect((await run("under", { still: "frames/" })).said).toMatch(/must be a relative path|names an input/);
    expect((await run("one", { still: "frames/*.png" })).started).toBeGreaterThan(0);
    expect((await run("under", { still: "frames" })).started).toBeGreaterThan(0);
    writeFileSync(join(root, DIR, "frames", "20999.png"), STILL);
    expect((await run("under", { still: "frames" })).said).toMatch(/20999\.png.*reference only/);
  }, 60_000);
});
