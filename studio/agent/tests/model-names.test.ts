// A model is named where it is declared, and nowhere else (ADR-0091).
//
// Code that names a model (an id, or the model's name in a sentence) has to
// be found and changed when a model comes or goes: that is what profiles are
// to end. What names one today is the debt, by file and count, in
// fixtures/model-names-debt.json. It only goes down: a file that names one
// more fails here, and so does one that names fewer until its count is
// lowered. Read in strings, in every workspace's code; comments and the names
// of constants are not counted, nor are the skills, which are prose.

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { listModels } from "../src/model-profiles.js";
import debt from "./fixtures/model-names-debt.json" with { type: "json" };

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** How each model is called. A new model's profile is recognised by one of these, or the first test fails: add its name. */
const NAMES = new RegExp([
  "flux", "nano.?banana", "minimax", "\\bwan\\b", "\\bwan[-_ ]?2", "tripo", "hyper3d", "meshy", "hunyuan", "ace.?step", "z.image.turbo",
  "qwen", "demucs", "gpt-(?:image|\\d)[\\w.-]*", "eleven_\\w+", "forced-alignment",
  "images2PosedRGBD", "posedImages2Splats", "splats2Mesh", "atlasGenerate", "atlasTextToImage",
].join("|"), "gi");
/** One is a heading's tag too, when it is not in capitals. */
const H3 = /\bH3\b/g;
const countOf = (text: string): number => (text.match(NAMES)?.length ?? 0) + (text.match(H3)?.length ?? 0);

/** Where models are declared: naming them is what these are for. */
const DECLARATIONS = [
  "packages/fal-media/src/profiles.ts",
  "packages/elevenlabs/src/profiles.ts",
  "packages/elevenlabs/src/model-profiles.ts",
  "packages/codex-image/src/model-profiles.ts",
  "packages/comfyui-speech/src/model-profiles.ts",
  // The client of one provider's tasks, whose names are its API's.
  "packages/worldlabs-atlas/src/",
];

const SKIPPED = new Set(["node_modules", "dist", "build", "test", "tests", "__tests__", ".svelte-kit", "bindings", "fixtures", "docs"]);

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) { if (!SKIPPED.has(entry.name)) yield* sources(path); }
    else if (/\.(ts|tsx|mts|mjs|js|svelte)$/.test(entry.name) && !/\.d\.m?ts$/.test(entry.name)) yield path;
  }
}

/** How many times the strings of a source name a model. */
function named(path: string, source: string): number {
  // A component's script and markup are not one program: what is in its quotes is not told apart, so all of it is read.
  if (path.endsWith(".svelte")) return countOf(source.replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gm, ""));
  let count = 0;
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) count += countOf(node.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false, path.endsWith(".tsx") ? ts.ScriptKind.TSX : undefined));
  return count;
}

function inventory(): Record<string, number> {
  const found: Record<string, number> = {};
  for (const top of ["packages", "studio", "integrations"]) {
    for (const file of sources(join(ROOT, top))) {
      const path = relative(ROOT, file).split(sep).join("/");
      if (DECLARATIONS.some((declared) => path === declared || (declared.endsWith("/") && path.startsWith(declared)))) continue;
      const count = named(path, readFileSync(file, "utf-8"));
      if (count > 0) found[path] = count;
    }
  }
  return Object.fromEntries(Object.entries(found).sort(([a], [b]) => a.localeCompare(b, "en")));
}

describe("a model is named where it is declared", () => {
  it("and every model there is can be recognised by name", () => {
    const unknown = listModels("/nowhere").models.filter((m) => `${m.id} ${m.runs.name} ${m.description ?? ""}`.match(NAMES) === null);
    expect(unknown.map((m) => m.id), "add how these are called to NAMES").toEqual([]);
  });

  it("reads strings, not comments, imports or the names of constants", () => {
    expect(named("a.ts", 'const M = "fal-ai/flux/dev"; const t = `with FLUX ${M} and Meshy`;')).toBe(3);
    expect(named("a.svelte", '<h3>Flux</h3><!-- Meshy --><p>MiniMax H3</p>')).toBe(3);
    expect(named("a.ts", '// flux\nimport { FLUX } from "./flux.js";\n/** Meshy */ const a = FLUX_SIZES.length;')).toBe(0);
  });

  it("but for the debt, which only goes down", () => {
    expect(inventory(), "a model named outside its declaration: take it from its profile (listModels). If a count went down, lower it in tests/fixtures/model-names-debt.json").toEqual(debt);
  });
});
