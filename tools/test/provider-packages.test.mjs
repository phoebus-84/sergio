// What a provider's package has, as docs/how-to/add-a-model.md lists it: each
// row of its table is looked for in every provider there is, so that a new
// one that lacks something is said, by its name and the row's. Files are read,
// and nothing is loaded or run.

import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, it } from "node:test";

const ROOT = resolve(import.meta.dirname, "..", "..");
const onDisk = (path) => (existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), "utf-8") : null);
const within = (dir) => readdirSync(join(ROOT, dir), { recursive: true, withFileTypes: true })
  .filter((one) => one.isFile() && /\.(ts|py)$/.test(one.name)).map((one) => join(one.parentPath, one.name).slice(ROOT.length + 1));

/** The voice worker's package is Python: what it exports is files, read by the list. */
const VOICE = { provider: "local", dir: "packages/voice", python: true };

/** Every package that has a provider's models, by the list that gathers them, each with the provider its profiles name. */
function packages(read = onDisk) {
  const list = read("studio/agent/src/model-list.ts");
  const names = [...list.matchAll(/^import \{[^}]*\bmodelProfile(?:s|Of)\b[^}]*\} from "@av\/([\w-]+)";/gm)].map(([, name]) => name);
  return [...names.map((name) => ({ name, dir: `packages/${name}`, provider: /provider: "(\w+)" as const/.exec(read(`packages/${name}/src/model-profiles.ts`) ?? "")?.[1] })), VOICE];
}

const providers = (read = onDisk) => JSON.parse(read("studio/contracts/schemas/v1alpha1/model-profile.schema.json")).$defs.ModelProvider.enum;
/** The part of a file from one text to the next. */
const part = (text, from, to) => { const at = text?.indexOf(from) ?? -1; return at < 0 ? "" : text.slice(at, text.indexOf(to, at)); };

/** Each row of the page: whether a package has it. */
const ROWS = {
  "A name": ({ provider }, read) => providers(read).includes(provider),
  "A place where its models run": ({ provider }, read) => new RegExp(`\\b${provider}: "`).test(part(read("studio/contracts/src/model-choice.mjs"), "const PLACE = {", "};")),
  "A package": ({ name, dir, python }, read) => {
    const component = Object.values(JSON.parse(read("compose.config.json")).components).find(({ path }) => path === dir);
    return component?.standalone === true && (python ? read(`${dir}/pyproject.toml`) !== null
      : JSON.parse(read(`${dir}/package.json`) ?? "{}").name === `@av/${name}` && JSON.parse(read("package.json")).workspaces.includes(dir));
  },
  "Its models, in the one shape": ({ dir, python }, read) => (python ? read(`${dir}/src/qwen_tts_worker/models/model-profiles.json`) !== null
    : /export const modelProfiles\b|export function modelProfile(s|Of)\b/.test(read(`${dir}/src/model-profiles.ts`) ?? "") && /\bmodelProfile(s|Of)\b[^;]*from "\.\/model-profiles\.js"/.test(read(`${dir}/src/index.ts`) ?? "")),
  "A test of them": ({ dir, python }, read) => (python ? within(`${dir}/tests`).some((path) => (read(path) ?? "").includes("model-profiles.json") || /catalog/.test(read(path) ?? "")) : read(`${dir}/test/model-profiles.test.ts`) !== null),
  "A page of its own": ({ dir }, read) => read(`${dir}/README.md`) !== null,
  "A boundary": ({ dir }, read) => within(`${dir}/src`).every((path) => !/(?:from|import\(?|require\()\s*["'](?:@studio\/|[^"']*\/studio\/)/.test(read(path) ?? "")),
  "Its line in the list": ({ provider }, read) => part(read("studio/agent/src/model-list.ts"), "export function gatherModels", "\n}\n").includes(`asked("${provider}")`),
  "Whether it can be used here": ({ provider }, read) => new RegExp(`^\\s+${provider}: `, "m").test(part(read("studio/agent/src/model-window.ts"), "const by: Record<ModelProvider, Here> = {", "\n  };")),
  // The voice worker is asked by a POST, which that reader finds by itself.
  "Who asks it": ({ name, python }, read) => python || part(read("studio/agent/tests/asking-tools.ts"), "const MODEL_PACKAGES", ";\n").split(/[(|)]/).includes(name),
};

/** What lacks what. */
const lacking = (read = onDisk) => packages(read).flatMap((one) => Object.entries(ROWS).filter(([, has]) => !has(one, read)).map(([row]) => `${one.dir}: ${row}`));

describe("a provider's package", () => {
  it("has each thing the page lists, and the page lists each that is held", () => {
    const table = onDisk("docs/how-to/add-a-model.md").split("## A provider, or a local program")[1].split("\n## ")[0];
    assert.deepEqual([...table.matchAll(/^\| (.+?) \| .+ \|$/gm)].map(([, title]) => title).filter((title) => title !== "What"), Object.keys(ROWS));
    assert.deepEqual(lacking(), []);
  });

  it("is there for every provider the contracts name", () => {
    assert.deepEqual([...new Set(packages().map(({ provider }) => provider))].sort(), [...providers()].sort());
  });

  // Of one package, each thing taken away in turn.
  const without = (path, change) => (at) => (at === path ? change(onDisk(at)) : onDisk(at));
  const gone = () => null;
  const DIR = "packages/elevenlabs";
  for (const [row, read] of Object.entries({
    "A name": without("studio/contracts/schemas/v1alpha1/model-profile.schema.json", (text) => text.replace('"elevenlabs",', "")),
    "A place where its models run": without("studio/contracts/src/model-choice.mjs", (text) => text.replace('elevenlabs: "cloud", ', "")),
    "A package": without("package.json", (text) => text.replace(`"${DIR}",`, "")),
    "Its models, in the one shape": without(`${DIR}/src/index.ts`, (text) => text.replaceAll("modelProfiles", "others")),
    "A test of them": without(`${DIR}/test/model-profiles.test.ts`, gone),
    "A page of its own": without(`${DIR}/README.md`, gone),
    "A boundary": without(`${DIR}/src/speech.ts`, (text) => `import { it } from "@studio/contracts";\n${text}`),
    "Its line in the list": without("studio/agent/src/model-list.ts", (text) => text.replace('asked("elevenlabs")', "true")),
    "Whether it can be used here": without("studio/agent/src/model-window.ts", (text) => text.replace(/^ +elevenlabs: .*\n/m, "")),
    "Who asks it": without("studio/agent/tests/asking-tools.ts", (text) => text.replace("elevenlabs|", "")),
  })) it(`without "${row}" is said`, () => assert.deepEqual(lacking(read), [`${DIR}: ${row}`]));

  it("each row is taken away above", () => assert.equal(Object.keys(ROWS).length, 10));
});
