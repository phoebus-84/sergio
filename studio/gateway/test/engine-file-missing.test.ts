// The engine's own file that starts its programs on bun is not there: nothing
// starts, no question is left without an answer, and what the studio reads says
// why and what puts it right.
import { afterEach, expect, it, vi } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventBus } from "../src/events/bus.js";
import { ClaudeSessionManager } from "../src/rpc/claude-manager.js";
import { CodexSessionManager } from "../src/rpc/codex-manager.js";
import { choosePi, piCandidates } from "../src/rpc/pi-choice.js";
import { PiProcessManager } from "../src/rpc/process-manager.js";
import { RuntimeClient } from "../src/runtime/client.js";

const WORDS = "the empty file could not be read (ENOENT): nothing was started. Put it back";
const there = vi.hoisted(() => ({ is: false }));
vi.mock("@av/start-environment/runtime", () => ({
  ownRuntime: (args: string[]) => {
    if (!there.is) throw new Error("the empty file could not be read (ENOENT): nothing was started. Put it back");
    return { command: process.execPath, args };
  },
}));

const library = mkdtempSync(join(tmpdir(), "engine-file-"));
const unhandled: unknown[] = [];
const heard = (reason: unknown) => { unhandled.push(reason); };
process.on("unhandledRejection", heard);
afterEach(() => { there.is = false; vi.unstubAllEnvs(); });
const settled = () => new Promise((done) => setImmediate(() => setImmediate(done)));

it("Codex: health says down with the words, and asks again once the file is back", async () => {
  const manager = new CodexSessionManager({ libraryRoot: library, bus: new EventBus(), codexCommand: join(library, "no-codex"), versionOf: () => "99.0.0", loginRecheckMs: 0 });
  await manager.choosing();
  await manager.askLogin();
  await settled();
  expect(manager.health()).toMatchObject({ status: "down", detail: expect.stringMatching(/did not say whether it is logged in/) });
  expect(manager.unavailable).toBe(WORDS);
  expect((await manager.runChoice.models()).reason).toBe(WORDS);
  await expect(manager.session("a/b/c")).rejects.toThrow(WORDS);
  there.is = true;
  await manager.askLogin();
  await manager.askLogin();
  expect(manager.unavailable).toMatch(/did not say whether it is logged in/);
  await manager.stop();
  expect(unhandled).toEqual([]);
});

it("Pi: the manager is made, the Pi of the repository says why it is not one, and any other is still chosen", async () => {
  vi.stubEnv("AVG_PI_COMMAND", undefined); // the places a Pi is looked for; none is asked, nor started
  const manager = new PiProcessManager({ libraryRoot: library, bus: new EventBus(), versionOf: () => null });
  manager.start();
  await manager.choosing();
  expect(manager.health().status).toBe("down");
  expect(manager.health().detail).toContain(WORDS);
  await expect(manager.session("a/b/c")).rejects.toThrow(WORDS);
  await manager.stop();
  const found = await choosePi(piCandidates(), ({ command }) => (command === "pi" ? "99.0.0" : null));
  expect(found.chosen?.name).toBe("pi on PATH");
  expect(unhandled).toEqual([]);
});

it("Claude: no session starts, with the words; the runtime's answer has them too", async () => {
  const manager = new ClaudeSessionManager({ libraryRoot: library, bus: new EventBus(), queryFn: (() => { throw new Error("started"); }) as never });
  await expect(manager.session("a/b/c")).rejects.toThrow(WORDS);
  expect((await manager.runChoice.models()).reason).toBe(WORDS);
  await manager.stop();
  const runtime = new RuntimeClient({ libraryRoot: library });
  expect(JSON.stringify(await runtime.doctor().catch((error: Error) => error.message))).toContain(WORDS);
  expect(unhandled).toEqual([]);
  rmSync(library, { recursive: true, force: true });
  expect(existsSync(library)).toBe(false);
});
