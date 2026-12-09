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
//   sergio hook <name>     a Claude Code hook: session-start, inbox
//   sergio statusline      Claude Code's status line, from the server's status
//   sergio version         this engine's version, commit and path
//
// The studio folder is $SERGIO_STUDIO_DIR, else $CLAUDE_PROJECT_DIR, else the
// directory the command was started in.
// ---------------------------------------------------------------------------

import { existsSync, statSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { engineRoot, engineVersion } from "./engine.mjs";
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
  sergio hook <name>     run a Claude Code hook (session-start, inbox)
  sergio statusline      print Claude Code's status line for this studio
  sergio version         say which engine this is
`;

const AGENT = join(engineRoot(), "studio", "agent");

/** Move into the studio folder the harness named, when it named one that exists. */
function enterStudio(env = process.env) {
  for (const candidate of [env.SERGIO_STUDIO_DIR, env.CLAUDE_PROJECT_DIR]) {
    // A harness that does not expand ${…} passes the placeholder itself.
    if (!candidate || candidate.includes("${")) continue;
    if (existsSync(candidate) && statSync(candidate).isDirectory()) {
      process.chdir(candidate);
      return;
    }
    process.stderr.write(`sergio: studio folder ${candidate} does not exist; staying in ${process.cwd()}\n`);
    return;
  }
}

/** Load TypeScript the way the repository's own scripts do. */
async function typescript() {
  const { register } = await import("tsx/esm/api");
  register();
}

async function mcp() {
  enterStudio();
  await typescript();
  const server = await import(pathToFileURL(join(AGENT, "mcp", "server.ts")).href);
  await server.main();
}

/** `sergio machines …`: run in the studio folder, on its library, as the tools would. */
async function machines(args) {
  enterStudio();
  await typescript();
  const command = await import(pathToFileURL(join(AGENT, "cli", "machines.ts")).href);
  const code = await command.machinesCommand(args);
  // written out before leaving: a provider's connection left open must not keep the command waiting
  await Promise.all([process.stdout, process.stderr].map((s) => new Promise((done) => s.write("", done))));
  process.exit(code);
}

async function hook(name) {
  enterStudio();
  try {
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
