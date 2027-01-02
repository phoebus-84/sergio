// No tool of the engine writes a settings.yaml that says something (ADR-0115):
// what it may say, a budget among it, is a person's. The sources that the
// tools' code reaches are walked, from the extension that registers every one,
// and each that names the file in its code is here with what it does with it; and
// the tools that make a unit make it one that sets nothing.

import { expect, it } from "vitest";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { registerFilmTools } from "../src/film-tools.js";
import { stepPerCall } from "../src/run-context.js";
import { registerWorkspaceTools } from "../src/workspace-tools.js";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url)).split(sep).join("/");

/** Each source that names the file, and why. */
const NAMES: Record<string, string> = {
  "studio/agent/src/archive-tools.ts": "reads which licences a unit takes",
  "studio/agent/src/capability-tools.ts": "tells the agent of the operator's sheet.approval, in a description",
  "studio/agent/src/executors.ts": "reads where a job runs",
  "studio/agent/src/film-tools.ts": "tells the agent of agent.mode, in a description",
  "studio/agent/src/workspace-authoring.ts": "makes a channel's and a series', of a comment alone (below)",
  "studio/contracts/src/agent-mode.mjs": "reads the mode",
  "studio/contracts/src/budget.mjs": "reads the budget",
  "studio/contracts/src/doors.mjs": "says whose it is",
  "studio/contracts/src/file-history.mjs": "asks whose its budget is to change",
  "studio/contracts/src/guarded-names.mjs": "says whose it is",
  "studio/contracts/src/guarded-write.mjs": "tells one that says nothing",
  "studio/contracts/src/held-files.mjs": "says how long one may be, and reads it for the others",
  "studio/contracts/src/sheet-reviews.mjs": "reads who approves a sheet",
  "studio/contracts/src/who-decides.mjs": "says whether a change is of who decides",
  "studio/episode/src/render-provenance.ts": "tells of agent.mode, in a refusal",
  "studio/episode/src/sheet-review.ts": "tells of sheet.approval, in a refusal",
  "studio/film/src/authoring.ts": "makes a film's, of comments alone (below)",
  "studio/film/src/cut-record.ts": "tells of agent.mode, in a record",
};

/** Every source of the studio's and of the integrations' that the extension reaches by its imports, built packages by their sources. */
function reached(): Map<string, string> {
  const found = new Map<string, string>();
  const paths = Object.fromEntries(["episode", "film", "cast", "style", "series", "runtime"].map((name) => [`@studio/${name}`, [`${ROOT}studio/${name}/src/index.ts`]]));
  const options: ts.CompilerOptions = { module: ts.ModuleKind.NodeNext, moduleResolution: ts.ModuleResolutionKind.NodeNext, allowJs: true, allowImportingTsExtensions: true, noEmit: true, baseUrl: ROOT, paths };
  const visit = (file: string) => {
    const at = ts.sys.realpath!(file).split(sep).join("/").replace(/\.d\.mts$/, ".mjs");
    const name = at.startsWith(ROOT) ? at.slice(ROOT.length) : "";
    if (!/^(studio|integrations)\//.test(name) || name.includes("node_modules") || name.includes("/dist/") || found.has(name)) return;
    const text = readFileSync(at, "utf-8");
    found.set(name, text);
    for (const { fileName } of ts.preProcessFile(text, true, true).importedFiles) {
      const to = ts.resolveModuleName(fileName, at, options, ts.sys).resolvedModule?.resolvedFileName;
      if (to) visit(to);
    }
  };
  visit(`${ROOT}studio/agent/extensions/index.ts`);
  return found;
}

/** Whether a source names the file in its code: comments aside. */
function names(file: string, text: string): boolean {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".mjs") ? ts.ScriptKind.JS : ts.ScriptKind.TS);
  let said = false;
  const walk = (node: ts.Node): void => {
    if ((ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) && /settings\.ya?ml/i.test(node.text)) said = true;
    ts.forEachChild(node, walk);
  };
  walk(source);
  return said;
}

it("every source of a tool that names a settings.yaml is known, and what it does with it", () => {
  const sources = reached();
  // The walk reaches the tools: what registers them, a package they stand on, an integration.
  for (const file of ["studio/agent/src/capability-tools.ts", "studio/agent/src/job-tools.ts", "studio/film/src/authoring.ts", "studio/contracts/src/budget.mjs", "integrations/wan/src/index.ts"]) expect([...sources.keys()]).toContain(file);
  expect([...sources].filter(([file, text]) => names(file, text)).map(([file]) => file).sort()).toEqual(Object.keys(NAMES).sort());
}, 60_000);

/** Each source of a tool that has a folder moved or taken away, or a file by the history, and which: none a unit's, which guarded-write.mjs refuses the agent (ADR-0115). */
const MOVERS: Record<string, string> = {
  "studio/agent/src/place-jobs.ts": "takeFolder×2: that of the jobs of a place's sets, and that of a film's set in which they were, where nothing is in it (ADR-0137, ADR-0138)",
  "studio/agent/src/release-tools.ts": "takeFolder×2: a release of a character that was put there and is not on record",
  "studio/cast/src/kept.ts": "takeFolder: a character's, where nothing is in it nor in any folder of it",
  "studio/contracts/src/unit-outputs.mjs": "deleteFile: a file that a step no longer makes, in its unit",
  "studio/episode/src/references.ts": "takeFolder: a unit's copy of its references",
  "studio/episode/src/version-compare.ts": "moveFolder: a comparison, in the unit's cache",
  "studio/style/src/apply.ts": "moveFolder: a level's style, to its history",
};

it("every source of a tool that moves or takes away a folder is known, and none does a unit's, or its settings", () => {
  const found: Record<string, string> = {};
  for (const [file, text] of reached()) {
    const calls = new Map<string, number>();
    const walk = (node: ts.Node): void => {
      const by = ts.isCallExpression(node) ? node.expression.getText().split(".").at(-1)! : "";
      if (/^(takeFolder|moveFolder|moveFile|deleteFile)$/.test(by)) calls.set(by, (calls.get(by) ?? 0) + 1);
      ts.forEachChild(node, walk);
    };
    walk(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".mjs") ? ts.ScriptKind.JS : ts.ScriptKind.TS));
    if (calls.size > 0) found[file] = [...calls].map(([name, n]) => (n > 1 ? `${name}×${n}` : name)).join(" ");
  }
  expect(found).toEqual(Object.fromEntries(Object.entries(MOVERS).map(([file, what]) => [file, what.split(":")[0]])));
}, 60_000);

it("the tools that make a unit make it settings that say nothing", async () => {
  const root = mkdtempSync(join(tmpdir(), "settings-writers-"));
  const saved = process.env.AVG_LIBRARY_ROOT;
  process.env.AVG_LIBRARY_ROOT = root;
  try {
    const tools = new Map<string, { execute: (...asked: unknown[]) => Promise<{ content: { text: string }[]; isError?: boolean }> }>();
    for (const register of [registerFilmTools, registerWorkspaceTools]) register(stepPerCall({ registerTool: (tool: { name: string }) => tools.set(tool.name, tool as never) }, () => root) as never);
    for (const [tool, params] of [
      ["pva_create_channel", { slug: "harbour", title: "H", description: "x" }],
      ["pva_create_series", { channel: "harbour", slug: "boats", title: "B", description: "x" }],
      ["pva_create_episode", { channel: "harbour", series: "boats", slug: "one", title: "O", description: "x" }],
      ["pva_create_film", { slug: "tide", title: "T" }],
      ["pva_create_scene", { film: "tide", slug: "storm", title: "S", sequence: "one" }],
      ["pva_create_shot", { film: "tide", scene: "storm", slug: "sea", title: "S", source: "stock" }],
    ] as const) {
      const made = await tools.get(tool)!.execute("1", params, undefined, undefined, {});
      expect(made.isError, `${tool}: ${made.content[0]!.text}`).toBeFalsy();
    }
    const settings = readdirSync(root, { recursive: true, encoding: "utf-8" }).filter((name) => name.endsWith("settings.yaml")).sort();
    expect(settings.map((name) => name.split(sep).join("/"))).toEqual(["harbour/series/boats/settings.yaml", "harbour/settings.yaml", "tide/settings.yaml"]);
    for (const name of settings) expect(readFileSync(join(root, name), "utf-8").split("\n").every((line) => /^\s*(#.*)?$/.test(line)), name).toBe(true);
  } finally {
    if (saved === undefined) delete process.env.AVG_LIBRARY_ROOT; else process.env.AVG_LIBRARY_ROOT = saved;
    rmSync(root, { recursive: true, force: true });
  }
});

/** Each source of a tool that changes several files of a unit as one step, and which: each asks who decides of them all at once (ADR-0136, ADR-0141). */
const STEPS: Record<string, string> = {
  "studio/agent/src/capability-tools.ts": "putKept: the first of several results of a run, under the asset's name",
  "studio/agent/src/choose-tools.ts": "chooseResult: a result put back as its asset's",
  "studio/contracts/src/generation-results.mjs": "changeTogether×2: what chooseResult and undoStep put back",
  "studio/contracts/src/unit-outputs.mjs": "changeOutputs changeTogether: what putKept puts, and what changeOutputs does",
  "studio/episode/src/take-register.ts": "changeOutputs: the takes, and a take's files",
};
it("every source of a tool that changes several files as one step is known, and what it changes", () => {
  const found: Record<string, string> = {};
  for (const [file, text] of reached()) {
    const calls = new Map<string, number>();
    const walk = (node: ts.Node): void => {
      const by = ts.isCallExpression(node) ? node.expression.getText().split(".").at(-1)! : "";
      if (/^(changeTogether|changeOutputs|putKept|chooseResult|undoStep|finishStep)$/.test(by)) calls.set(by, (calls.get(by) ?? 0) + 1);
      ts.forEachChild(node, walk);
    };
    walk(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith(".mjs") ? ts.ScriptKind.JS : ts.ScriptKind.TS));
    if (calls.size > 0) found[file] = [...calls].map(([name, n]) => (n > 1 ? `${name}×${n}` : name)).join(" ");
  }
  // By the name they have: none is called by another.
  expect([...reached()].filter(([, text]) => /\b(?:changeTogether|changeOutputs|putKept|chooseResult|undoStep|finishStep)\s+as\s+(?!finish\b)\w/.test(text)).map(([file]) => file)).toEqual([]);
  expect(found).toEqual(Object.fromEntries(Object.entries(STEPS).map(([file, what]) => [file, what.split(":")[0]])));
}, 60_000);
