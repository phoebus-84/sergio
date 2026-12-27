// FFmpeg and FFprobe are found in one way: a file that starts either asks
// ffmpegOf() or ffprobeOf() of @av/media-input/programs (@av/media-measure
// hands them on). This reads the sources for a program started by its plain
// name, and for a variable read anywhere else (issue 410).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { PROGRAM_VARIABLES } from "../../packages/media-input/src/programs.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");

/** The one place, and its like for Python, which cannot ask it. */
const HELPERS = ["packages/media-input/src/programs.mjs", "packages/voice/src/qwen_tts_worker/programs.py"];

/** Files that still do it their own way. To mend one is to take its name off: a name with nothing left to say fails too. */
const NOT_YET = [
  "packages/video-composer/src/cut/media.ts",
  "packages/video-composer/src/cut/render.ts",
  "studio/gateway/src/rpc/adapter-bridge.ts",
];

const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|svelte|py)$/;
const SKIP = new Set(["node_modules", "dist", ".svelte-kit", ".venv", ".engine", "test", "tests", "fixtures", "__pycache__"]);

function* sources(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name)) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* sources(full);
    else if (SOURCE.test(entry.name) || dir === join(ROOT, "bin")) yield full;
  }
}

const VARIABLE = `(?:${PROGRAM_VARIABLES.join("|")})`;
const FOUND = [
  // "ffmpeg", 'ffprobe.exe': the whole of a string, however it reaches a spawn.
  /(["'`])ff(?:mpeg|probe)(?:\.(?:exe|EXE))?\1/g,
  // "ffmpeg -version", for a shell; and a shell's own `; ffprobe -v`.
  /["'`]ff(?:mpeg|probe)(?:\.(?:exe|EXE))? +-/g,
  // process.env.FFMPEG_PATH, env["FFMPEG_PATH"], os.environ.get("FFMPEG_PATH")
  new RegExp(`\\benv(?:iron)?\\b[^\\n;]{0,12}\\b${VARIABLE}\\b`, "g"),
  // a name kept to be read by: "FFMPEG_PATH"; and { FFMPEG_PATH } = process.env
  new RegExp(`(["'\`])${VARIABLE}\\1`, "g"),
  new RegExp(`\\{[^{}]*\\b${VARIABLE}\\b[^{}]*\\}\\s*=\\s*process\\.env\\b`, "g"),
];
/** Where a program's name is a word and starts nothing: what a stage requires, the name of a line in a report, a comparison, Python's ``literal``. */
const A_WORD = [/``[^`\n]*``/g, /\bsystem: \[[^\]]*\]/g, /\bprobe_ffmpeg: "ffmpeg"/g, /\bname\s*[:=]\s*["']ff(?:mpeg|probe)["']/g, /===? ["']ff(?:mpeg|probe)["']/g];

/** What of a source finds a program in its own way, each with its line. Comments are not read. */
function ownWays(text) {
  let code = text.replace(/^[ \t]*(?:\/\/|\/?\*|#).*$/gm, "");
  for (const word of A_WORD) code = code.replace(word, "");
  return FOUND.flatMap((pattern) => [...code.matchAll(pattern)].map((m) => `line ${code.slice(0, m.index).split("\n").length}: ${m[0].trim()}`));
}

test("it sees each way a program was named, and not what only speaks of one", () => {
  for (const own of [
    `spawnSync("ffmpeg", args)`, `await run('ffprobe', args)`, `subprocess.run(["ffmpeg", "-i", source])`, `const bin = win ? "ffmpeg.EXE" : other`,
    `execSync("ffmpeg -version")`, "exec(`ffprobe -v error ${file}`)",
    `process.env.FFMPEG_PATH || mine`, `process.env["QA_FFPROBE"]`, `os.environ.get("FFMPEG_BIN")`, `const NAMES = ["FFPROBE_BIN"]`, `const { PATH, FFMPEG_PATH } = process.env;`,
  ]) assert.notDeepEqual(ownWays(own), [], own);
  for (const word of [
    `// spawnSync("ffmpeg")`, ` * Parses \`ffmpeg -codecs\`.`, `requires: { system: ["ffmpeg", "ffprobe"] },`, `{ name: "ffmpeg", detail }`, `if (name === "ffmpeg") return ffmpegOf();`,
    `throw new Error("ffmpeg could not read it: set FFMPEG_PATH")`, `spawnSync(ffmpegOf(), ["-version"])`,
  ]) assert.deepEqual(ownWays(word), [], word);
});

test("every source that starts FFmpeg or FFprobe asks the one helper which", () => {
  const found = {};
  for (const top of ["packages", "studio", "integrations", "tools", "bin", "bench"]) {
    for (const file of sources(join(ROOT, top))) {
      const name = relative(ROOT, file).split(sep).join("/");
      if (HELPERS.includes(name)) continue;
      const ways = ownWays(readFileSync(file, "utf-8"));
      if (ways.length > 0) found[name] = ways;
    }
  }
  const unsaid = Object.fromEntries(Object.entries(found).filter(([name]) => !NOT_YET.includes(name)));
  assert.deepEqual(unsaid, {}, "start ffmpegOf() or ffprobeOf() of @av/media-input/programs there");
  assert.deepEqual(NOT_YET.filter((name) => !(name in found)), [], "these ask the helper now: take them off NOT_YET");
});
