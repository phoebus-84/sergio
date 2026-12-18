// Which Pi the gateway starts (#206): a Pi older than the least version that
// says when a turn has ended is passed over, and with none left the gateway
// says which it found and what it needs.

import { describe, expect, it } from "vitest";
import { LEAST_PI_VERSION, atLeast, choosePi } from "../src/rpc/pi-choice.js";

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

  it("passes over a Pi too old for the next one, and says what it passed over", () => {
    const versions: Record<string, string | null> = { "/old/pi": "0.79.0", "/new/pi": "0.84.2" };
    const choice = choosePi([at("/old/pi"), at("/new/pi")], ({ command }) => versions[command] ?? null);
    expect(choice.chosen).toMatchObject({ command: "/new/pi", version: "0.84.2", usable: true });
    expect(choice.found.map((pi) => [pi.name, pi.usable])).toEqual([["/old/pi", false], ["/new/pi", true]]);
    expect(choice.unavailable).toBeNull();
  });

  it("with none left, says which were found, their versions, and the least needed", () => {
    const choice = choosePi([at("/old/pi"), at("/broken/pi"), at("pi on PATH")], ({ command }) => (command === "/old/pi" ? "0.74.0" : null));
    expect(choice.chosen).toBeNull();
    expect(choice.unavailable).toMatch(/^The Pi found are \/old\/pi \(0\.74\.0\), \/broken\/pi \(no version said\); the gateway needs Pi 0\.80\.4 or later/);
    expect(choice.unavailable).not.toMatch(/on PATH/);
    expect(choosePi([at("pi on PATH")], () => null).unavailable).toMatch(/^No Pi was found; the gateway needs Pi 0\.80\.4 or later/);
  });
});
