// ---------------------------------------------------------------------------
// sergio — the command a harness starts
// ---------------------------------------------------------------------------
// Claude Code, Codex and Pi start Sergio in a person's studio folder, not in
// this repository. This command runs the studio from that folder: the library
// is <studio>/library unless AVG_LIBRARY_ROOT says otherwise, and the
// checkout it runs from is only where the code is.
//
//   sergio init [folder]   make a studio folder and turn Sergio on there
//   sergio update          move this checkout to the newest release
//   sergio mcp             the studio's tools over MCP on stdio
//   sergio machines …      the operator's rented machines: leases, leftovers,
//                          prepared images (cli/machines.ts)
//   sergio meaning …       the model media are found by meaning with: install
//                          it, try it on a folder (cli/meaning.ts)
//   sergio gateway <cfg>   the gateway, from a configuration file
//   sergio hook <name>     a Claude Code hook: session-start, inbox
//   sergio statusline      Claude Code's status line, from the server's status
//   sergio version         this engine's version, commit and path
//
// The studio folder is $SERGIO_STUDIO_DIR, else $CLAUDE_PROJECT_DIR, else the
// directory the command was started in.
// ---------------------------------------------------------------------------

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { engineRoot, engineVersion, ensurePackageLinks } from "./engine.mjs";
import { init } from "./init.mjs";
import { update } from "./update.mjs";

const USAGE = `Usage:
  sergio init [folder]   make folder a studio and turn Sergio on there only
                         (--library=<path> links an existing library;
                          --only=claude-code,pi,codex turns on just those)
  sergio update          move this checkout to the newest release, reinstall,
                         and say what changed (--to=vX.Y.Z for another one)
  sergio mcp             serve the studio's tools over MCP on stdio
  sergio machines        list, stop and settle rented machines; build and delete
                         prepared images (sergio machines help says how)
  sergio meaning         install the model that finds media by what they
                         show, and measure it (sergio meaning help says how)
  sergio gateway <config.json>
                         run the gateway (what the browser studio and other
                         clients talk to) from a configuration file that names
                         token.file, operatorKey.file and libraryRoots;
                         relative paths in it start at the file's folder
  sergio hook <name>     run a Claude Code hook (session-start, inbox)
  sergio statusline      print Claude Code's status line for this studio
  sergio version         say which engine this is
`;

const AGENT = join(engineRoot(), "studio", "agent");

/** Move into the studio folder the harness named, when it named one that exists. */
async function enterStudio(env = process.env) {
  // Before the folder is left: what the files of the one this was started in name is found now (ADR-0114).
  // Asked for here, so that the version and the usage are said also where the engine is not whole.
  const { alsoStartsIn } = await import(pathToFileURL(join(engineRoot(), "packages", "start-environment", "src", "index.mjs")).href);
  for (const candidate of [env.SERGIO_STUDIO_DIR, env.CLAUDE_PROJECT_DIR]) {
    // A harness that does not expand ${…} passes the placeholder itself.
    if (!candidate || candidate.includes("${")) continue;
    if (existsSync(candidate) && statSync(candidate).isDirectory()) {
      alsoStartsIn(candidate);
      process.chdir(candidate);
      return;
    }
    process.stderr.write(`sergio: studio folder ${candidate} does not exist; staying in ${process.cwd()}\n`);
    return;
  }
}

/** Load TypeScript the way the repository's own scripts do. */
async function typescript() {
  if (process.versions.bun) return; // bun reads TypeScript by itself, and finds each module from where it is
  const { register } = await import("tsx/esm/api");
  // no tsconfig.json of the folder it starts in: that one could say where our own imports are found (ADR-0114)
  register({ tsconfig: false });
}

async function mcp() {
  await enterStudio();
  await typescript();
  const server = await import(pathToFileURL(join(AGENT, "mcp", "server.ts")).href);
  await server.main();
}

/** `sergio machines …`: run in the studio folder, on its library, as the tools would. */
async function machines(args) {
  await enterStudio();
  await typescript();
  const command = await import(pathToFileURL(join(AGENT, "cli", "machines.ts")).href);
  const code = await command.machinesCommand(args);
  // written out before leaving: a provider's connection left open must not keep the command waiting
  await Promise.all([process.stdout, process.stderr].map((s) => new Promise((done) => s.write("", done))));
  process.exit(code);
}

/** `sergio meaning …`: about this machine's model, whatever the studio folder. Paths are from where it was typed. */
async function meaning(args) {
  await typescript();
  const command = await import(pathToFileURL(join(AGENT, "cli", "meaning.ts")).href);
  process.exitCode = await command.meaningCommand(args);
}

/**
 * What a configuration has to name for `sergio gateway`. The gateway's
 * defaults make the token and the operator key in the directory it was started
 * in and serve that directory as the library: here, a studio folder, where the
 * agent reads.
 */
const GATEWAY_NAMES = [
  ["token.file", (settings) => typeof settings?.token?.file === "string" && settings.token.file !== ""],
  ["operatorKey.file", (settings) => typeof settings?.operatorKey?.file === "string" && settings.operatorKey.file !== ""],
  ["libraryRoots", (settings) => Array.isArray(settings?.libraryRoots) && settings.libraryRoots.length > 0],
];

/**
 * The gateway, started by whoever has the engine and nothing else: no checkout
 * to `cd` into, no `npx`. The configuration is required, and so are the token's
 * file, the operator key's file and the library roots in it (GATEWAY_NAMES).
 * Its relative paths are read from the configuration's folder, not from the
 * directory this was started in. The gateway's own entry (`index.ts`) keeps
 * its defaults and its paths from where it runs.
 */
async function gateway(args) {
  const [config] = args;
  if (!config || config.startsWith("-")) {
    process.stderr.write(`sergio gateway: name a configuration file (docs/running.md, "Agent plus gateway plus web studio")\n\n${USAGE}`);
    process.exitCode = 2;
    return;
  }
  const file = resolve(config);
  if (!existsSync(file)) {
    process.stderr.write(`sergio gateway: no configuration file at ${file}\n`);
    process.exitCode = 2;
    return;
  }
  let settings;
  try {
    settings = JSON.parse(readFileSync(file, "utf-8"));
  } catch (error) {
    process.stderr.write(`sergio gateway: ${file} could not be read as JSON (${error instanceof Error ? error.message : String(error)})\n`);
    process.exitCode = 2;
    return;
  }
  const missing = GATEWAY_NAMES.filter(([, named]) => !named(settings)).map(([key]) => key);
  if (missing.length > 0) {
    process.stderr.write(
      `sergio gateway: ${file} does not name ${missing.join(", ")}: say where the token and the operator key are kept ` +
        `(outside any studio folder) and which libraries to serve; relative paths start at the configuration's folder ` +
        `(docs/running.md, "Agent plus gateway plus web studio")\n`,
    );
    process.exitCode = 2;
    return;
  }
  await typescript();
  const entry = await import(pathToFileURL(join(engineRoot(), "studio", "gateway", "src", "main.ts")).href);
  try {
    await entry.main(file, { relativeTo: dirname(file) });
  } catch (error) {
    process.stderr.write(`sergio gateway: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}

async function hook(name) {
  try {
    await enterStudio();
    if (name === "inbox") {
      const inbox = await import(pathToFileURL(join(AGENT, "claude", "inbox-hook.mjs")).href);
      inbox.main();
    } else if (name === "session-start") {
      await typescript();
      const start = await import(pathToFileURL(join(AGENT, "claude", "session-start.ts")).href);
      await start.main();
    } else {
      process.stderr.write(`sergio: no hook named ${name ?? "(none)"}\n\n${USAGE}`);
      process.exitCode = 2;
      return;
    }
  } catch {
    // A hook is advisory: never block a session or a prompt over it.
  }
  // A probe left open (a slow gateway) must not keep the harness waiting.
  process.exit(process.exitCode ?? 0);
}

async function statusline() {
  const line = await import(pathToFileURL(join(AGENT, "claude", "statusline.mjs")).href);
  line.main();
}

function version() {
  const root = engineRoot();
  const { version: v, commit } = engineVersion(root);
  process.stdout.write(`sergio ${v}${commit ? ` (${commit})` : ""}\n${root}\n`);
}

const [command, ...rest] = process.argv.slice(2);

// In a Windows engine package the workspaces are linked into node_modules
// here, not in the archive (ADR-0062); the commands below import through
// them. Saying which engine this is and how to use it imports nothing of a
// workspace, and has to work in a folder that cannot be written.
if (!["version", "--version", "-v", "help", "--help", "-h"].includes(command)) {
  try {
    ensurePackageLinks();
  } catch (error) {
    process.stderr.write(`sergio: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  }
}

switch (command) {
  case "init":
    try {
      await init(rest);
    } catch (error) {
      process.stderr.write(`sergio init: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
    break;
  case "update":
    try {
      process.exitCode = update(rest);
    } catch (error) {
      process.stderr.write(`sergio update: ${error instanceof Error ? error.message : String(error)}\n`);
      process.exitCode = 1;
    }
    break;
  case "mcp":
    await mcp();
    break;
  case "machines":
    await machines(rest);
    break;
  case "meaning":
    await meaning(rest);
    break;
  case "gateway":
    await gateway(rest);
    break;
  case "hook":
    await hook(rest[0]);
    break;
  case "statusline":
    await statusline();
    break;
  case "version":
  case "--version":
  case "-v":
    version();
    break;
  case "help":
  case "--help":
  case "-h":
    process.stdout.write(USAGE);
    break;
  default:
    process.stderr.write(`${command ? `sergio: unknown command ${command}\n\n` : ""}${USAGE}`);
    process.exitCode = 2;
}
