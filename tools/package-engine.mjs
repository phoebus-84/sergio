#!/usr/bin/env node
// ---------------------------------------------------------------------------
// The engine package: Sergio as one folder that runs on a machine with nothing
// installed (ADR-0062).
// ---------------------------------------------------------------------------
// What the installer does on a person's machine — a checkout at a release,
// the runtimes, `bun install` — done once here, for one system, and packed:
//
//   sergio-engine-<version>-<platform>-<arch>/
//     engine.json     what this is: release, commit, contracts, system, how to start it,
//                     and on Windows the links sergio makes at its first start
//     runtime/        the Node this was built with, and its licence
//     app/            the repository at that commit, installed and built
//
// Something that embeds Sergio (a desktop application) unpacks it, reads
// engine.json and starts `commands.sergio`; it needs no Node, no Bun and no
// checkout. Not in it, and found or fetched on the machine as they are today:
// git, FFmpeg, Blender, the voice's Python, and the browser videos are drawn
// with, downloaded at the first render into app/packages/remotion-composer, or
// into the person's ~/.cache/sergio/browser when the package cannot be written
// (packages/remotion-composer/browser/places.mjs; SERGIO_BROWSER_DIR names
// another folder). On Windows the package has to be writable all the same:
// `sergio` makes the links there.
//
//   node tools/package-engine.mjs [--out=<folder>] [--ref=<commit>]
//                                 [--no-archive] [--no-verify] [--render] [--keep]
//                                 [--without-links]
//
// It packs the system it runs on: the native parts of the dependencies are
// that system's, so each system's package is built on that system
// (.github/workflows/engine-package.yml). It needs git, bun and tar.
//
// Before it reports a package it unpacks the archive somewhere else and, on a
// PATH where node, bun, npm and npx are missing, asks the engine for its
// version, makes a studio folder, lists the tools over MCP, reads a character
// with them and starts the gateway. The check fails if the engine tried to start any of them. With
// --render it also makes the first render (tools/first-render.mjs: FFmpeg on
// PATH, and Remotion's browser downloaded), which is how a system is measured.
// ---------------------------------------------------------------------------

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmodSync,
  copyFileSync,
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
  appendFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expandWorkspaces } from "./workspaces.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/** Programs whose presence on PATH would hide that the package needs them. */
const RUNTIMES = ["node", "bun", "bunx", "npm", "npx", "tsx"];

// ── What the package is for ────────────────────────────────────────────────

/** The system a package is built on, in Node's words; libc only on Linux. */
export function currentTarget(proc = process) {
  let libc = null;
  if (proc.platform === "linux") {
    libc = proc.report?.getReport?.().header?.glibcVersionRuntime ? "glibc" : "musl";
  }
  return { platform: proc.platform, arch: proc.arch, libc };
}

/** `sergio-engine-0.4.2-darwin-arm64`; musl is said, glibc is the Linux that is meant. */
export function packageName(version, target) {
  const libc = target.libc === "musl" ? "-musl" : "";
  return `sergio-engine-${version}-${target.platform}-${target.arch}${libc}`;
}

/** npm's rule for `os` and `cpu`: a list of names, or of names to refuse (`!win32`). */
function allows(list, value) {
  if (!Array.isArray(list) || list.length === 0) return true;
  const refused = list.filter((entry) => typeof entry === "string" && entry.startsWith("!")).map((entry) => entry.slice(1));
  const named = list.filter((entry) => typeof entry === "string" && !entry.startsWith("!"));
  if (refused.includes(value)) return false;
  return named.length === 0 || named.includes(value);
}

/**
 * Whether a dependency's own manifest says it runs on the target. A package
 * manager installs the native parts of several systems side by side (Bun
 * keeps glibc and musl builds together); the ones for another system are
 * dead weight in a package made for one.
 */
export function runsOn(pkg, target) {
  if (!allows(pkg.os, target.platform)) return false;
  if (!allows(pkg.cpu, target.arch)) return false;
  if (target.libc && Array.isArray(pkg.libc) && pkg.libc.length > 0 && !pkg.libc.includes(target.libc)) return false;
  return true;
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf-8"));
  } catch {
    return null;
  }
}

/**
 * Installed packages under `nodeModules` that their manifests say cannot run
 * on the target. Links are not followed: a workspace linked into node_modules
 * is the application's own code.
 */
export function foreignPackages(nodeModules, target) {
  const found = [];
  const visitPackage = (dir) => {
    const pkg = readJson(join(dir, "package.json"));
    if (!pkg) return;
    if (!runsOn(pkg, target)) {
      found.push(dir);
      return;
    }
    visitModules(join(dir, "node_modules"));
  };
  const visitModules = (dir) => {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith(".")) continue;
      const path = join(dir, entry.name);
      if (!entry.name.startsWith("@")) {
        visitPackage(path);
        continue;
      }
      for (const scoped of readdirSync(path, { withFileTypes: true })) {
        if (scoped.isDirectory()) visitPackage(join(path, scoped.name));
      }
    }
  };
  visitModules(nodeModules);
  return found.sort();
}

/**
 * Each workspace as `app/node_modules` reaches it. A package manager links a
 * workspace into node_modules under its name, and the code counts on the link:
 * a module imported as `@studio/agent/…` finds the engine's root from its own
 * real path. `is` says what is there: "the workspace" (a link that leads to
 * it), or what was found instead (a copy, a link that leads elsewhere,
 * nothing), which an archive can make of a link on its way to another machine.
 */
export function workspaceLinks(app) {
  const workspaces = expandWorkspaces(app, readJson(join(app, "package.json"))?.workspaces ?? []);
  return workspaces.flatMap((workspace) => {
    const name = readJson(join(app, workspace, "package.json"))?.name;
    if (!name) return [];
    const path = join(app, "node_modules", ...name.split("/"));
    let is;
    try {
      if (!lstatSync(path).isSymbolicLink()) is = "a copy, not a link";
      else {
        const target = readlinkSync(path);
        let leads = null;
        try {
          leads = realpathSync.native(path);
        } catch {
          // A link whose target is not there.
        }
        if (leads === null) is = `a link to ${target}, which is not there`;
        else is = leads === realpathSync.native(join(app, workspace)) ? "the workspace" : `a link to ${target}`;
      }
    } catch (error) {
      is = error?.code === "ENOENT" ? "missing" : `unreadable (${error?.code ?? error})`;
    }
    return [{ name, workspace, is }];
  });
}

/** Fail with what each workspace is in node_modules when one is not the workspace itself. */
function assertWorkspacesLinked(app, where) {
  const links = workspaceLinks(app);
  const wrong = links.filter((link) => link.is !== "the workspace");
  if (wrong.length === 0) return links.length;
  throw new Error(`${where}, ${wrong.length} of ${links.length} workspaces are not what node_modules reaches under their name:\n${wrong.map((link) => `  node_modules/${link.name} (${link.workspace}): ${link.is}`).join("\n")}`);
}

/**
 * Take the workspaces' links out of `<dir>/app/node_modules` and say what they
 * were, relative to the package's folder: what a Windows package lists in its
 * manifest instead of carrying. There a workspace is linked with a junction,
 * which holds an absolute path, so the archive would carry the path of the
 * folder it was packed from. `sergio` makes them again where the package is
 * unpacked (studio/agent/cli/engine.mjs, ensurePackageLinks).
 */
export function unlinkWorkspaces(dir) {
  const app = join(dir, "app");
  return workspaceLinks(app).map(({ name, workspace }) => {
    const path = join(app, "node_modules", ...name.split("/"));
    // The link, never what it leads to.
    try {
      unlinkSync(path);
    } catch {
      rmdirSync(path);
    }
    return { path: `app/node_modules/${name}`, target: `app/${workspace.replaceAll("\\", "/")}` };
  });
}

/**
 * PATH without the directories that hold a Node, a Bun or their package
 * runners: the machine the package is for has none, so a check that found
 * one would prove nothing.
 */
export function pathWithoutRuntimes(pathValue, platform = process.platform, exists = existsSync) {
  const suffixes = platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  return (pathValue ?? "")
    .split(platform === "win32" ? ";" : ":")
    .filter((dir) => dir && !RUNTIMES.some((name) => suffixes.some((suffix) => exists(join(dir, name + suffix)))))
    .join(platform === "win32" ? ";" : ":");
}

/**
 * A PATH for checking a package as on a machine without Node or Bun, and what
 * the engine tried to start from it all the same. Elsewhere than Windows the
 * names resolve first to stand-ins that fail and write themselves down, so a
 * directory that holds git beside node keeps its git; on Windows, where a
 * stand-in would need to be an executable, the directories are left out.
 */
export function pathForCheck(scratch, platform = process.platform, pathValue = process.env.PATH) {
  if (platform === "win32") return { path: pathWithoutRuntimes(pathValue, platform), called: () => [] };
  const dir = join(scratch, "no-runtimes");
  const log = join(scratch, "runtimes-called.log");
  mkdirSync(dir, { recursive: true });
  for (const name of RUNTIMES) {
    writeFileSync(join(dir, name), `#!/bin/sh\necho "${name} $*" >> '${log}'\necho "${name}: not on this machine" >&2\nexit 127\n`, { mode: 0o755 });
  }
  return {
    path: `${dir}:${pathValue ?? ""}`,
    called: () => (existsSync(log) ? readFileSync(log, "utf-8").trim().split("\n") : []),
  };
}

/** The manifest a package carries: what something that embeds it reads first. */
export function engineManifest({ version, commit, contracts, target, node, links = [] }) {
  return {
    manifest: 1,
    name: "sergio-engine",
    version,
    commit,
    contracts,
    platform: target.platform,
    arch: target.arch,
    ...(target.libc ? { libc: target.libc } : {}),
    node,
    // Argument lists, relative to the package's folder. Sergio's own
    // commands follow: `version`, `init <folder>`, `mcp`, `gateway <config>`.
    commands: {
      sergio: [target.platform === "win32" ? "runtime/node.exe" : "runtime/node", "app/bin/sergio"],
    },
    // Links the archive does not carry (a Windows package's workspaces in
    // node_modules): `sergio` makes them at its first start.
    ...(links.length > 0 ? { links } : {}),
  };
}

/**
 * Where the Claude Agent SDK keeps the Claude Code binary for a system: the
 * agent the gateway runs with AVG_AGENT_BACKEND=claude, and the largest thing
 * in the package. Relative to app/node_modules.
 */
export function claudeBinary(target) {
  const libc = target.libc === "musl" ? "-musl" : "";
  return `@anthropic-ai/claude-agent-sdk-${target.platform}-${target.arch}${libc}/${target.platform === "win32" ? "claude.exe" : "claude"}`;
}

/** `<hex>  <name>`, the line `sha256sum -c` and `shasum -a 256 -c` read. */
export function checksumLine(hex, name) {
  return `${hex}  ${name}\n`;
}

export function sha256(file) {
  return new Promise((done, fail) => {
    const hash = createHash("sha256");
    createReadStream(file)
      .on("data", (chunk) => hash.update(chunk))
      .on("error", fail)
      .on("end", () => done(hash.digest("hex")));
  });
}

// ── Building ───────────────────────────────────────────────────────────────

/** Remove a scratch folder; on Windows a process that just ended can still hold a file in it. */
function discard(path) {
  try {
    rmSync(path, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  } catch (error) {
    process.stderr.write(`package-engine: ${path} was not removed (${error instanceof Error ? error.message : String(error)})\n`);
  }
}

function say(line) {
  process.stdout.write(`${line}\n`);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.error) throw new Error(`${command} could not be started: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} ended with ${result.status ?? result.signal}`);
  return result;
}

function capture(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], ...options });
  if (result.error) throw new Error(`${command} could not be started: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} ended with ${result.status}: ${result.stderr.trim()}`);
  return result.stdout.trim();
}

/** Megabytes under a folder, links not followed. */
export function megabytes(path) {
  let bytes = 0;
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) bytes += statSync(full).size;
    }
  };
  if (statSync(path).isDirectory()) walk(path);
  else bytes = statSync(path).size;
  return Math.round(bytes / (1024 * 1024));
}

/** Node's licence, which goes wherever its binary goes. */
function nodeLicence(execPath) {
  const bin = dirname(realpathSync(execPath));
  return [join(bin, "LICENSE"), join(bin, "..", "LICENSE"), join(bin, "..", "share", "doc", "node", "LICENSE")].find((file) => existsSync(file)) ?? null;
}

function stage({ out, ref, target, withoutLinks }) {
  const commit = capture("git", ["-C", ROOT, "rev-parse", "--short=12", `${ref}^{commit}`]);
  const version = JSON.parse(capture("git", ["-C", ROOT, "show", `${ref}:package.json`])).version;
  const contracts = JSON.parse(capture("git", ["-C", ROOT, "show", `${ref}:studio/contracts/package.json`])).version;
  const name = packageName(version, target);
  const dir = join(out, name);
  const app = join(dir, "app");

  if (capture("git", ["-C", ROOT, "status", "--porcelain"]) !== "") {
    say(`Note: the working tree has changes that are not committed; the package is ${ref} (${commit}) without them.`);
  }

  rmSync(dir, { recursive: true, force: true });
  mkdirSync(app, { recursive: true });

  // The files of that commit, and nothing a working tree has gathered (a
  // library, an .env, a gateway token). tar is given relative names only: a
  // drive letter's colon reads as a remote host to GNU tar.
  say(`Sergio ${version} (${commit}) for ${target.platform}-${target.arch}${target.libc ? ` (${target.libc})` : ""}`);
  run("git", ["-C", ROOT, "archive", "--format=tar", "-o", join(dir, "tracked.tar"), commit]);
  run("tar", ["-xf", "tracked.tar", "-C", "app"], { cwd: dir });
  rmSync(join(dir, "tracked.tar"));

  // The install a person's machine does, postinstall included (the skills
  // composed, the workspaces others import built).
  say("Installing the dependencies (bun install) …");
  run("bun", ["install", "--frozen-lockfile"], { cwd: app });

  const workspaces = expandWorkspaces(app, readJson(join(app, "package.json"))?.workspaces ?? []);
  const foreign = [join(app, "node_modules"), ...workspaces.map((workspace) => join(app, workspace, "node_modules"))]
    .flatMap((modules) => foreignPackages(modules, target));
  let freed = 0;
  for (const path of foreign) {
    freed += megabytes(path);
    rmSync(path, { recursive: true, force: true });
  }
  if (foreign.length > 0) {
    say(`Left out ${foreign.length} package(s) built for another system (${freed} MB): ${foreign.map((path) => relative(join(app, "node_modules"), path).replaceAll("\\", "/")).join(", ")}`);
  }

  assertWorkspacesLinked(app, "after the install");

  const runtime = join(dir, "runtime");
  mkdirSync(runtime);
  const node = join(runtime, target.platform === "win32" ? "node.exe" : "node");
  copyFileSync(realpathSync(process.execPath), node);
  chmodSync(node, 0o755);
  const licence = nodeLicence(process.execPath);
  if (!licence) throw new Error(`Node's LICENSE was not found beside ${process.execPath}: a package that carries Node carries its licence. Build with a Node from nodejs.org (actions/setup-node, mise).`);
  copyFileSync(licence, join(runtime, "LICENSE"));

  // Last, when nothing more is installed or built through them.
  const links = withoutLinks ? unlinkWorkspaces(dir) : [];
  if (links.length > 0) say(`Left out the links of ${links.length} workspaces in node_modules: engine.json lists them, and sergio makes them where the package is unpacked.`);

  const manifest = engineManifest({ version, commit, contracts, target, node: process.versions.node, links });
  writeFileSync(join(dir, "engine.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return { name, dir, manifest };
}

// ── Checking what was built ────────────────────────────────────────────────

function freePort() {
  return new Promise((done, fail) => {
    const server = createServer();
    server.on("error", fail);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

function stop(child) {
  return new Promise((done) => {
    if (child.exitCode !== null || child.signalCode !== null) return done();
    child.once("exit", () => done());
    child.kill();
    setTimeout(() => child.kill("SIGKILL"), 5000).unref();
  });
}

/**
 * Do `work` with `sergio mcp` started, asked the way a harness asks: it is
 * handed `ask(method, params)`, which gives the answer's result.
 */
async function askingMcp(command, options, work) {
  const child = spawn(command[0], [...command.slice(1), "mcp"], { ...options, stdio: ["pipe", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", (chunk) => (stderr += chunk));
  const waiting = new Map();
  let ended = null;
  const end = (why) => {
    ended ??= new Error(`sergio mcp ${why}. It wrote:\n${stderr.slice(-2000)}`);
    for (const { fail } of waiting.values()) fail(ended);
  };
  child.on("error", (error) => end(`did not start: ${error.message}`));
  child.on("exit", (code) => end(`ended with ${code} before it answered`));
  child.stdin.on("error", () => {}); // it ended: said by its exit
  let buffer = "";
  child.stdout.on("data", (chunk) => {
    buffer += chunk;
    let at;
    while ((at = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, at).trim();
      buffer = buffer.slice(at + 1);
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.error) waiting.get(message.id)?.fail(new Error(`sergio mcp refused ${waiting.get(message.id).method}: ${message.error.message}`));
      else waiting.get(message.id)?.done(message.result);
    }
  });
  const send = (message) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  let id = 0;
  const ask = async (method, params = {}) => {
    if (ended) throw ended;
    const mine = ++id;
    let timer;
    try {
      return await new Promise((done, fail) => {
        waiting.set(mine, { method, done, fail });
        timer = setTimeout(() => fail(new Error(`sergio mcp did not answer ${method} in 180 s. It wrote:\n${stderr.slice(-2000)}`)), 180_000);
        send({ id: mine, method, params });
      });
    } finally {
      clearTimeout(timer);
      waiting.delete(mine);
    }
  };
  try {
    await ask("initialize", { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "package-engine", version: "1" } });
    send({ method: "notifications/initialized" });
    return await work(ask);
  } finally {
    child.removeAllListeners("exit");
    await stop(child);
  }
}

/** The tools `sergio mcp` lists. */
const listTools = (command, options) =>
  askingMcp(command, options, async (ask) => ((await ask("tools/list"))?.tools ?? []).map((tool) => tool.name));

/**
 * A character made in `library` and read back by the engine's own tools, then
 * read again with one of its documents gone, which the reading has to say: a
 * package whose reader of characters is not whole fails here, and not at the
 * first person who has one.
 */
export async function readsACharacter(command, options, library) {
  const [owner, id, name] = ["package-check", "somebody", "Somebody"];
  mkdirSync(join(library, owner), { recursive: true });
  await askingMcp(command, { ...options, env: { ...options.env, AVG_LIBRARY_ROOT: library } }, async (ask) => {
    const call = async (tool, params) => {
      const answer = await ask("tools/call", { name: tool, arguments: params });
      const said = (answer?.content ?? []).map((part) => part.text ?? "").join("\n");
      if (answer?.isError) throw new Error(`${tool} failed: ${said}`);
      return said;
    };
    await call("pva_create_character", { owner, id, name });
    const read = await call("pva_characters", { owner, id });
    if (!read.includes(`${name} (${owner}/${id})`) || read.includes("❌")) throw new Error(`pva_characters did not read the character just made. It said:\n${read}`);
    rmSync(join(library, owner, "characters", id, "backstory.md"));
    const spoiled = await call("pva_characters", { owner, id });
    if (!spoiled.includes("missing-document")) throw new Error(`pva_characters did not say that a document of the character is gone. It said:\n${spoiled}`);
  });
}

/** What the gateway says it is at `/`, once it answers at `/health`, and the tools it runs for the operator. */
async function gatewayAnswers(command, options, scratch, library) {
  const port = await freePort();
  const tokenFile = join(scratch, "gateway-token");
  const config = join(scratch, "gateway.json");
  writeFileSync(config, JSON.stringify({
    port,
    libraryRoots: [library],
    token: { file: tokenFile },
    operatorKey: { file: join(scratch, "operator-key") },
  }));
  const child = spawn(command[0], [...command.slice(1), "gateway", config], { ...options, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (output += chunk));
  let ended = null;
  child.on("exit", (code) => (ended = code ?? -1));
  try {
    const deadline = Date.now() + 180_000;
    for (;;) {
      if (ended !== null) throw new Error(`sergio gateway ended with ${ended}. It wrote:\n${output.slice(-2000)}`);
      if (Date.now() > deadline) throw new Error(`sergio gateway did not answer in 180 s. It wrote:\n${output.slice(-2000)}`);
      try {
        const health = await fetch(`http://127.0.0.1:${port}/health`);
        if (health.ok) break;
      } catch {
        // Not listening yet.
      }
      await new Promise((wait) => setTimeout(wait, 500));
    }
    const token = readFileSync(tokenFile, "utf-8").trim();
    const root = await fetch(`http://127.0.0.1:${port}/`, { headers: { authorization: `Bearer ${token}` } });
    if (!root.ok) throw new Error(`the gateway answered ${root.status} at /: ${(await root.text()).slice(0, 1000)}\nIt wrote:\n${output.slice(-2000)}`);
    // The agent's tools, loaded in the gateway's own process (ADR-0085): a package that left one of their parts out fails here.
    const tools = await fetch(`http://127.0.0.1:${port}/api/tools`, { headers: { authorization: `Bearer ${token}` } });
    if (!tools.ok) throw new Error(`the gateway answered ${tools.status} at /api/tools: ${(await tools.text()).slice(0, 1000)}\nIt wrote:\n${output.slice(-2000)}`);
    return { root: await root.json(), tools: (await tools.json()).tools.length };
  } finally {
    await stop(child);
  }
}

/**
 * Start the package the way an application would, on a machine without Node:
 * from the folder it was unpacked in, by the command its manifest names.
 */
export async function verify(dir, { render = false } = {}) {
  const manifest = readJson(join(dir, "engine.json"));
  if (!manifest) throw new Error(`no engine.json in ${dir}`);
  const command = manifest.commands.sergio.map((part, index) => (index < 2 ? join(dir, ...part.split("/")) : part));
  const scratch = mkdtempSync(join(tmpdir(), "sergio-engine-check-"));
  const home = join(scratch, "home");
  const studio = join(scratch, "studio");
  mkdirSync(home);
  const bare = pathForCheck(scratch);
  const env = {
    ...process.env,
    PATH: bare.path,
    HOME: home,
    USERPROFILE: home,
  };
  for (const key of Object.keys(env)) {
    // Path on Windows; and nothing of the session this may be run from.
    if (key.toUpperCase() === "PATH" && key !== "PATH") env[key] = env.PATH;
    if (/^(AVG_|SERGIO_|CLAUDE_|VSG_)/.test(key)) delete env[key];
  }
  const options = { env, cwd: scratch };
  const steps = [];
  const timed = async (label, work) => {
    const start = Date.now();
    const result = await work();
    steps.push({ label, seconds: Math.round((Date.now() - start) / 100) / 10 });
    return result;
  };

  try {
    const version = await timed("sergio version", () => capture(command[0], [...command.slice(1), "version"], options));
    const expected = `sergio ${manifest.version} (${manifest.commit})`;
    if (!version.startsWith(expected)) throw new Error(`sergio version said "${version.split("\n")[0]}", not "${expected}"`);

    await timed("sergio init", () => capture(command[0], [...command.slice(1), "init", studio, "--only=claude-code"], options));
    if (!existsSync(join(studio, "library"))) throw new Error("sergio init made no library in the studio folder");

    // After the first command that needs them, not after `sergio version`:
    // saying which engine this is makes no links (it has to answer in a folder
    // that cannot be written), so a package that carries none has none until
    // then.
    assertWorkspacesLinked(join(dir, "app"), "in the package as unpacked, after sergio's first command");

    const tools = await timed("sergio mcp, tools listed", () => listTools(command, { env, cwd: studio }));
    if (!tools.some((name) => name.startsWith("pva_"))) throw new Error(`sergio mcp listed no pva_ tool (${tools.length} tools)`);

    await timed("a character, made and read by the tools", () => readsACharacter(command, { env, cwd: studio }, join(scratch, "characters")));

    const { root, tools: operatorTools } = await timed("sergio gateway, answering, the operator's tools loaded", () => gatewayAnswers(command, { env, cwd: scratch }, scratch, join(studio, "library")));
    const said = `${root.engine?.version} (${root.engine?.commit}), contracts ${root.contracts}`;
    const meant = `${manifest.version} (${manifest.commit}), contracts ${manifest.contracts}`;
    if (operatorTools === 0) throw new Error("the gateway lists no tool the operator may run");
    if (said !== meant) throw new Error(`the gateway says it is ${said}; the manifest says ${meant}`);

    const claude = join(dir, "app", "node_modules", ...claudeBinary(manifest).split("/"));
    const claudeVersion = await timed("the agent's Claude binary", () => capture(claude, ["--version"], options));

    if (render) {
      const library = join(scratch, "library");
      await timed("first render, with the browser download", () =>
        run(command[0], [join(dir, "app", "tools", "first-render.mjs")], { env: { ...env, AVG_LIBRARY_ROOT: library }, cwd: scratch, stdio: ["ignore", "inherit", "inherit"] }));
      const demos = join(library, "_demos");
      const made = existsSync(demos) && readdirSync(demos).some((name) => existsSync(join(demos, name, "hello.mp4")));
      if (!made) throw new Error("the first render left no hello.mp4");
    }

    const called = bare.called();
    if (called.length > 0) throw new Error(`the engine started what the machine it is for does not have: ${[...new Set(called)].join("; ")}`);

    return { steps, tools: tools.length, claude: claudeVersion.split("\n")[0] };
  } finally {
    discard(scratch);
  }
}

// ── The command ────────────────────────────────────────────────────────────

function parse(argv) {
  const options = { out: join(tmpdir(), "sergio-engine"), ref: "HEAD", archive: true, verify: true, render: false, keep: false, withoutLinks: process.platform === "win32" };
  for (const arg of argv) {
    if (arg.startsWith("--out=")) options.out = resolve(arg.slice("--out=".length));
    else if (arg.startsWith("--ref=")) options.ref = arg.slice("--ref=".length);
    else if (arg === "--no-archive") options.archive = false;
    else if (arg === "--no-verify") options.verify = false;
    else if (arg === "--render") options.render = true;
    else if (arg === "--keep") options.keep = true;
    else if (arg === "--without-links") options.withoutLinks = true;
    else if (arg === "--help" || arg === "-h") options.help = true;
    else throw new Error(`unknown option ${arg} (see --help)`);
  }
  return options;
}

async function main(argv) {
  const options = parse(argv);
  if (options.help) {
    say("Usage: node tools/package-engine.mjs [--out=<folder>] [--ref=<commit>] [--no-archive] [--no-verify] [--render] [--keep] [--without-links]");
    say("  Packs Sergio at a commit (HEAD), installed, with the Node it runs on, for this system,");
    say("  and checks the package starts on a PATH without Node or Bun.");
    say("  --render also makes the first render from it (FFmpeg on PATH, a browser downloaded).");
    say("  --no-archive leaves the folder and makes no .tar.gz; --keep leaves the folder beside the .tar.gz.");
    say("  --without-links packs as on Windows, where it is the rule: the workspaces' links in node_modules");
    say("  are listed in engine.json and sergio makes them at its first start.");
    return;
  }
  const target = currentTarget();
  mkdirSync(options.out, { recursive: true });
  const started = Date.now();
  const { name, dir, manifest } = stage({ out: options.out, ref: options.ref, target, withoutLinks: options.withoutLinks });
  const unpacked = megabytes(dir);
  const report = [`| ${name} | |`, "|---|---|", `| unpacked | ${unpacked} MB |`];

  let archive = null;
  if (options.archive) {
    archive = join(options.out, `${name}.tar.gz`);
    say(`Packing ${name}.tar.gz …`);
    run("tar", ["-czf", `${name}.tar.gz`, name], { cwd: options.out });
    const hex = await sha256(archive);
    writeFileSync(`${archive}.sha256`, checksumLine(hex, `${name}.tar.gz`));
    report.push(`| ${name}.tar.gz | ${megabytes(archive)} MB |`, `| sha256 | \`${hex}\` |`);
  }
  report.push(`| built in | ${Math.round((Date.now() - started) / 1000)} s |`);

  // Before the check, not after: a link in the archive that led back into the
  // folder it was packed from would pass here and nowhere else.
  if (archive && !options.keep) discard(dir);

  if (options.verify) {
    // The archive, unpacked somewhere else: what an application will have.
    let checked = dir;
    let unpackedAt = null;
    if (archive) {
      unpackedAt = mkdtempSync(join(options.out, "check-"));
      run("tar", ["-xzf", `../${name}.tar.gz`], { cwd: unpackedAt });
      checked = join(unpackedAt, name);
    }
    say("Checking it with no Node or Bun on PATH …");
    try {
      const { steps, tools, claude } = await verify(checked, { render: options.render });
      for (const step of steps) report.push(`| ${step.label} | ${step.seconds} s |`);
      report.push(`| tools over MCP | ${tools} |`, `| Claude binary | ${claude} |`);
    } finally {
      if (unpackedAt) discard(unpackedAt);
    }
  }

  say("");
  say(report.join("\n"));
  say("");
  say(archive ? `${archive}\n${archive}.sha256` : dir);
  say(`Node ${manifest.node}, contracts ${manifest.contracts}.`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${report.join("\n")}\n\n`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    process.stderr.write(`package-engine: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
