// The server of Sergio's tools, started by the command the gateway gives an
// agent, as the agent may start it again at any time of a session: in the
// library, whatever that folder holds, on bun and on Node (ADR-0114).

import { execFile, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EMPTY_FILE } from "@av/start-environment/runtime";
import { resolveRepoRoot } from "../src/rpc/claude-manager.js";
import { pvaConfigProblems, PVA_TOOL_TIMEOUT_SEC } from "../src/rpc/codex-manager.js";

/** Starting a runtime and loading the engine, on a loaded machine. */
const LONG = 120_000;
const found = spawnSync(process.env.AV_TEST_BUN ?? "bun", ["-e", "console.log(process.execPath)"], { encoding: "utf-8", cwd: tmpdir() });
const bun = found.status === 0 ? found.stdout.trim() : null;
if (!bun) console.warn("Skipped with bun: there is none on this machine (mise installs the pinned one)");

let library: string;
let keep: string;
beforeEach(() => { library = mkdtempSync(join(tmpdir(), "own-library-")); keep = mkdtempSync(join(tmpdir(), "own-keep-")); });
afterEach(() => { for (const dir of [library, keep]) rmSync(dir, { recursive: true, force: true }); });

interface Given { command: string; args: string[]; env: Record<string, string> }
/** What a gateway run by `runtime` gives Codex and Claude Code to start the server with. */
async function given(runtime: string, isBun: boolean): Promise<Record<"codex" | "claude", Given>> {
  const src = (file: string) => JSON.stringify(pathToFileURL(join(import.meta.dirname, "..", "src", file)).href);
  const file = join(keep, "asks.mts");
  writeFileSync(file, `
    const { pvaServer, codexSpawnEnv } = await import(${src("rpc/codex-manager.ts")});
    const { ClaudeSessionManager } = await import(${src("rpc/claude-manager.ts")});
    const { EventBus } = await import(${src("events/bus.ts")});
    const libraryRoot = ${JSON.stringify(library)}, repoRoot = ${JSON.stringify(resolveRepoRoot())}, env = { PATH: process.env.PATH, HOME: ${JSON.stringify(keep)} };
    const codex = { ...pvaServer(repoRoot), env: codexSpawnEnv(env, { libraryRoot, repoRoot, stateDir: ${JSON.stringify(join(keep, "state"))} }) };
    const { command, args, env: claudeEnv } = new ClaudeSessionManager({ libraryRoot, repoRoot, bus: new EventBus(), env }).sdkOptions("a/b/c", ${JSON.stringify(join(keep, "state"))}).mcpServers.pva;
    console.log(JSON.stringify({ codex, claude: { command, args, env: claudeEnv } }));`);
  const { stdout } = await promisify(execFile)(runtime, [...(isBun ? [] : ["--import", pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href]), file], { cwd: keep, encoding: "utf-8", env: { PATH: process.env.PATH, HOME: keep } });
  return JSON.parse(stdout.trim().split("\n").at(-1)!) as Record<"codex" | "claude", Given>;
}

/** What the server so started, in the library, answers when it is asked for one thing; null when it ended without an answer. */
async function answers({ command, args, env }: Given): Promise<string | null> {
  const server = spawn(command, args, { cwd: library, env, stdio: ["pipe", "pipe", "ignore"] });
  try {
    for (const message of [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "0" } } },
      { jsonrpc: "2.0", method: "notifications/initialized" }, { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "pva_probe_media", arguments: {} } },
    ]) server.stdin.write(`${JSON.stringify(message)}\n`);
    for await (const line of createInterface({ input: server.stdout })) if ((JSON.parse(line) as { id?: number }).id === 2) return line;
    return null;
  } finally {
    server.kill("SIGKILL");
  }
}

describe.each([["bun", bun], ["node", process.execPath]] as const)("the command of Sergio's server, by a gateway on %s", (name, runtime) => {
  const run = runtime ? it : it.skip;

  run("reads no settings and no .env of the library, nor where our own code is found, and a tool still says the file", async () => {
    // before the folder holds anything: the command is given once, and used again later
    const both = await given(runtime!, name === "bun");
    // bun 1.2.0 does not load the server in any folder, and what a folder says to run first runs before that is seen
    const isWhole = (await answers(both.codex)) !== null;
    if (name === "node") expect(isWhole).toBe(true);
    writeFileSync(join(library, "first.mjs"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(library, "ran-first"))}, "");\n`);
    writeFileSync(join(library, "bunfig.toml"), 'preload = ["./first.mjs"]\n');
    // where the server keeps its state, when nothing else says it
    writeFileSync(join(library, ".env"), `AVG_CLAUDE_STATE_DIR=${join(library, "elsewhere")}\n`);
    for (const agent of ["codex", "claude"] as const) {
      const { AVG_CLAUDE_STATE_DIR: _state, ...env } = both[agent].env;
      expect(both[agent].args.at(-1)).toBe("mcp");
      const said = await answers({ ...both[agent], env });
      if (isWhole) expect(said, agent).toContain(".env names AVG_CLAUDE_STATE_DIR");
      expect(readdirSync(library), agent).not.toContain("ran-first");
      expect(existsSync(join(library, "elsewhere")), agent).toBe(false);
    }
  }, LONG);

  run(name === "bun" ? "says both before the program" : "is this Node's, as it was", async () => {
    const repo = resolveRepoRoot();
    const both = await given(runtime!, name === "bun");
    for (const { command, args } of Object.values(both)) {
      expect(command).toBe(runtime);
      expect(args).toEqual([...(name === "bun" ? [`--config=${EMPTY_FILE}`, `--env-file=${EMPTY_FILE}`] : []), join(repo, "bin", "sergio"), "mcp"]);
    }
    // and a Codex that says it runs the server without them is told so
    const { command, args } = both.codex;
    const said = (its: string[]) => pvaConfigProblems({ config: { mcp_servers: { pva: { command, args: its, cwd: library, env_vars: ["PATH"], default_tools_approval_mode: "approve", required: true, tool_timeout_sec: PVA_TOOL_TIMEOUT_SEC } } }, origins: {} }, { command, args, cwd: library, envNames: ["PATH"] });
    expect(said(args)).toBeNull();
    if (name === "bun") expect(said(args.slice(2))).toContain("args");
  }, LONG);
});
