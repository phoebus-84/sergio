#!/usr/bin/env node
// ---------------------------------------------------------------------------
// Tells you whether this machine can actually run what you composed.
//
// `compose` decides what is wired. `doctor` checks the world outside the repo:
// binaries, runtimes, credentials. It reports; it never installs anything or
// silently degrades a capability.
// ---------------------------------------------------------------------------

import { readFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { execFileSync } from "node:child_process";
import { specsWithoutWords } from "./infographic-words.mjs";
import { checkRequirements, resolveBinary } from "./requirements.mjs";
import { olderThanTested, versionLine } from "./ffmpeg-version.mjs";
import { FFMPEG_VARIABLES, FFPROBE_VARIABLES, ffmpegOf, ffprobeOf } from "../packages/media-input/src/programs.mjs";

const ROOT = resolve(import.meta.dirname, "..");

if (!existsSync(join(ROOT, "composed.json"))) {
  console.error("No composed.json. Run `npm run compose -- --profile=<name>` first.");
  process.exit(2);
}

const composed = JSON.parse(readFileSync(join(ROOT, "composed.json"), "utf-8"));
const config = JSON.parse(readFileSync(join(ROOT, "compose.config.json"), "utf-8"));
for (const component of composed.components) {
  const definition = config.components[component.name];
  component.present = !!definition && existsSync(join(ROOT, definition.path));
  component.missing = definition ? checkRequirements(definition) : [{ kind: "component", name: component.name }];
  component.ready = component.present && component.missing.length === 0;
}
for (const info of Object.values(composed.capabilities)) {
  for (const provider of info.providers ?? []) {
    provider.ready = composed.components.find(c => c.name === provider.name)?.ready ?? false;
  }
  info.ready = composed.components.find(c => c.name === info.provider)?.ready ?? false;
}

function probe(bin, args = ["--version"]) {
  try {
    const out = execFileSync(resolveBinary(bin), args, { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: 10000, shell: process.platform === "win32" });
    return out.split("\n")[0].trim();
  } catch {
    return null;
  }
}

const { whereBrowserIs, keptIn } = await import("../packages/remotion-composer/browser/places.mjs").catch(() => ({ whereBrowserIs: () => null })); // an engine that is not whole

/**
 * Remotion's headless Chrome, which the Remotion composer renders with. It is
 * not a system binary: it is downloaded where that package keeps it, so its
 * absence only means no render ran yet.
 */
function headlessChrome() {
  let place = null;
  try {
    place = whereBrowserIs();
  } catch {
    // SERGIO_BROWSER_DIR is no whole path: a render says it
  }
  return place ? `chrome-headless-shell ${readFileSync(join(keptIn(place), "chrome-headless-shell", "VERSION"), "utf-8").trim()}` : null;
}

/**
 * The Chrome music is rendered with (@av/strudel): Remotion's when it has one,
 * else Playwright's or the machine's own. Any of them will do.
 */
async function musicChrome() {
  try {
    const { findChrome } = await import("@av/strudel");
    return findChrome();
  } catch {
    return null;
  }
}

/** The model that finds media by what they show (@av/media-index): installed only on request. */
async function meaningModel() {
  try {
    const { installedModel, modelsDir, runtimeDir, runtimeWhole } = await import("@av/media-index");
    return runtimeWhole(runtimeDir(modelsDir())) ? installedModel()?.id ?? null : null;
  } catch {
    return null;
  }
}

/** FFmpeg or FFprobe, the one the engine starts: its version, and whether it is older than the one the engine is tested with. */
function mediaProgram(programOf, [variable]) {
  let program;
  try {
    program = programOf();
  } catch (error) {
    return { detail: null, required: false, missing: error.message }; // a relative path, which the engine refuses
  }
  const detail = versionLine(program);
  return { detail, required: false, older: olderThanTested(detail), missing: `${program} not found: install FFmpeg, or name the program in ${variable}` };
}

const checks = [
  { name: "node", detail: probe("node"), required: true },
  { name: "bun", detail: probe("bun"), required: true },
  { name: "ffmpeg", ...mediaProgram(ffmpegOf, FFMPEG_VARIABLES) },
  { name: "ffprobe", ...mediaProgram(ffprobeOf, FFPROBE_VARIABLES) },
  { name: "python3", detail: probe("python3"), required: false },
  { name: "blender", detail: probe("blender"), required: false },
  {
    name: "chrome",
    detail: headlessChrome(),
    required: false,
    missing: "not downloaded yet: the first render (video.compose) fetches it, or npm run browser --workspace @av/remotion-composer now",
  },
  {
    name: "music",
    detail: await musicChrome(),
    required: false,
    missing: "no Chrome to render music with: a first video render downloads one, as npm run browser --workspace @av/remotion-composer does, or set STRUDEL_CHROME_PATH to any Chrome or Chromium",
  },
  {
    name: "meaning",
    detail: await meaningModel(),
    required: false,
    missing: "the model that finds media by what they show is not installed: `sergio meaning install` (search by words works without it)",
  },
];

console.log(`\nProfile: ${composed.profile}\n`);
console.log("Toolchain:");
let fatal = 0;
for (const c of checks) {
  if (c.detail) console.log(`  ${c.older ? "!" : "✓"} ${c.name.padEnd(10)} ${c.detail}${c.older ? `\n${" ".repeat(15)}${c.older}` : ""}`);
  else {
    console.log(`  ${c.required ? "✗" : "!"} ${c.name.padEnd(10)} ${c.missing ?? "not found"}`);
    if (c.required) fatal++;
  }
}

console.log("\nCredentials:");
const envKeys = new Set();
for (const c of composed.components) for (const key of config.components[c.name]?.requires?.env ?? []) envKeys.add(key);
for (const key of envKeys) {
  console.log(`  ${process.env[key] ? "✓" : "!"} ${key.padEnd(10)} ${process.env[key] ? "set" : "not set"}`);
}

// The studio folder agents are started in: the one named here (npm run doctor -- <folder>), the harness's, or the one install.sh makes.
const studio = process.argv.slice(2).find((word) => !word.startsWith("--")) ?? process.env.SERGIO_STUDIO_DIR ?? join(homedir(), "sergio-studio");
const { folderWarning } = await import("../packages/start-environment/src/index.mjs").catch(() => ({ folderWarning: () => null })); // an engine that is not whole
const warning = folderWarning(resolve(studio));
if (warning) console.log(`\nStudio folder:\n  ! ${warning}`);

// The aliases of the operator's shell, which an agent's Bash commands run through.
const shells = await import("./shell-aliases.mjs").catch(() => null); // an engine that is not whole
if (shells?.isAsked()) {
  const started = !process.argv.includes("--no-shell");
  console.log(`\nShell:\n  ${started
    ? "starting your shell once to read its aliases (it runs its start file; --no-shell leaves that out)"
    : "your shell was not started: its start files were read as text, which may miss some aliases"}`);
  const { aliases, failed } = started ? shells.aliasedAway() : shells.aliasesWritten();
  if (failed) console.log(`  ! your shell did not say its aliases: ${failed}. Look with \`alias ls\` in a terminal`);
  for (const line of shells.aliasWarnings(aliases)) console.log(`  ! ${line}`);
}

// The library's infographic specs that were drawn with words no spec says any more.
const library = process.env.AVG_LIBRARY_ROOT ?? [join(resolve(studio), "library"), join(ROOT, "library")].find((dir) => existsSync(dir));
if (library && existsSync(library)) {
  const { specs, unread } = specsWithoutWords(library);
  if (specs.length || unread.length) console.log(`\nInfographic specs in ${library}:`);
  for (const spec of specs) console.log(`  ! ${spec.path}: ${spec.scenes.map((s) => `scene "${s.id}" (${s.template}) says no \`${s.field}\``).join(", ")}`);
  if (specs.length) console.log("  Rendered again, these scenes lose words they were drawn with up to 0.11.0: packages/infographics/README.md says how to put them in the spec.");
  for (const path of unread) console.log(`  ! ${path === "." ? "that folder" : path} could not be read: whether it is or holds such a spec is not known`);
}

console.log("\nCapabilities:");
for (const [cap, info] of Object.entries(composed.capabilities)) {
  // Alternatives matter operationally: when the default is not ready, the
  // question is always "is there another provider I could switch to?"
  const alternates = (info.providers ?? [])
    .filter((p) => p.name !== info.provider)
    .map((p) => `${p.name}${p.ready ? "" : " (not ready)"}`);
  const suffix = alternates.length ? `  (or: ${alternates.join(", ")})` : "";
  console.log(`  ${info.ready ? "✓" : "!"} ${cap.padEnd(20)} <- ${info.provider}${suffix}`);
}

const notReady = composed.components.filter((c) => !c.ready);
if (notReady.length) {
  console.log(`\n${notReady.length} component(s) not ready:`);
  for (const c of notReady) {
    for (const m of c.missing) console.log(`  ${c.name}: needs ${m.kind} ${m.name}`);
    if (!c.present) console.log(`  ${c.name}: missing from disk at ${c.path}`);
  }
  console.log("\nSee docs/install.md. Nothing is substituted automatically.");
}

console.log();
process.exit(fatal > 0 ? 1 : 0);
