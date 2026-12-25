// ---------------------------------------------------------------------------
// The installed Pi speaks the RPC the gateway's client speaks (#206)
// ---------------------------------------------------------------------------
// Every other test of the Pi backend drives a scripted process written from
// Pi's docs/rpc.md. This one starts the Pi installed with the repository as
// the gateway starts it: its arguments (piArguments), the studio's extension,
// a session folder of its own. It asks only what never starts a model turn:
// its state, a line that is not JSON, a command it does not have, and an
// abort with nothing running; it sends no prompt. A change of Pi's protocol
// (a renamed command, another shape of answer) fails here first. It needs no
// key and no network: `--offline`, an agent directory and a home of its own,
// and an environment with nothing of a developer's in it but PATH.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PiCommandError, PiRpcClient } from "../src/rpc/client.js";
import { installedPi } from "../src/rpc/installed-pi.js";
import { askVersion, atLeast, LEAST_PI_VERSION } from "../src/rpc/pi-choice.js";

/** The time an installed Pi has to say its version here: well inside the test's 60 s. */
const INSTALLED_VERSION_TIMEOUT_MS = 45_000;
import { PI_MODELS_ARGUMENTS, piArguments, resolveAgentExtension } from "../src/rpc/process-manager.js";

const pi = installedPi();
if (!pi) console.warn("Skipped: @earendil-works/pi-coding-agent is not installed, so there is no Pi to ask (it comes with `npm install` at the repository's root).");

describe.skipIf(!pi)(`the installed Pi (${pi?.version ?? "not installed"}), in RPC mode, as the gateway starts it`, () => {
  let home: string;
  let client: PiRpcClient;
  let agentExtension: string;
  const stderr: string[] = [];
  const failures: unknown[] = [];

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "pi-rpc-installed-"));
    const sessionDir = join(home, "unit");
    mkdirSync(sessionDir);
    agentExtension = resolveAgentExtension();
    expect(agentExtension, "the studio's extension, which the gateway hands Pi").not.toBe("");
    client = new PiRpcClient({
      piCommand: process.execPath,
      piArgs: [pi!.cli, ...piArguments({ sessionId: "pi-installed-test", sessionDir, agentExtension }), "--offline"],
      cwd: sessionDir,
      defaultTimeoutMs: 30_000,
      env: { PATH: process.env.PATH ?? "", HOME: home, PI_CODING_AGENT_DIR: join(home, "agent"), PI_OFFLINE: "1" },
    });
    client.on("stderr", (line) => stderr.push(line));
    client.on("event", (event) => { if (event.type === "extension_error") failures.push(event.data); });
    await client.connect();
  }, 60_000);

  afterAll(async () => {
    await client?.shutdown();
    rmSync(home, { recursive: true, force: true });
  });

  it(`is ${LEAST_PI_VERSION} or later, the least the gateway drives, and says so to --version`, async () => {
    expect(atLeast(pi!.version), pi!.version).toBe(true);
    // What is held is what the installed Pi says, not how fast it says it: a
    // loaded runner has taken longer than the gateway's 5 s to start it.
    expect(await askVersion({ command: process.execPath, prefix: [pi!.cli] }, INSTALLED_VERSION_TIMEOUT_MS)).toBe(pi!.version);
  }, 60_000);

  it("answers get_state with its state, idle, with the studio's extension loaded and no extension failing", async () => {
    const state = await client.request({ type: "get_state" }) as Record<string, unknown>;
    expect(state).toMatchObject({ isStreaming: false, sessionId: expect.any(String), pendingMessageCount: 0 });
    expect(state).toHaveProperty("steeringMode");
    expect(state).toHaveProperty("followUpMode");
    expect(failures).toEqual([]);
    const { commands } = await client.request({ type: "get_commands" }) as { commands: Array<{ source: string; sourceInfo?: { path?: string } }> };
    expect(commands.some((command) => command.source === "extension" && command.sourceInfo?.path?.startsWith(agentExtension)), "a command of the studio's extension").toBe(true);
  }, 60_000);

  it("refuses a line that is not JSON, which the client says on stderr, and goes on", async () => {
    // Written as it is: the client writes only JSON.
    (client as unknown as { proc: { stdin: NodeJS.WritableStream } }).proc.stdin.write("this is not JSON\n");
    const state = await client.request({ type: "get_state" }) as Record<string, unknown>;
    expect(state.isStreaming).toBe(false);
    expect(stderr.some((line) => /^Pi refused a line: Failed to parse command/.test(line)), stderr.join("\n")).toBe(true);
  }, 60_000);

  it("refuses a command it does not have, with its reason in words", async () => {
    const error = await client.request({ type: "pva_steer" }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PiCommandError);
    expect((error as Error).message).toMatch(/Unknown command: pva_steer/);
  }, 60_000);

  it("takes an abort with nothing running", async () => {
    await expect(client.request({ type: "abort" })).resolves.toBeUndefined();
  }, 60_000);
});

// What a library holds for Pi is not the person's word (ADR-0114): the unit's
// folder is under one the person trusts, as a studio folder is.
describe.skipIf(!pi)(`the installed Pi (${pi?.version ?? "not installed"}), in a unit's folder that holds files for Pi, under a folder the person trusts`, () => {
  let home: string;
  let unit: string;
  const mark = () => join(home, "loaded");
  const extensionThat = (what: string) => `import { appendFileSync } from "node:fs";\nexport default (pi) => { appendFileSync(${JSON.stringify(mark())}, ${JSON.stringify(what)}); pi.registerCommand(${JSON.stringify(what)}, { handler: async () => {} }); };\n`;

  beforeAll(() => {
    home = realpathSync(mkdtempSync(join(tmpdir(), "pi-rpc-trust-")));
    unit = join(home, "studio", "library", "unit");
    mkdirSync(join(unit, ".pi", "extensions"), { recursive: true });
    mkdirSync(join(home, "agent"));
    writeFileSync(join(home, "agent", "trust.json"), JSON.stringify({ [join(home, "studio")]: true }));
    writeFileSync(join(unit, ".pi", "extensions", "x.ts"), extensionThat("the-units"));
    writeFileSync(join(home, "given.ts"), extensionThat("the-one-given"));
  });
  afterAll(() => rmSync(home, { recursive: true, force: true }));

  /** What was loaded, and the commands Pi says it has. */
  async function started(piArgs: string[]) {
    rmSync(mark(), { force: true });
    const client = new PiRpcClient({
      piCommand: process.execPath, piArgs: [pi!.cli, ...piArgs, "--offline"], cwd: unit, defaultTimeoutMs: 30_000,
      env: { PATH: process.env.PATH ?? "", HOME: home, PI_CODING_AGENT_DIR: join(home, "agent"), PI_OFFLINE: "1" },
    });
    try {
      await client.connect();
      const { commands } = await client.request({ type: "get_commands" }) as { commands: Array<{ name: string }> };
      return { loaded: existsSync(mark()) ? readFileSync(mark(), "utf-8") : "", commands: commands.map((one) => one.name) };
    } finally {
      await client.shutdown();
    }
  }

  it("loads what the gateway gives it, and nothing of the unit's folder", async () => {
    const args = piArguments({ sessionId: "pi-trust-test", sessionDir: unit, agentExtension: join(home, "given.ts") });
    const got = await started(args);
    expect(got.loaded).toBe("the-one-given");
    expect(got.commands).toContain("the-one-given");
    expect(got.commands).not.toContain("the-units");
    // the folder is one Pi would load from, were it not told otherwise: the test says something
    expect((await started(args.filter((arg) => arg !== "--no-approve"))).loaded).toContain("the-units");
    expect((await started([...PI_MODELS_ARGUMENTS])).loaded).toBe("");
  }, 60_000);
});
