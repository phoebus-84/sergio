// What Pi reads from its environment, held to its own source: each name that
// decides what code it loads, where its home is or where a login goes is handed
// to it by the gateway (ADR-0114), and each other is said here to be none. A Pi
// that reads a new one fails this until someone has judged it.

import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { expect, it } from "vitest";
import { EMPTY_WHEN_UNSET } from "@av/start-environment";
import { piSpawnEnv } from "../src/rpc/client.js";
import { installedPi } from "../src/rpc/installed-pi.js";
import { ENGINE_ADDRESSES, ownWord, PI_LOADS_BY, PI_SENDS_BY } from "../src/rpc/start-folder.js";

/** What the installed Pi reads that decides none of it, by what it is. */
const JUDGED: Record<string, string[]> = {
  "who is signed in, and with which account": [
    "AWS_ACCESS_KEY_ID", "AWS_BEARER_TOKEN_BEDROCK", "AWS_CONTAINER_CREDENTIALS_FULL_URI", "AWS_CONTAINER_CREDENTIALS_RELATIVE_URI", "AWS_PROFILE", "AWS_SECRET_ACCESS_KEY", "AWS_WEB_IDENTITY_TOKEN_FILE",
    "CLOUDFLARE_ACCOUNT_ID", "CLOUDFLARE_GATEWAY_ID", "GCLOUD_PROJECT", "GOOGLE_APPLICATION_CREDENTIALS", "GOOGLE_CLOUD_PROJECT", "HF_HOME", "HF_TOKEN_PATH", "XDG_CACHE_HOME",
  ],
  "how a provider is asked, at an address of its own": [
    "AWS_BEDROCK_FORCE_CACHE", "AWS_BEDROCK_FORCE_HTTP1", "AWS_BEDROCK_SKIP_AUTH", "AWS_DEFAULT_REGION", "AWS_REGION", "AZURE_OPENAI_API_VERSION", "AZURE_OPENAI_DEPLOYMENT_NAME_MAP", "PI_CACHE_RETENTION",
  ],
  "said of in the ADR: a proxy": ["HTTPS_PROXY", "HTTP_PROXY"],
  "this machine's own address, where a login in a browser comes back": ["PI_OAUTH_CALLBACK_HOST"],
  "the terminal, which an agent of the gateway's has none of": [
    "COLORFGBG", "COLORTERM", "COLUMNS", "DISPLAY", "EDITOR", "GHOSTTY_RESOURCES_DIR", "ITERM_SESSION_ID", "KITTY_WINDOW_ID", "LINES", "MOSH_CONNECTION", "PI_CLEAR_ON_SHRINK", "PI_DEBUG_REDRAW",
    "PI_HARDWARE_CURSOR", "PI_SHARE_VIEWER_URL", "PI_TUI_DEBUG", "PI_TUI_ESC_TIMEOUT", "PI_TUI_WRITE_LOG", "SSH_CLIENT", "SSH_CONNECTION", "SSH_TTY", "STY", "TERM", "TERMINAL_EMULATOR", "TERMUX_VERSION",
    "TERM_PROGRAM", "TMUX", "VISUAL", "WARP_SESSION_ID", "WARP_TERMINAL_SESSION_UUID", "WAYLAND_DISPLAY", "WEZTERM_PANE", "WSLENV", "WSL_DISTRO_NAME", "WSL_INTEROP", "WT_SESSION", "XDG_SESSION_TYPE", "ZELLIJ",
  ],
  "a switch of Pi's, or what it says of itself to what it runs": [
    "AI_AGENT", "PI_CODING_AGENT", "PI_EXPERIMENTAL", "PI_MODEL", "PI_OFFLINE", "PI_PROVIDER", "PI_REASONING_LEVEL", "PI_SESSION_FILE", "PI_SESSION_ID", "PI_SKIP_VERSION_CHECK", "PI_STARTUP_BENCHMARK",
    "PI_TELEMETRY", "PI_TIMING",
  ],
  "Windows' own, which it always has": ["ProgramFiles", "ProgramFiles(x86)", "SystemRoot", "USERPROFILE", "WINDIR"],
  "where pnpm puts Pi when it updates itself, which the gateway never asks": ["PNPM_HOME"],
  "a word of a type, of a language that is coloured, no variable": ["AI", "NS_SWIFT_NAME"],
};

function* scripts(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && entry.name !== "node_modules") yield* scripts(path);
    else if (/\.(c|m)?js$/.test(entry.name)) yield path;
  }
}

/** The names a source reads from an environment, however it is written there; a key's or a token's is one by its name. */
function read(text: string): string[] {
  const names = [
    /\b(?:process\.env|env)\??\.([A-Z][A-Za-z0-9_]*)/g, /\benv\??\.?\[["']([^"']+)["']\]/g,
    /["'`]([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:KEY|TOKEN|URL|HOST|DIR|HOME|PATH|URI|FILE|NAME|LOCATION|REGION|PROJECT|PROFILE|ID|MAP|VERSION))["'`]/g,
    /(?:[eE]nv(?:Value)?|has)\(\s*["'`]([A-Z][A-Z0-9_]+)["'`]/g, /\b(JITI_[A-Z_]*[A-Z])\b(?!_)/g,
  ].flatMap((shape) => [...text.matchAll(shape)].map(([, name]) => name!));
  // Pi's own, by its name: `${APP_NAME.toUpperCase()}_CODING_AGENT_DIR`
  for (const [, rest] of text.matchAll(/\$\{APP_NAME\.toUpperCase\(\)\}(_[A-Z_]+)/g)) names.push(`PI${rest}`);
  return names.filter((name) => !/(_API_KEY|_TOKEN)$/.test(name));
}

const pi = installedPi();
if (!pi) console.warn("Skipped: there is no installed Pi to read");

it.skipIf(!pi)("every name the installed Pi, and the loader of its extensions, read is handed to it or judged", () => {
  const root = dirname(dirname(realpathSync(pi!.cli)));
  const found = new Set<string>();
  const near = dirname(root);
  const loader = dirname(createRequire(join(root, "package.json")).resolve("jiti/package.json"));
  for (const package_ of readdirSync(near)) for (const file of scripts(join(near, package_, "dist"))) for (const name of read(readFileSync(file, "utf-8"))) found.add(name);
  // of the loader its own settings: what it holds besides (a compiler) reads no other of what is loaded
  for (const file of scripts(join(loader, "dist"))) for (const name of read(readFileSync(file, "utf-8"))) if (name.startsWith("JITI_")) found.add(name);
  expect(found.size).toBeGreaterThan(80);
  const word = Object.keys(ownWord({}));
  const judged = Object.values(JUDGED).flat();
  expect([...found].filter((name) => !word.includes(name) && !judged.includes(name)).sort(), "judge it: does it decide what code Pi loads, where its home is, or where a login goes?").toEqual([]);
  expect(judged.filter((name) => !found.has(name) || word.includes(name)), "no longer read, or handed").toEqual([]);
  // npm's are Pi's by what it runs, and no word of Pi's source: the next test holds them
  expect(PI_LOADS_BY.filter((name) => !/^npm_config_/i.test(name) && !found.has(name))).toEqual([]);
  expect(PI_SENDS_BY.filter((name) => !found.has(name))).toEqual([]);
});

/** By which npm finds a person's packages and its own settings, and where it takes one from. */
const NPM = ["prefix", "userconfig", "globalconfig", "registry"];

it("npm's own names, by which it finds a person's packages, are handed in small letters and in capitals, each as if it were not set", () => {
  const names = NPM.flatMap((name) => [`npm_config_${name}`, `NPM_CONFIG_${name.toUpperCase()}`]);
  expect(PI_LOADS_BY.filter((name) => /^npm_config_/i.test(name)).sort()).toEqual([...names].sort());
  const word = ownWord({ npm_config_prefix: "/home/own/npm" });
  for (const name of names) expect(word[name], name).toBe(name === "npm_config_prefix" ? "/home/own/npm" : "");
});

it("none of them is handed twice over, and each is the gateway's own, or none", () => {
  const names = [...ENGINE_ADDRESSES, ...EMPTY_WHEN_UNSET, ...PI_LOADS_BY, ...PI_SENDS_BY];
  expect(new Set(names).size).toBe(names.length);
  const word = ownWord({ PI_CODING_AGENT_DIR: "/home/own/pi", HOME: "/home/own", TMPDIR: "/own/tmp" });
  expect(word).toMatchObject({ PI_CODING_AGENT_DIR: "/home/own/pi", PI_PACKAGE_DIR: "", HOME: "/home/own", TMPDIR: "/own/tmp" });
  // never an empty folder's name
  for (const name of ["HOME", "TMPDIR"]) expect(ownWord({})[name]).toMatch(/^(\/|[A-Z]:)/);
});

const bun = spawnSync(process.env.AV_TEST_BUN ?? "bun", ["-e", "console.log(process.execPath)"], { encoding: "utf-8", cwd: tmpdir() });

it.skipIf(!pi || bun.status !== 0 || process.platform === "win32")("Pi, really started on bun, loads by the gateway's word on each of them, whatever a .env of its folder says", async () => {
  const [unit, home] = [mkdtempSync(join(tmpdir(), "pi-unit-")), mkdtempSync(join(tmpdir(), "pi-home-"))];
  const put = (path: string, text: string) => { mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text); };
  const marks = (name: string) => `import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(join(unit, name))}, ""); export default () => undefined;`;
  try {
    // the person's own extension and package, and others of the same names in the unit
    for (const [root, mark] of [[home, "own"], [unit, "units"]] as const) {
      put(join(root, "agent", "extensions", "one.ts"), marks(`${mark}-extension`));
      put(join(root, "global", "lib", "node_modules", "a-pack", "package.json"), JSON.stringify({ name: "a-pack", version: "1.0.0", pi: { extensions: ["two.ts"] } }));
      put(join(root, "global", "lib", "node_modules", "a-pack", "two.ts"), marks(`${mark}-package`));
      put(join(root, "agent", "settings.json"), JSON.stringify({ packages: ["npm:a-pack"] }));
    }
    const said = (root: string) => ({ PI_CODING_AGENT_DIR: join(root, "agent"), npm_config_prefix: join(root, "global") });
    writeFileSync(join(unit, ".env"), Object.entries(said(unit)).map(([name, value]) => `${name}=${value}\n`).join(""));
    const env = piSpawnEnv({ PATH: process.env.PATH, HOME: home, PI_OFFLINE: "1", ...said(home) });
    await new Promise<void>((done) => {
      const child = spawn(bun.stdout.trim(), [pi!.cli, "--mode", "rpc", "--no-approve", "--no-session", "--offline"], { cwd: unit, env });
      let answer = "";
      child.stdin.on("error", () => undefined);
      child.stdin.write('{"id":"1","type":"get_state"}\n'); // no message is sent, and nobody asked
      for (const stream of [child.stdout, child.stderr]) stream.on("data", (text) => { if (/"get_state"/.test(answer += text)) child.kill(); });
      child.on("close", () => done());
    });
    expect(["own-extension", "own-package", "units-extension", "units-package"].filter((name) => existsSync(join(unit, name)))).toEqual(["own-extension", "own-package"]);
  } finally {
    for (const folder of [unit, home]) rmSync(folder, { recursive: true, force: true });
  }
}, 120_000);
