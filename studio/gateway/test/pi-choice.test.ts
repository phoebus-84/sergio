// Which Pi the gateway starts (#206): a Pi older than the least version that
// says when a turn has ended is passed over, and with none left the gateway
// says which it found and what it needs.

import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OPERATOR_KEY_ENV } from "@studio/contracts/src/operator-key.mjs";
import { LEAST_PI_VERSION, VERSION_TIMEOUT_MS, askVersion, atLeast, choosePi, piCandidates } from "../src/rpc/pi-choice.js";
import { askVersionOrSilence } from "../src/rpc/agent-choice.js";
import { PiProcessManager } from "../src/rpc/process-manager.js";
import { EventBus } from "../src/events/bus.js";

/** A Pi's one model, said without starting a Pi. */
const askModels = async () => ({ models: [{ id: "local/tiny", label: "Tiny", isDefault: true, takesEffort: false, efforts: [] }] });

const at = (name: string) => ({ command: name, prefix: [], name });

describe("which Pi the gateway starts", () => {
  it("needs the first Pi that sends agent_settled", () => {
    expect(LEAST_PI_VERSION).toBe("0.80.4");
    expect(atLeast("0.80.4")).toBe(true);
    expect(atLeast("0.84.2")).toBe(true);
    expect(atLeast("1.0.0")).toBe(true);
    expect(atLeast("0.80.3")).toBe(false);
    expect(atLeast("0.74.0")).toBe(false);
    expect(atLeast("not a version")).toBe(false);
  });

  it("passes over a Pi too old for the next one, and says what it passed over", async () => {
    const versions: Record<string, string | null> = { "/old/pi": "0.79.0", "/new/pi": "0.84.2" };
    const choice = await choosePi([at("/old/pi"), at("/new/pi")], ({ command }) => versions[command] ?? null);
    expect(choice.chosen).toMatchObject({ command: "/new/pi", version: "0.84.2", usable: true });
    expect(choice.found.map((pi) => [pi.name, pi.usable])).toEqual([["/old/pi", false], ["/new/pi", true]]);
    expect(choice.unavailable).toBeNull();
  });

  it("with none left, says which were found, their versions, and the least needed", async () => {
    const choice = await choosePi([at("/old/pi"), at("/broken/pi"), at("pi on PATH")], ({ command }) => (command === "/old/pi" ? "0.74.0" : null));
    expect(choice.chosen).toBeNull();
    expect(choice.unavailable).toMatch(/^The Pi found are \/old\/pi \(0\.74\.0\), \/broken\/pi \(no version said\); the gateway needs Pi 0\.80\.4 or later/);
    expect(choice.unavailable).not.toMatch(/on PATH/);
    expect((await choosePi([at("pi on PATH")], () => null)).unavailable).toMatch(/^No Pi was found; the gateway needs Pi 0\.80\.4 or later/);
  });

  it("takes the Pi the operator named though it says no version, its version unknown, and refuses one too old", async () => {
    const [given] = piCandidates("/opt/wrapper/pi");
    const unknown = await choosePi([given!], () => null);
    expect(unknown.chosen).toMatchObject({ command: "/opt/wrapper/pi", version: null, usable: true });
    expect(unknown.unavailable).toBeNull();
    expect((await choosePi([given!], () => "0.79.0")).chosen).toBeNull();
  });
});

describe("asking a Pi its version", () => {
  let dir: string;
  afterEach(() => {
    vi.unstubAllEnvs();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });
  const script = (body: string) => {
    dir = mkdtempSync(join(tmpdir(), "pi-version-"));
    const file = join(dir, "pi.mjs");
    writeFileSync(file, body);
    return { command: process.execPath, prefix: [file] };
  };

  it("asks with the environment a session gets: no operator key's location", async () => {
    vi.stubEnv(OPERATOR_KEY_ENV, "/somewhere/operator-key");
    const pi = script(`process.stdout.write(process.env.${OPERATOR_KEY_ENV} ? "0.1.0\\n" : "0.90.0\\n");`);
    expect(await askVersion(pi)).toBe("0.90.0");
  });

  it("does not hold the event loop while a Pi does not answer, and gives it up after its time-out", async () => {
    expect(VERSION_TIMEOUT_MS).toBeLessThanOrEqual(5_000);
    const pi = script("setInterval(() => {}, 1000);");
    let settled = false;
    const asked = askVersion(pi, 300).then((version) => { settled = true; return version; });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    expect(await asked).toBeNull();
  });

  it("tells a Pi that did not say its version in time from one that said none", async () => {
    const pi = script("setInterval(() => {}, 1000);");
    expect(await askVersionOrSilence(pi, 300)).toEqual({ notSaidWithinMs: 300 });
    expect(await askVersionOrSilence(script("process.stdout.write('no version here\\n');"), 5_000)).toBeNull();
    const choice = await choosePi([at("/slow/pi"), at("/odd/pi")], ({ command }) => (command === "/slow/pi" ? { notSaidWithinMs: 5_000 } : null));
    expect(choice.unavailable).toMatch(/^The Pi found are \/slow\/pi \(did not say its version within 5 s\), \/odd\/pi \(no version said\)/);
  });

  it("chooses again, a short while after, when the choice found no Pi it can drive: no restart once a newer Pi is there", async () => {
    let version: string | null = "0.74.0";
    let asked = 0;
    const manager = new PiProcessManager({ libraryRoot: tmpdir(), bus: new EventBus(), piCommand: "/opt/pi", askModels, rechooseMs: 100, versionOf: () => { asked += 1; return version; } });
    await manager.choosing();
    expect(manager.health()).toMatchObject({ status: "down" });
    expect(manager.unavailable).toMatch(/\/opt\/pi \(0\.74\.0\)/);
    version = "0.84.2";
    // Not asked again before the while has passed.
    expect(manager.unavailable).not.toBeNull();
    expect(asked).toBe(1);
    await new Promise((resolve) => setTimeout(resolve, 120));
    // Asked again when it is read; meanwhile the last answer is said, not "unknown".
    expect(manager.health()).toMatchObject({ status: "down" });
    await manager.choosing();
    expect(asked).toBe(2);
    expect(manager.unavailable).toBeNull();
    await manager.runChoice.models();
    expect(manager.health()).toMatchObject({ status: "ready", detail: expect.stringMatching(/^Pi 0\.84\.2 \(\/opt\/pi\): 0 live sessions; 1 model it can run/) });
    // A Pi it can drive is kept: never asked again.
    await new Promise((resolve) => setTimeout(resolve, 120));
    manager.health();
    await manager.choosing();
    expect(asked).toBe(2);
  });

  it("leaves the gateway answering while it chooses: health says the choice is being made", async () => {
    let answer!: (version: string) => void;
    const manager = new PiProcessManager({ libraryRoot: tmpdir(), bus: new EventBus(), piCommand: "/opt/pi", askModels, versionOf: () => new Promise<string>((resolve) => { answer = resolve; }) });
    expect(manager.health()).toMatchObject({ status: "unknown", detail: expect.stringMatching(/^Choosing which Pi to start/) });
    expect(manager.unavailable).toBeNull();
    answer("0.84.2");
    await manager.choosing();
    await manager.runChoice.models();
    expect(manager.health()).toMatchObject({ status: "ready", detail: expect.stringMatching(/^Pi 0\.84\.2 \(\/opt\/pi\): 0 live sessions; 1 model it can run/) });
  });
});
