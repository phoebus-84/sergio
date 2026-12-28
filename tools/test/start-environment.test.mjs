// An address is read from the environment in one place, @av/start-environment,
// which says whether it is the person's (ADR-0114). This reads the engine's
// source and fails when a file reads one by itself: a new provider's address
// goes through `ownAddress`, or is named in OPEN_ADDRESSES, with nothing
// secret sent to it.

import { strict as assert } from "node:assert";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";
import { FILE_NAMES, HARNESS_NAMES, isAddress, mayBeInAFile, OPEN_ADDRESSES } from "../../packages/start-environment/src/index.mjs";
import { ENV_FILE_KEY_NAMES, PROVIDER_KEY_NAMES } from "../../studio/contracts/src/provider-keys.mjs";
import { listWorkspaces } from "../workspaces.mjs";

const ROOT = join(import.meta.dirname, "..", "..");
const SKIP = new Set(["node_modules", "dist", "test", "tests", "bindings", "build", ".svelte-kit", "docs", "public", "static"]);

function* sources(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (SKIP.has(entry.name) || entry.name.startsWith(".")) continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* sources(path);
    else if (/\.(ts|mts|mjs|js|cjs|tsx)$/.test(entry.name)) yield path;
  }
}

/** The names a source reads from an environment: `env.X`, `env["X"]`, `env?.X`, `{ X } = process.env`, and by a constant that holds one. */
export function namesRead(text) {
  const names = new Set();
  for (const [, name] of text.matchAll(/\benv\??\.\s*([A-Za-z_]\w*)/g)) names.add(name);
  for (const [, name] of text.matchAll(/\benv(?:\?\.)?\[\s*["'`]([A-Za-z_]\w*)["'`]\s*\]/g)) names.add(name);
  for (const [, list] of text.matchAll(/\{([^{}]*)\}\s*=\s*(?:process\.)?env\b/g)) for (const [name] of list.matchAll(/[A-Za-z_]\w*/g)) names.add(name);
  for (const [, constant] of text.matchAll(/\benv(?:\?\.)?\[\s*([A-Z][A-Z0-9_]*)\s*\]/g)) {
    const value = new RegExp(`\\b${constant}\\s*=\\s*["'\`]([A-Za-z_]\\w*)["'\`]`).exec(text)?.[1];
    names.add(value ?? constant);
  }
  return names;
}

/** Reads that send nothing there, each with why. */
const ALLOWED = {
  "studio/agent/src/location-tools.ts": { BASE_URL_ENV: "handed to the Atlas client, which reads it through ownAddress; atlasClientEnv has held it before" },
  "studio/gateway/src/rpc/start-folder.ts": { NO_PROXY: "handed to the agent as the gateway has it, with this machine added", no_proxy: "the same, by its other name" },
  "studio/agent/src/comfyui-speech.ts": { COMFYUI_URL_ENV: "AVG_COMFYUI_URL, an open address" },
};

test("no source of the engine reads by itself an address a credential may be sent to", () => {
  const found = [];
  const used = new Set();
  for (const dir of listWorkspaces(ROOT)) {
    if (dir === "packages/start-environment" || dir === "studio/web") continue; // the place itself; the browser's, which has no environment
    for (const file of sources(join(ROOT, dir))) {
      const path = relative(ROOT, file).split("\\").join("/");
      for (const name of namesRead(readFileSync(file, "utf-8"))) {
        if (!isAddress(name)) continue;
        if (ALLOWED[path]?.[name]) used.add(`${path} ${name}`);
        else found.push(`${path} reads ${name}`);
      }
    }
  }
  assert.deepEqual(found, [], "read it with ownAddress (@av/start-environment)");
  assert.deepEqual([...used].sort(), Object.entries(ALLOWED).flatMap(([path, names]) => Object.keys(names).map((name) => `${path} ${name}`)).sort(), "each one allowed is still read there");
});

/** Who says where the gateway is or which token it takes, each with why it may. Whoever asks the gateway takes both from `gatewayOf`. */
const GATEWAY = {
  "studio/agent/src/config.ts": { sends: true, why: "gatewayOf, which holds the start folder; and the health it asks, by gatewayOf" },
  "studio/agent/src/rpc-hardening.ts": { sends: true, why: "the event stream" },
  "studio/agent/src/tui-status.ts": { sends: true, why: "the status bar" },
  "studio/agent/src/agent.ts": { sends: true, why: "the older sidecar, which has no token" },
  "studio/agent/extensions/index.ts": { why: "pva_config says whether there is one" },
  "studio/agent/src/issue-report.ts": { why: "takes the token out of a report" },
  "studio/agent/mcp/apart.ts": { why: "never hands the token on" },
};

test("whoever asks the gateway has held the start folder: its address and its token are taken in no other place", () => {
  const found = [];
  for (const dir of listWorkspaces(ROOT)) {
    // the gateway itself, the browser's window, which has a login of its own, and the place that lists the names
    if (["studio/gateway", "studio/web", "packages/start-environment"].includes(dir)) continue;
    for (const file of sources(join(ROOT, dir))) {
      const text = readFileSync(file, "utf-8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
      if (/\bgatewayToken\b|\.gatewayUrl\b|AVG_GATEWAY_(TOKEN|URL)|\.gateway-token|:5198\b/.test(text)) found.push(relative(ROOT, file).split("\\").join("/"));
    }
  }
  assert.deepEqual(found.sort(), Object.keys(GATEWAY).sort(), "ask it with gatewayOf (studio/agent/src/config.ts)");
  for (const [path, { sends }] of Object.entries(GATEWAY)) {
    if (sends) assert.match(readFileSync(join(ROOT, path), "utf-8"), /\bholdStart\(\)|ownAddress\("AVG_GATEWAY_URL"\)/, path);
  }
});

test("it sees a name however it is read, and lets an address nothing secret is sent to be", () => {
  const seen = (text) => [...namesRead(text)].filter(isAddress);
  for (const text of ["process.env.NEW_API_BASE_URL", "env?.NEW_API_BASE_URL", "env['NEW_API_BASE_URL']", "const { NEW_API_BASE_URL } = process.env", "const NAME = 'NEW_API_BASE_URL'; env[NAME]"]) assert.deepEqual(seen(text), ["NEW_API_BASE_URL"], text);
  for (const name of OPEN_ADDRESSES) assert.deepEqual(seen(`process.env.${name}`), []);
});

test("a .env may name every key the engine reads, and no address; the README's table is the package's own", () => {
  for (const name of PROVIDER_KEY_NAMES) assert.ok(mayBeInAFile(name), name);
  assert.deepEqual(PROVIDER_KEY_NAMES.filter((name) => !ENV_FILE_KEY_NAMES.includes(name)), [...HARNESS_NAMES], "every key but the harness's is read from there");
  for (const [name] of FILE_NAMES) {
    assert.ok(!isAddress(name) && !OPEN_ADDRESSES.includes(name), `${name} is an address`);
    assert.ok(!/(PATH|HOME|DIR|ROOT|BIN|COMMAND|SHELL|SSH|FILE|OPTIONS|PRELOAD|PROXY|CERT|_CA_?)/.test(name), `${name} chooses a program, a folder or a way`);
  }
  const readme = readFileSync(join(ROOT, "packages", "start-environment", "README.md"), "utf-8");
  const rows = FILE_NAMES.map(([name, what]) => `| \`${name}\` | ${what} |`).join("\n");
  assert.ok(readme.includes(`| Name | What it is |\n|---|---|\n${rows}\n\n`), `the README's table is to be:\n${rows}`);
});

/**
 * Every other name the engine reads from the environment, by why a file may not
 * give it. A new setting is in one of the two: FILE_NAMES, or here.
 */
const ENVIRONMENT_ALONE = {
  "an address": ["RUNPOD_API_BASE_URL", "WLT_API_BASE_URL", "FAL_BASE_URL", "AVG_GATEWAY_URL", ...OPEN_ADDRESSES.filter((name) => name !== "QTW_URL"), "AVG_RENDER_SSH_USER", "NO_PROXY"],
  "a folder or a file": [
    "AVG_LIBRARY_ROOT", "AVG_BUILTIN_PIPELINES", "AVG_BUILTIN_STYLES", "AVG_CLAUDE_STATE_DIR", "AVG_CODEX_HOME", "CODEX_HOME", "AVG_COMFYUI_CONFIG", "AVG_MACHINES", "AVG_OPERATOR_KEY_FILE",
    "AVG_RENDER_ENGINE_CACHE", "AVG_RENDER_ENGINE_REPO", "AVG_RENDER_HOSTS", "AVG_RENDER_SPEEDS", "AVG_RENDER_TIMINGS", "SERGIO_BROWSER_DIR", "SERGIO_ENV_FILE", "SERGIO_MODELS_DIR", "SERGIO_STUDIO_DIR",
    "CLAUDE_PROJECT_DIR", "VSG_CONFIG_PATH", "HOME", "LOCALAPPDATA", "TMPDIR", "PLAYWRIGHT_BROWSERS_PATH", "XDG_CACHE_HOME", "XDG_STATE_HOME",
  ],
  "a program, or what one is allowed": [
    "AVG_AGENT_BACKEND", "AVG_AGENT_EXTENSION", "AVG_CHROME_MODE", "AVG_CHROMIUM_GL", "AVG_CLAUDE_ALLOWED_TOOLS", "AVG_CLAUDE_MODEL", "AVG_CLAUDE_PERMISSION_MODE", "AVG_CODEX_COMMAND", "AVG_HEADLESS",
    "AVG_JOB_SHELL", "AVG_PI_COMMAND", "AVG_RENDER_SSH", "AVG_TAILSCALE", "BLENDER_BIN", "CLAUDECODE", "FFMPEG_BIN", "FFMPEG_PATH", "FFPROBE_BIN", "FFPROBE_PATH", "QA_FFMPEG", "QA_FFPROBE",
    "STRUDEL_CHROME_PATH", "PATH", "PROGRAMFILES", "PROGRAMW6432", "SYSTEMROOT",
  ],
  "the unit an agent the gateway starts works on, and whether it listens to its events, which the gateway says": ["AVG_AGENT_UNIT", "AVG_GATEWAY_EVENTS"],
  "how long an agent may hold a stage, which a person says to the gateway and to vpr": ["AVG_CLAIM_TTL_MS", "AVG_AGENT_CLAIM_MAX_TTL_MS"],
  "read by no tool: @av/fal-media's own configuration": ["FAL_DEFAULT_TIMEOUT_MS", "FAL_MAX_RETRIES"],
  "not a setting: a variable of a pod's, a test's own, a word of a sentence, a name left out": ["AV_CREATE", "SLOW_FOLDER", "SLOW_MS", "X", "_OPERATORKEYFILE"],
};
/** Constants of another module that hold a name. */
const HELD_BY = { API_KEY_ENV: "WLT_API_KEY", ATLAS_KEY_NAME: "WLT_API_KEY", BASE_URL_ENV: "WLT_API_BASE_URL", COMFYUI_URL_ENV: "AVG_COMFYUI_URL", ELEVENLABS_KEY_NAME: "ELEVENLABS_API_KEY", HEADLESS_ENV: "AVG_HEADLESS", OPERATOR_KEY_ENV: "AVG_OPERATOR_KEY_FILE" };

test("each name the engine reads from the environment is one a file may give, or says why it is not", () => {
  const alone = new Set(Object.values(ENVIRONMENT_ALONE).flat());
  assert.deepEqual([...alone].filter(mayBeInAFile), [], "in one of the two, not in both");
  const unsaid = new Map();
  for (const dir of listWorkspaces(ROOT)) {
    if (dir === "studio/web") continue;
    for (const file of sources(join(ROOT, dir))) {
      for (const read of namesRead(readFileSync(file, "utf-8"))) {
        const name = HELD_BY[read] ?? read;
        if (!/^[A-Z_]/.test(read) || mayBeInAFile(name) || alone.has(name.toUpperCase())) continue;
        unsaid.set(name, relative(ROOT, file));
      }
    }
  }
  assert.deepEqual([...unsaid], [], "put it in FILE_NAMES (@av/start-environment), when it names no address, no folder and no program and changes no request; else here, with why");
});

test("the engine's loader of TypeScript reads no tsconfig.json of the folder a process starts in", () => {
  const found = [];
  let told = 0;
  for (const dir of [...listWorkspaces(ROOT), "bin", "tools"]) {
    for (const file of sources(join(ROOT, dir))) {
      const text = readFileSync(file, "utf-8");
      if (!/["'`]tsx\/(esm|cjs)\/api["'`]/.test(text)) continue;
      if (!/\bif \(!?process\.versions\.bun\)/.test(text)) found.push(`${relative(ROOT, file)}: registered on bun too, which reads TypeScript by itself`);
      for (const [, given] of text.matchAll(/\bregister(?:\(\): unknown \}\))?(?:\.register)?\(([^)]*)\);/g)) {
        if (/^\{ tsconfig: false \}$/.test(given.trim())) told += 1;
        else found.push(`${relative(ROOT, file)}: register(${given})`);
      }
    }
  }
  assert.deepEqual(found, [], "register({ tsconfig: false }), and not on bun: a paths of that file is a way for our own imports, and some buns then find a package in the folder a process starts in");
  assert.equal(told, 3, "each place is seen: one added is counted here");
});

/** Who starts a runtime of ours by itself, or names the one this process is run by, each with why it may. */
const RUNTIMES = {
  "packages/start-environment/src/runtime.mjs": "the place itself",
  "studio/gateway/src/runtime/client.ts": "npx, for a cliPath that is TypeScript, which a test names: the gateway's own is the built one, started with ownRuntime",
  "studio/contracts/scripts/moves-trial.mjs": "a developer's trial, in the folder they are in",
  // Threads: each is of the process it is in, with the environment that has, and bun reads no settings again for one.
  "packages/archive-media/src/draw-child.mjs": "a thread, of the program itself",
  "packages/media-index/src/media-index.ts": "a thread, of a text of the module's own",
  "packages/media-index/src/siglip-process.ts": "a thread, of a text of the module's own",
  "packages/remotion-composer/src/bundle-cache.ts": "a thread, of a file of the package",
  "studio/agent/mcp/apart-child.mjs": "a thread, of a file beside it",
  "studio/cast/src/record-reader.ts": "a thread, of a file beside it",
  "studio/contracts/src/look-threads.mjs": "a thread, of a file beside it",
  "tools/gen-integrations.mjs": "a developer's, started in this repository",
  "tools/package-engine.mjs": "copies this Node into a package, and installs in the folder it made",
  "tools/plugin.mjs": "names the Node of the plugin's hooks, which reads nothing of a folder",
};

/**
 * Whether a source starts a runtime by itself, or names the one this process is
 * run by: `execPath`, `argv0`, `process.argv[0]`; `fork`, under another name too;
 * `Bun.spawn`; a thread (`new Worker`, or `Worker` under another name, taken from
 * a module as it is loaded, or extended), which is the runtime again with options
 * of its own; and a runtime's name as the program of a call, or as the first
 * word of a line for a shell, after `env` or not. It does not see a program held
 * in a variable (`argv[0]` of a list called so among them), a name put together,
 * a line of a shell that does something else first, npm or a package's own
 * script, a thread begun by `Reflect.construct` or by a class handed on in a
 * variable, nor what a library starts: those are read by whoever reviews the change.
 */
const startsARuntime = (text) => {
  const program = String.raw`(?:/usr/bin/)?(?:env\s+(?:-\S+\s+)*)?(?:node|bun|bunx|npx|tsx)(?=["'\`\s])`;
  const call = String.raw`\b(?:spawn|spawnSync|execFile|execFileSync|execFileAsync|execSync|run|exec|exec[A-Z]\w*)\(\s*`;
  return /\bexecPath\b|\bargv0\b|\bprocess\.argv(?:\?\.)?\[\s*0\s*\]|\bfork\s*(?:\(|as\b|:|,[^)]*\}\s*(?:=|from))|\{[^{}]*\bfork\b[^{}]*\}\s*(?:=|from)|\bBun\s*(?:\?\.|\.)\s*(?:spawn|spawnSync|\$)/.test(text)
    || /\bnew\s+(?:\w+\s*\.\s*)*Worker\s*(?:<[^()]*>)?\s*\(|\bWorker\s+as\b|\{[^{}]*\bWorker\b[^{}]*\}\s*=|\)\s*\.\s*Worker\b|\bextends\s+(?:\w+\s*\.\s*)*Worker\b/.test(text)
    || new RegExp(`${call}["'\`]${program}`).test(text)
    || new RegExp(`${call}["'\`](?:/usr/bin/)?env["'\`]\\s*,\\s*\\[\\s*["'\`]${program}`).test(text)
    || new RegExp(`${call}["'\`](?:/bin/)?(?:sh|bash)["'\`]\\s*,\\s*\\[\\s*["'\`]-c["'\`]\\s*,\\s*["'\`]${program}`).test(text);
};

test("it sees a runtime however it is started, but in what it says it does not", () => {
  for (const text of [
    "spawn(process.execPath, [a])", "const { execPath } = process", "spawn(process.argv0, [])", "spawn(process.argv[0], [])", "const [p] = [process.argv[ 0 ]]",
    "fork(file)", 'import { fork } from "node:child_process"', 'import { spawn, fork as start } from "node:child_process"', "const { fork: start } = childProcess", "childProcess.fork(file)",
    "Bun.spawn([a])", "Bun.spawnSync({ cmd })", "Bun.$`x`", "new Worker(file)", "new Worker(`${code}`, { eval: true })", "new threads.Worker(new URL(a))",
    "new Worker<string>(file)", "new Worker<Map<string, number>>(file)", 'import { Worker as Thread } from "node:worker_threads"', 'const { Worker } = await import("node:worker_threads")', 'const { isMainThread, Worker: Thread } = await import("node:worker_threads")',
    'new (await import("node:worker_threads")).Worker(file)', 'const Thread = (await import("node:worker_threads")).Worker', "class Apart extends Worker {}", 'spawn("node", [a])', 'execFile("bun", [a])', 'exec("node x.mjs")', "execSync(`npx tsx ${file}`)", 'spawn("env", ["node", a])', 'spawn("/usr/bin/env", ["bun", a])',
    'spawn("sh", ["-c", "node x"])', 'execSync("env bun x")', 'execFileAsync("tsx", [a])',
  ]) assert.ok(startsARuntime(text), text);
  for (const text of ['spawn("git", ["node"])', "process.argv.slice(2)", 'const args = process.argv[2]', 'exec("nodemon-like x")', 'spawn("ffmpeg", args)', "a forked path", 'import { Worker } from "node:worker_threads"', "new WorkerPool(2)", "the TTS Worker (local)", "class Pool extends WorkerPool {}", 'import { spawn } from "node:child_process"']) assert.ok(!startsARuntime(text), text);
});

test("a runtime of the engine's own is started with ownRuntime, so that nothing of a folder decides what it runs", () => {
  const found = new Set();
  let started = 0;
  for (const dir of [...listWorkspaces(ROOT), "bin", "tools"]) {
    for (const file of sources(join(ROOT, dir))) {
      const text = readFileSync(file, "utf-8").replace(/^\s*(\/\/|\*|\/\*).*$/gm, "");
      if (startsARuntime(text)) found.add(relative(ROOT, file).split("\\").join("/"));
      if (/\bownRuntime\(/.test(text)) started += 1;
    }
  }
  assert.deepEqual([...found].sort(), Object.keys(RUNTIMES).sort(), "start it with ownRuntime (@av/start-environment/runtime), or say here why not");
  assert.ok(started >= 9, `ownRuntime is used in ${started} files`);
});
