// A model is named where it is declared, and nowhere else (ADR-0091).
//
// Code that names a model (an id, or the model's name in a sentence) has to
// be found and changed when a model comes or goes: that is what profiles are
// to end. What names one today is the debt, by file, by what it says and how
// many times, in fixtures/model-names-debt.json. It only goes down: a name
// that is new in a file fails here, one put in another's place too, and one
// taken away until the debt says so. Read in the strings of every workspace,
// of tools/ and bin/, in TypeScript, JavaScript, Svelte and Python (whose
// docstrings are strings); comments and the names of constants are not read,
// nor are data files, nor the skills, which are prose. An id is known by the
// names below or by its shape: a new one of neither is not seen.

import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import type { Integration } from "@av/integration";
import { INTEGRATIONS } from "../src/integrations.generated.js";
import { gatherModels } from "../src/model-list.js";
import known from "@studio/pipelines/lint/model-names.json" with { type: "json" };
import debt from "./fixtures/model-names-debt.json" with { type: "json" };

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

/** How each model is called. A new model's profile is recognised by one of these, or the first test fails: add its name, in @studio/pipelines, whose lint holds the stages to it too. */
const NAMES = known.names;
/** Models nobody declares here (named, they are known at once), and the shape of an id at fal: under its own name, or <owner>/…/<this>-to-<that>. */
const MODEL = new RegExp([...NAMES, ...known.others, ...known.shapes].join("|"), "i");
/** A heading's tag too, when it is not in capitals. */
const H3 = /\bH3\b/;

const PHRASE = /nano banana|ace step|z image turbo|stable diffusion|\bwan 2[\d.]*/i;

/** Whether a source can name one at all, comments and code included: most cannot, and are not parsed. The letter of an escape (\n) is not a word's. */
function mayName(source: string): boolean {
  const text = source.replace(/\\[a-z]/gi, " ");
  return MODEL.test(text) || H3.test(text) || PHRASE.test(text);
}

/** What a text names: each word of it that is, or holds, a model's name, whole, so that one id is not taken for another. */
function namesIn(text: string): string[] {
  // The voice's worker is called after its model: its own name is not a model's.
  const words = [...text.matchAll(/[\w@][\w./@:-]*/g)].map((m) => m[0].replace(/[.:/-]+$/, "")).filter((word) => !/qwen[-_]?tts[-_]?worker/i.test(word) && (MODEL.test(word) || H3.test(word)));
  // A name of two words is none of them alone.
  const phrases = [...text.matchAll(new RegExp(PHRASE, "gi"))].map((m) => m[0]).filter((phrase) => !phrase.split(" ").some((word) => MODEL.test(word)));
  return [...words, ...phrases];
}

/** The strings of a Python source, its docstrings among them, without its comments. */
function pythonStrings(source: string): string {
  const out: string[] = [];
  for (const m of source.matchAll(/#.*|("""|\'\'\')([\s\S]*?)\1|"((?:\\.|[^"\\\n])*)"|'((?:\\.|[^'\\\n])*)'/g)) out.push(m[2] ?? m[3] ?? m[4] ?? "");
  return out.join("\n");
}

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

/**
 * How an integration's own models are called: its tool is one model's and named
 * after it (ADR-0074), and goes when the model goes. Any other model it names is
 * found, as anywhere: in a sentence, in a record, in an id.
 */
const OWN = new Map((INTEGRATIONS as readonly Integration[]).map(({ id, tools }): [string, (name: string) => boolean] => {
  const models = tools.flatMap((tool) => { const price = tool.modelRoles ? tool.price?.({}) : null; return price ? [`${price.provider}:${price.model}`] : []; })
    .flatMap((model) => gatherModels("/nowhere").models.filter((one) => one.id === model));
  const called = NAMES.filter((name) => models.some((m) => new RegExp(name, "i").test(`${m.id} ${m.runs.name}`)));
  const ids = models.flatMap((m) => [m.id, m.id.replace(/^\w+:/, ""), m.runs.name]);
  const shaped = new RegExp(known.shapes.join("|"), "i");
  return [id, (name) => (shaped.test(name) ? ids.includes(name) : called.length > 0 && new RegExp(called.join("|"), "i").test(name))];
}));

const SKIPPED = new Set(["node_modules", "dist", "build", "test", "tests", "__tests__", ".svelte-kit", ".venv", "bindings", "fixtures", "docs"]);

function* sources(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) { if (!SKIPPED.has(entry.name)) yield* sources(path); }
    else if (/\.(ts|tsx|mts|mjs|js|svelte|py)$/.test(entry.name) && !/\.d\.m?ts$/.test(entry.name)) yield path;
    else if (entry.isFile() && dir === join(ROOT, "bin")) yield path;
  }
}

/** Every name of a model in the strings of a source, as it is written. */
function named(path: string, source: string): string[] {
  if (!mayName(source)) return [];
  if (path.endsWith(".py")) return namesIn(pythonStrings(source));
  // A component's script and markup are not one program: what is in its quotes is not told apart, so all of it is read.
  if (path.endsWith(".svelte")) return namesIn(source.replace(/<!--[\s\S]*?-->|\/\*[\s\S]*?\*\/|(?<!:)\/\/.*$/gm, ""));
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) found.push(...namesIn(node.text));
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(path, source, ts.ScriptTarget.Latest, false, path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS));
  return found;
}

type Debt = Record<string, Record<string, number>>;
const sorted = <T>(record: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : 1)));
const tally = (names: readonly string[]): Record<string, number> => {
  const counts = new Map<string, number>();
  for (const name of names) counts.set(name, (counts.get(name) ?? 0) + 1);
  return sorted(Object.fromEntries(counts));
};

function inventory(): Debt {
  const found: Debt = {};
  for (const top of ["packages", "studio", "integrations", "tools", "bin"]) {
    for (const file of sources(join(ROOT, top))) {
      const path = relative(ROOT, file).split(sep).join("/");
      if (DECLARATIONS.some((declared) => path === declared || (declared.endsWith("/") && path.startsWith(declared)))) continue;
      const own = OWN.get(/^integrations\/([^/]+)\//.exec(path)?.[1] ?? "");
      const names = named(path, readFileSync(file, "utf-8")).filter((name) => !own?.(name));
      if (names.length > 0) found[path] = tally(names);
    }
  }
  return sorted(found);
}

describe("a model is named where it is declared", () => {
  it("and every model there is can be recognised by name", () => {
    const named = new RegExp(NAMES.join("|"), "i");
    const unknown = gatherModels("/nowhere").models.filter((m) => !named.test(`${m.id} ${m.runs.name} ${m.description ?? ""}`));
    expect(unknown.map((m) => m.id), "add how these are called to NAMES").toEqual([]);
  });

  it("reads strings, not comments, imports or the names of constants", () => {
    expect(named("a.ts", 'const M = "fal-ai/flux/dev"; const t = `with FLUX ${M} and Meshy`;')).toEqual(["fal-ai/flux/dev", "FLUX", "Meshy"]);
    expect(named("a.ts", 'const t = "one\\nVeo 3";')).toEqual(["Veo"]);
    expect(named("a.ts", '// flux\nimport { FLUX } from "./flux.js";\n/** Meshy */ const a = FLUX_SIZES.length;')).toEqual([]);
    expect(named("a.svelte", "<h3>Flux</h3><!-- Meshy --><p>MiniMax H3</p>")).toEqual(["Flux", "MiniMax", "H3"]);
    expect(named("a.py", 'M = "Qwen/x"  # meshy\nT = \'\'\'a "flux" one\'\'\'\nQWEN = 1')).toEqual(["Qwen/x", "flux"]);
  });

  it("tells one id from another, and knows an id nobody declared", () => {
    const of = (id: string) => tally(named("a.ts", `const M = "${id}";`));
    expect(of("fal-ai/flux/dev")).not.toEqual(of("fal-ai/nano-banana-pro"));
    expect(of("fal-ai/flux/dev")).not.toEqual(of("fal-ai/flux/dev2"));
    for (const id of ["fal-ai/somebody-new", "someone/new-one/text-to-video", "gpt-9", "veo-9", "eleven_v9"]) expect(of(id)).toEqual({ [id]: 1 });
  });

  it("in an integration, its own model alone", () => {
    const of = (id: string, text: string) => named("a.ts", `const t = ${JSON.stringify(text)};`).filter((name) => !OWN.get(id)!(name));
    expect(of("wan", "Animate it with Wan 2.2 A14B turbo in assets/video/wan")).toEqual([]);
    expect(of("wan", "Wan 2.2, cheaper than MiniMax H3")).toEqual(["MiniMax", "H3"]);
    expect(of("wan", "fal-ai/wan/another")).toEqual(["fal-ai/wan/another"]);
    expect(of("graphics", "a title over fal-ai/flux/dev")).toEqual(["fal-ai/flux/dev"]);
  });

  it("but for the debt, which only goes down", () => {
    expect(inventory(), "a model named outside its declaration: take it from its profile (listModels). If a name was taken away, take it out of tests/fixtures/model-names-debt.json").toEqual(debt);
  });
});
