// What the agent's package reads of a unit in the gateway's own process, for an
// answer of a route or a tool that a person runs, where it is no regular file: it
// is passed over or said, and the gateway goes on answering.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GatewayApart, LEVELS, NO_FILE, hasPipes, type Who } from "./support/gateway-apart.js";

const gateway = new GatewayApart();
beforeAll(async () => {
  gateway.library();
  await gateway.start();
  await gateway.loadTools();
}, 60_000);
beforeEach(() => gateway.library());
afterAll(() => gateway.close());

const UNITS = Object.entries({ "an episode": ["lessons", "physics", "one"], "a shot": ["tide", "shore", "one"] });
const ask = (who: Who, method: string, url: string, body?: object) => gateway.answered(`${method} ${url} by the ${who}`, gateway.ask(who, { method, url, ...(body ? { body } : {}) }));

describe.skipIf(!hasPipes).each(Object.entries(NO_FILE))("%s", (_kind, make) => {
  it.each(UNITS)("where the journal of %s is, whose pipeline.yaml names a model: the model is said, and who chose it is not known", async (level, [channel, series, episode]) => {
    const { at } = LEVELS[level]!;
    gateway.put(`${at}/pipeline.yaml`, "models:\n  still-from-prompt: comfyui:z-image-turbo\n");
    gateway.stand(`${at}/journal/events.jsonl`, make);
    for (const who of ["agent", "person"] as const) {
      const { status, body } = await ask(who, "GET", `/api/models?channel=${channel}&series=${series}&episode=${episode}&role=still-from-prompt`);
      expect(status, JSON.stringify(body)).toBe(200);
      expect(JSON.stringify(body)).toContain("z-image-turbo");
    }
  });

  it.each(UNITS)("where the record of a picture of %s is, and a picture itself: a person's check of them says so, and ends", async (level) => {
    const { at, unit } = LEVELS[level]!;
    gateway.stand(`${at}/assets/images/a.provenance.json`, make);
    const { body } = await ask("person", "POST", `${unit}/tool-runs`, { tool: "pva_check_provenance", params: {} });
    expect(body.run?.id ?? body.id, JSON.stringify(body)).toBeTypeOf("string");
    let said = "";
    for (let i = 0; i < 50 && !/"state":"(completed|failed)"/.test(said); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 100));
      said = JSON.stringify((await ask("person", "GET", `${unit}/tool-runs/${body.run?.id ?? body.id}`)).body);
    }
    expect(said).toMatch(/a\.provenance\.json/);
    expect(said).toMatch(/cannot be read: it is not a file|escapes its workspace/);
  });
});
