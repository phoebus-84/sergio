// ---------------------------------------------------------------------------
// The installed Pi speaks the RPC the gateway's client speaks (#206)
// ---------------------------------------------------------------------------
// Every other test of the Pi backend drives a scripted process written from
// Pi's docs/rpc.md. This one starts the Pi installed with the repository, in
// RPC mode, and asks it what never starts a model turn: its state, a command
// it does not have, and an abort with nothing running. A change of Pi's
// protocol (a renamed command, another shape of answer) fails here first.
// It needs no key and no network: `--offline`, `--no-session`, and an agent
// directory of its own, so it reads nothing of a developer's Pi.

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PiCommandError, PiRpcClient } from "../src/rpc/client.js";
import { installedPi } from "../src/rpc/installed-pi.js";

const pi = installedPi();
if (!pi) console.warn("Skipped: @earendil-works/pi-coding-agent is not installed, so there is no Pi to ask (it comes with `npm install` at the repository's root).");

describe.skipIf(!pi)(`the installed Pi (${pi?.version ?? "not installed"}), in RPC mode`, () => {
  let home: string;
  let client: PiRpcClient;

  beforeAll(async () => {
    home = mkdtempSync(join(tmpdir(), "pi-rpc-installed-"));
    vi.stubEnv("PI_CODING_AGENT_DIR", join(home, "agent"));
    vi.stubEnv("PI_OFFLINE", "1");
    client = new PiRpcClient({
      piCommand: process.execPath,
      piArgs: [pi!.cli, "--mode", "rpc", "--offline", "--no-session", "--no-extensions", "--no-skills"],
      cwd: home,
      defaultTimeoutMs: 30_000,
    });
    await client.connect();
  });

  afterAll(async () => {
    await client?.shutdown();
    vi.unstubAllEnvs();
    rmSync(home, { recursive: true, force: true });
  });

  it("answers get_state with its state, idle", async () => {
    const state = await client.request({ type: "get_state" }) as Record<string, unknown>;
    expect(state).toMatchObject({ isStreaming: false, sessionId: expect.any(String), pendingMessageCount: 0 });
    expect(state).toHaveProperty("steeringMode");
    expect(state).toHaveProperty("followUpMode");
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
