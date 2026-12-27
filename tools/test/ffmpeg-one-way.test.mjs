// FFmpeg and FFprobe are found in one way: a file that starts either asks
// ffmpegOf() or ffprobeOf() of @av/media-input/programs (@av/media-measure
// hands them on). This reads the sources for a program started by its plain
// name, and for a variable read anywhere else (issue 410).
//
// It reads text, and does not see: a program after a pipe or another command
// inside a string (`cat x | ffmpeg`, `cd y && ffmpeg`), one put together from
// pieces, process.env under another name (`const e = process.env; e.FFMPEG_PATH`),
// Windows' `ffmpeg.cmd`, a file of another kind (a job's YAML, a Dockerfile), or what a comment's line
// also runs. A test of behaviour is ffmpeg-named.test.mjs, one call site a part.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { PROGRAM_VARIABLES } from "../../packages/media-input/src/programs.mjs";

const ROOT = resolve(import.meta.dirname, "..", "..");

/** The one place, and its like for Python, which cannot ask it. */
const HELPERS = ["packages/media-input/src/programs.mjs", "packages/voice/src/qwen_tts_worker/programs.py"];

/** Files that still do it their own way, each with how many times: one more is refused, and one fewer is written here. A file mended is taken off. */
const NOT_YET = {
  "packages/video-composer/src/cut/media.ts": 3,
  "packages/video-composer/src/cut/render.ts": 2,
  "studio/gateway/src/rpc/adapter-bridge.ts": 1,
};
/** And the one that is not to change: it installs the engine's own FFmpeg, says which it put first on the PATH, and writes the variables. */
const INSTALLS = { "packages/render-worker/setup.sh": 2 };

const SOURCE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs|svelte|py|sh)$/;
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
  // "ffmpeg -version", `ffmpeg ${args}`, f"ffprobe {file}": a line for a shell.
  /["'`]ff(?:mpeg|probe)(?:\.(?:exe|EXE))? +(?:-|\$?\{)/g,
  // "/usr/bin/ffmpeg", `${folder}/ffprobe -v`: one of a folder of its own.
  /["'`][^"'`\s]*[\\/]ff(?:mpeg|probe)(?:\.(?:exe|EXE))?(?=["'`\s])/g,
  // process.env.FFMPEG_PATH, env["FFMPEG_PATH"], os.environ.get("FFMPEG_PATH")
  new RegExp(`\\benv(?:iron)?\\b[^\\n;]{0,12}\\b${VARIABLE}\\b`, "g"),
  // a name kept to be read by: "FFMPEG_PATH"; and { FFMPEG_PATH } = process.env
  new RegExp(`(["'\`])${VARIABLE}\\1`, "g"),
  new RegExp(`\\{[^{}]*\\b${VARIABLE}\\b[^{}]*\\}\\s*=\\s*process\\.env\\b`, "g"),
];
/** Where a program's name is a word and starts nothing: what a stage requires, the name of a line in a report, a comparison, Python's ``literal``. */
const A_WORD = [/``[^`\n]*``/g, /\bsystem: \[[^\]]*\]/g, /\bprobe_ffmpeg: "ffmpeg"/g, /\bname\s*[:=]\s*["']ff(?:mpeg|probe)["']/g, /===? ["']ff(?:mpeg|probe)["']/g];

/** In a shell script, a program where a command begins. */
const IN_SHELL = [/(?:^|[;&|({]|\bthen|\bdo|\belse)[ \t]*(?:[\w./"${}-]*\/)?ff(?:mpeg|probe)(?:\.exe)?[ \t]+[-"$\w]/gm];

/** What of a source finds a program in its own way, each with its line. Comments are not read. */
function ownWays(text, patterns = FOUND) {
  let code = text.replace(/^[ \t]*(?:\/\/|\/?\*|#).*$/gm, "");
  for (const word of A_WORD) code = code.replace(word, "");
  return patterns.flatMap((pattern) => [...code.matchAll(pattern)].map((m) => `line ${code.slice(0, m.index).split("\n").length}: ${m[0].trim()}`));
}

test("it sees each way a program was named, and not what only speaks of one", () => {
  for (const own of [
    `spawnSync("ffmpeg", args)`, `await run('ffprobe', args)`, `subprocess.run(["ffmpeg", "-i", source])`, `const bin = win ? "ffmpeg.EXE" : other`,
    `execSync("ffmpeg -version")`, "exec(`ffprobe -v error ${file}`)",
    `process.env.FFMPEG_PATH || mine`, `process.env["QA_FFPROBE"]`, `os.environ.get("FFMPEG_BIN")`, `const NAMES = ["FFPROBE_BIN"]`, `const { PATH, FFMPEG_PATH } = process.env;`,
    "exec(`ffmpeg ${args.join(' ')}`)", `spawn("/usr/bin/ffmpeg", args)`, "run(`${folder}/ffprobe -v error`)", `os.system(f"ffmpeg {options} {out}")`, `subprocess.run(f"ffprobe -v error {path}", shell=True)`,
  ]) assert.notDeepEqual(ownWays(own), [], own);
  for (const own of [`ffmpeg -i a b`, `if true; then ffprobe "$f"; fi`, `v=$(ffmpeg -version)`, `cat x | ffmpeg -i - y`, `/usr/bin/ffmpeg -i a b`]) assert.notDeepEqual(ownWays(own, IN_SHELL), [], own);
  for (const word of [`step "ffmpeg $FFMPEG_FILE"`, `PKGS=(curl ffmpeg git)`, `rm -f "$DIR/bin/ffmpeg"`, `# ffmpeg -version`]) assert.deepEqual(ownWays(word, IN_SHELL), [], word);
  for (const word of [
    `// spawnSync("ffmpeg")`, ` * Parses \`ffmpeg -codecs\`.`, `requires: { system: ["ffmpeg", "ffprobe"] },`, `{ name: "ffmpeg", detail }`, `if (name === "ffmpeg") return ffmpegOf();`,
    `throw new Error("ffmpeg could not read it: set FFMPEG_PATH")`, `spawnSync(ffmpegOf(), ["-version"])`,
  ]) assert.deepEqual(ownWays(word), [], word);
});

test("every source that starts FFmpeg or FFprobe asks the one helper which", () => {
  const found = {};
  for (const files of [[join(ROOT, "install.sh")], ...["packages", "studio", "integrations", "tools", "bin", "bench"].map((top) => sources(join(ROOT, top)))]) {
    for (const file of files) {
      const name = relative(ROOT, file).split(sep).join("/");
      if (HELPERS.includes(name)) continue;
      const ways = ownWays(readFileSync(file, "utf-8"), file.endsWith(".sh") ? IN_SHELL : FOUND);
      if (ways.length > 0) found[name] = ways;
    }
  }
  const known = { ...NOT_YET, ...INSTALLS };
  const unsaid = Object.fromEntries(Object.entries(found).filter(([name, ways]) => ways.length > (known[name] ?? 0)));
  assert.deepEqual(unsaid, {}, "start ffmpegOf() or ffprobeOf() of @av/media-input/programs there");
  assert.deepEqual(Object.fromEntries(Object.keys(known).map((name) => [name, found[name]?.length ?? 0])), known, "fewer than were known: write it here, and take off a file with none");
});
