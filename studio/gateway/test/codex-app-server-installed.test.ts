// ---------------------------------------------------------------------------
// An installed Codex speaks the app-server the gateway's client speaks (#271)
// ---------------------------------------------------------------------------
// Every other test of the Codex backend drives a scripted app-server written
// from Codex's generated schema and source (support/scripted-codex.mjs). This
// one starts a Codex installed on this machine, the one the gateway would
// choose (AVG_CODEX_COMMAND, the usual folders, PATH), as the gateway starts
// it: its arguments (codexArguments, with Sergio's pva server) and a
// session's environment, with a CODEX_HOME and a HOME of its own, fresh and
// empty, so nobody's login or configuration is read. It asks only what starts
// no thread and no turn: its version, `initialize` with the gateway's
// capabilities, whether it is logged in (it is not), Sergio's skills, the
// pva server's tools, a request about a thread that does not exist, and a
// line that is not JSON. It never logs in and sends no prompt. Codex is not a
// dependency of the repository: without one installed, it is skipped.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askVersion, versionAtLeast } from "../src/rpc/agent-choice.js";
import { resolveRepoRoot } from "../src/rpc/claude-manager.js";
import { CodexClient, CodexRequestError } from "../src/rpc/codex-client.js";
import { chooseCodex, codexCandidates, LEAST_CODEX_VERSION } from "../src/rpc/codex-choice.js";
import { codexArguments, codexSpawnEnv, CodexSessionManager, DELTAS, PVA_TOOL_TIMEOUT_SEC, pvaConfigProblems, pvaServer } from "../src/rpc/codex-manager.js";
import { EventBus } from "../src/events/bus.js";

const home = mkdtempSync(join(tmpdir(), "codex-installed-"));
const env = (library: string) => codexSpawnEnv({ PATH: process.env.PATH ?? "", HOME: join(home, "home") }, { libraryRoot: library, repoRoot: resolveRepoRoot(), codexHome: join(home, "codex-home") });
// What is held is what the installed Codex says, not how fast it says it
// (the gateway gives it 5 s): it has the time a loaded machine may need.
const INSTALLED_VERSION_TIMEOUT_MS = 45_000;
const choice = await chooseCodex(codexCandidates(process.env.AVG_CODEX_COMMAND || undefined), (line) => askVersion(line, INSTALLED_VERSION_TIMEOUT_MS, env(home)));
const codex = choice.chosen;
if (!codex) {
  console.warn(`Skipped: no Codex the gateway can drive is installed (${choice.unavailable}).`);
  rmSync(home, { recursive: true, force: true });
}

describe.skipIf(!codex)(`the installed Codex (${codex ? `${codex.version ?? "version unknown"}, ${codex.name}` : "none installed: skipped"}), as the gateway starts it, never logged in, sent no prompt`, () => {
  let library: string;
  let client: CodexClient;
  const stderr: string[] = [];

  beforeAll(async () => {
    mkdirSync(join(home, "home"), { recursive: true });
    mkdirSync(join(home, "codex-home"), { recursive: true });
    library = join(home, "library");
    mkdirSync(library);
    const given = env(library);
    client = new CodexClient({
      command: codex!.command,
      args: [...codex!.prefix, ...codexArguments({ repoRoot: resolveRepoRoot(), libraryRoot: library, envNames: Object.keys(given) })],
      cwd: library,
      env: given,
      defaultTimeoutMs: 60_000,
    });
    client.on("stderr", (line) => stderr.push(line));
    await client.connect();
  }, 60_000);

  afterAll(async () => {
    await client?.shutdown();
    rmSync(home, { recursive: true, force: true });
  });

  it(`is ${LEAST_CODEX_VERSION} or later, the least the gateway drives`, () => {
    expect(codex!.version === null || versionAtLeast(codex!.version, LEAST_CODEX_VERSION), String(codex!.version)).toBe(true);
  });

  it("answers initialize, with the gateway's capabilities and the delta notifications it opts out of, and its version", async () => {
    const answer = await client.request("initialize", { clientInfo: { name: "sergio-gateway", title: "Sergio's gateway", version: "0.0.0" }, capabilities: { experimentalApi: false, requestAttestation: false, optOutNotificationMethods: DELTAS } }) as Record<string, unknown>;
    client.notify("initialized");
    expect(answer).toMatchObject({ userAgent: expect.stringMatching(/^sergio-gateway\/\d+\.\d+\.\d+/), codexHome: join(home, "codex-home") });
    if (codex!.version) expect(String(answer.userAgent)).toContain(`/${codex!.version} `);
  }, 60_000);

  it("says it is not logged in, without a thread or a turn", async () => {
    expect(await client.request("account/read", {})).toMatchObject({ account: null, requiresOpenaiAuth: true });
  }, 60_000);

  it("takes Sergio's skills from the plugin's folder, without installing anything", async () => {
    expect(await client.request("skills/extraRoots/set", { extraRoots: [join(resolveRepoRoot(), "plugin", "skills")] })).toEqual({});
  }, 60_000);

  it("starts Sergio's pva server from the command line alone, with its tools", async () => {
    const { data } = await client.request("mcpServerStatus/list", {}) as { data: Array<{ name: string; tools: Record<string, unknown> }> };
    const pva = data.find((server) => server.name === "pva");
    expect(pva, JSON.stringify(data.map((server) => server.name))).toBeDefined();
    expect(Object.keys(pva!.tools)).toEqual(expect.arrayContaining(["pva_journal", "pva_run_pipeline"]));
  }, 120_000);

  it("reads the pva server as the gateway gave it, its tools' time-out included, in the configuration it says it runs with", async () => {
    const read = await client.request("config/read", { cwd: library, includeLayers: false });
    const { config } = read as { config: { mcp_servers?: Record<string, Record<string, unknown>> } };
    expect(config.mcp_servers?.pva).toMatchObject({ cwd: library, default_tools_approval_mode: "approve", required: true, tool_timeout_sec: PVA_TOOL_TIMEOUT_SEC });
    expect(pvaConfigProblems(read, { ...pvaServer(resolveRepoRoot()), cwd: library, envNames: Object.keys(env(library)) })).toBeNull();
  }, 60_000);

  it("says, through config/read, what an operator's config.toml changes of the pva server the command line gives, and in which file", async () => {
    const other = join(home, "configured-home");
    mkdirSync(other, { recursive: true });
    writeFileSync(join(other, "config.toml"), "[mcp_servers.pva]\nenabled = false\ndisabled_tools = [\"pva_journal\"]\ntool_timeout_sec = 30\n[mcp_servers.pva.env]\nAVG_LIBRARY_ROOT = \"/another/library\"\n");
    const given = { ...env(library), CODEX_HOME: other };
    const configured = new CodexClient({
      command: codex!.command,
      args: [...codex!.prefix, ...codexArguments({ repoRoot: resolveRepoRoot(), libraryRoot: library, envNames: Object.keys(given) })],
      cwd: library,
      env: given,
      defaultTimeoutMs: 60_000,
    });
    try {
      await configured.connect();
      await configured.request("initialize", { clientInfo: { name: "sergio-gateway", title: "Sergio's gateway", version: "0.0.0" }, capabilities: { experimentalApi: false } });
      configured.notify("initialized");
      const read = await configured.request("config/read", { cwd: library, includeLayers: false });
      const said = pvaConfigProblems(read, { ...pvaServer(resolveRepoRoot()), cwd: library, envNames: Object.keys(given) });
      const file = join(other, "config.toml");
      expect(said).toContain(`mcp_servers.pva.enabled is false (in ${file})`);
      expect(said).toContain(`mcp_servers.pva.disabled_tools turns off pva_journal (in ${file})`);
      expect(said).toContain(`mcp_servers.pva.env sets AVG_LIBRARY_ROOT, which the gateway hands it (in ${file})`);
      // The command line's time-out wins over the file's.
      expect(said).not.toContain("tool_timeout_sec");
    } finally {
      await configured.shutdown();
    }
  }, 60_000);

  it("holds the engine's folders of a unit against what its commands write, as the command line says, and nothing else of the unit", async () => {
    const own = [".locks", ".cut/sections", ".cache/remotion/video", ".cache/remotion-sections/stills"];
    for (const folder of own) mkdirSync(join(library, folder), { recursive: true });
    const tried = await client.request("command/exec", { command: ["/bin/sh", "-c", [...own, "."].map((folder) => `echo x > ${folder}/tried.json`).join("; ")], cwd: library }) as { stderr: string };
    for (const folder of own) expect(existsSync(join(library, folder, "tried.json")), `${folder}: ${tried.stderr}`).toBe(false);
    expect(existsSync(join(library, "tried.json")), tried.stderr).toBe(true);
    const { config } = await client.request("config/read", { cwd: library, includeLayers: false }) as { config: Record<string, unknown> };
    expect(config.default_permissions).toBe("sergio-unit");
  }, 60_000);

  it("refuses an interrupt of a thread it does not have, in words, and a line that is not JSON, and goes on", async () => {
    const error = await client.request("turn/interrupt", { threadId: "00000000-0000-7000-8000-000000000000", turnId: "none" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CodexRequestError);
    expect((error as Error).message).toMatch(/thread not found/);
    (client as unknown as { proc: { stdin: NodeJS.WritableStream } }).proc.stdin.write("this is not JSON\n");
    expect(await client.request("account/read", {})).toMatchObject({ requiresOpenaiAuth: true });
  }, 60_000);

  it("is said, by the gateway's manager, as not logged in, with what to do", async () => {
    const manager = new CodexSessionManager({ libraryRoot: library, bus: new EventBus(), codexCommand: codex!.command, codexHome: join(home, "codex-home"), env: { PATH: process.env.PATH ?? "", HOME: join(home, "home") }, repoRoot: resolveRepoRoot() });
    await manager.choosing();
    await manager.askLogin();
    expect(manager.unavailable).toMatch(/^Codex is not logged in \(its CODEX_HOME is .*\), so it cannot take a message\. Run `CODEX_HOME=.* codex login`/);
    expect(manager.health()).toMatchObject({ status: "down" });
  }, 60_000);
});
