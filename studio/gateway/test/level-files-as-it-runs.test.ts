// A gateway that begins, or goes on, where a file of a unit is not a regular file:
// what it reads by itself goes past it. That unit is said to be unreadable, with
// why, and the unit beside it is read.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync } from "node:fs";
import { BESIDE, GatewayApart, LEVELS, NO_FILE, hasPipes, type Request } from "./support/gateway-apart.js";

const gateway = new GatewayApart();
beforeAll(async () => {
  gateway.library();
  await gateway.start();
}, 60_000);
beforeEach(() => gateway.library());
afterAll(() => gateway.close());

const SAID = /cannot be read|could not be read|not a (regular )?file/;
type Unit = keyof typeof BESIDE;
/** An episode as a film's shot: each start of a gateway is asked of one of each. */
const units: [string, Unit][] = [["an episode", "an episode"], ["a shot", "a shot"]];
const ABOVE: [string, Unit][] = [["a series", "an episode"], ["a channel", "an episode"], ["a film", "a shot"], ["a scene", "a shot"]];

/** Ended, and begun again on the library as it is; what it reads by itself has time to be read. */
const again = async () => {
  gateway.end();
  await gateway.start();
  await new Promise((resolve) => setTimeout(resolve, 300));
};
const status = (unit: string) => gateway.ask("person", { method: "GET", url: `${unit}/status` });
const others = async (what: string) => expect((await gateway.answered(what, gateway.ask("person", { method: "GET", url: "/api/channels" }))).status).toBe(200);

describe.skipIf(!hasPipes).each(Object.entries(NO_FILE))("%s", (kind, make) => {
  it.each(["journal/events.jsonl", "pipeline.yaml"])("where the %s of an episode and of a shot is, as the gateway begins: each says so, and the unit beside it is read", async (file) => {
    for (const [level] of units) gateway.stand(`${LEVELS[level]!.at}/${file}`, make);
    await again();
    for (const [level, beside] of units) {
      const other = await gateway.answered(`the status of the unit beside ${level}, whose ${file} is ${kind}`, status(BESIDE[beside].unit));
      expect(other.status, JSON.stringify(other.body)).toBe(200);
      expect(other.body.ok, JSON.stringify(other.body)).toBe(true);
      const own = await gateway.answered(`the status of ${level}, whose ${file} is ${kind}`, status(LEVELS[level]!.unit!));
      expect(JSON.stringify(own.body)).toMatch(SAID);
    }
  });

  it.each([["a series and of a scene", ABOVE.filter(([level]) => level === "a series" || level === "a scene")], ["a channel and of a film", ABOVE.filter(([level]) => level === "a channel" || level === "a film")]])("where the pipeline.yaml of %s is, as the gateway begins: each unit that runs by it says so, and the library is listed", async (_levels, above) => {
    for (const [level] of above) gateway.stand(`${LEVELS[level]!.at}/pipeline.yaml`, make);
    await again();
    for (const [level, below] of above) {
      await others(`the channels, where the pipeline.yaml of ${level} is ${kind}`);
      const own = await gateway.answered(`the status of ${below} under ${level}, whose pipeline.yaml is ${kind}`, status(BESIDE[below].unit));
      expect(JSON.stringify(own.body)).toMatch(SAID);
    }
  });

  it("where it comes to stand for the journal of a level while the gateway runs, one after another: everybody is answered", async () => {
    for (const [level, { at }] of Object.entries(LEVELS)) {
      gateway.stand(`${at}/journal/events.jsonl`, make);
      await others(`the channels, where the journal of ${level} became ${kind}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
    await others(`the channels, where every journal became ${kind}`);
  });

  it("where it comes to stand for the pipeline.yaml of every level while the gateway runs, and a file beside it changes: everybody is answered", async () => {
    for (const { at } of Object.values(LEVELS)) gateway.stand(`${at}/pipeline.yaml`, make);
    for (const { at } of Object.values(LEVELS)) gateway.put(`${at}/artifacts/plan.json`, {});
    await new Promise((resolve) => setTimeout(resolve, 800));
    await others(`the channels, where every pipeline.yaml became ${kind}`);
  });
});

describe("a folder", () => {
  const folder = (at: string) => void mkdirSync(at);

  it.each(units)("where the journal of %s is: it is said", async (level) => {
    gateway.stand(`${LEVELS[level]!.at}/journal/events.jsonl`, folder);
    const own = await gateway.answered(`the status of ${level}, whose journal is a folder`, status(LEVELS[level]!.unit!));
    expect(JSON.stringify(own.body)).toMatch(SAID);
  });

  it.each([...units, ...ABOVE])("where the pipeline.yaml of %s is: who runs by it says so, and nobody runs by another instead", async (level, below) => {
    gateway.stand(`${LEVELS[level]!.at}/pipeline.yaml`, folder);
    const own = await gateway.answered(`the status of ${below}, where the pipeline.yaml of ${level} is a folder`, status(LEVELS[below]!.unit!));
    expect(JSON.stringify(own.body)).toMatch(SAID);
  });
});

it.skipIf(!hasPipes)("where no journal of a library is a file, as the gateway begins: everybody else is answered", async () => {
  for (const { at } of [...Object.values(LEVELS), ...Object.values(BESIDE)]) gateway.stand(`${at}/journal/events.jsonl`, NO_FILE["a pipe"]!);
  await again();
  await others("the channels, where no journal is a file");
});
