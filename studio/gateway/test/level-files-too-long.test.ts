// A file of a level that is longer than any the engine makes: it is not read into
// memory to find that out. It is said to be unreadable, or passed over, by its
// length, and a file as long as it may be is read.
// How much the gateway's process holds is asked of Linux; elsewhere only what is
// said is held to.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GatewayApart, LEVELS, type Request } from "./support/gateway-apart.js";

const gateway = new GatewayApart();
beforeAll(async () => {
  gateway.library();
  await gateway.start();
}, 60_000);
beforeEach(() => gateway.library());
afterAll(() => gateway.close());

const MiB = 2 ** 20;
/** Longer than any file a level holds may be, its journal too. */
const TOO_LONG = 300 * MiB;
/** What answering may take the process to hold, beyond what it held: less than the file. */
const MOST = 200 * MiB;
const SAID = /cannot be read|could not be read|over the \d+|too (long|large)|larger than/;
const get = (url: string): Request => ({ method: "GET", url });
const units = Object.entries(LEVELS).filter(([, { unit }]) => unit !== undefined);
const LONG: Record<string, { file: string; by: Record<string, Request> }> = {
  "a journal": { file: "journal/events.jsonl", by: Object.fromEntries(units.map(([level, { unit }]) => [level, get(`${unit}/status`)])) },
  "a journal, asked for what was spent,": { file: "journal/events.jsonl", by: { // A scene and a shot spend from their film's.
    "an episode": get(`${LEVELS["an episode"]!.unit}/budget`), "a film": get(`${LEVELS["a shot"]!.unit}/budget`),
  } },
  "a pipeline.yaml": { file: "pipeline.yaml", by: { "a series": get(`${LEVELS["an episode"]!.unit}/status`), ...Object.fromEntries(units.map(([level, { unit }]) => [level, get(`${unit}/status`)])) } },
  "the settings, asked who reviews a layout sheet,": { file: "settings.yaml", by: Object.fromEntries(["a channel", "a series"].map((level) => [level, get(`${LEVELS[level]!.files}/sheet-approval`)])) },
  "the record of a reference": { file: "references/a.reference.json", by: Object.fromEntries(Object.entries(LEVELS).map(([level, { files }]) => [level, get(`${files}/research/references`)])) },
  "a source": { file: "research/sources/s1.json", by: Object.fromEntries(Object.entries(LEVELS).map(([level, { files }]) => [level, get(`${files}/research/sources`)])) },
};

describe.each(Object.entries(LONG))("%s longer than one may be", (_what, { file, by }) => {
  it.each(Object.entries(by))("of %s: it is said, and not held in memory", async (level, request) => {
    gateway.long(`${LEVELS[level]!.at}/${file}`, TOO_LONG);
    gateway.most = 0;
    const answer = await gateway.answered(`${file} of ${level}, longer than one may be: ${request.url}`, gateway.ask("person", request));
    expect(gateway.most / MiB, "MiB held to answer").toBeLessThan(MOST / MiB);
    expect(JSON.stringify(answer.body)).toMatch(SAID);
  });
});

it.each(units)("the journal of %s, of 20 MiB and every line whole, is read", async (level, { at, unit }) => {
  const [channel, , series = "_", , episode = "_"] = at.split("/");
  const line = (n: number) => `${JSON.stringify({ id: `evt_01KCAW2Q00${String(n).padStart(16, "0")}`, type: "file-changed", at: "2026-01-01T00:00:00.000Z", actor: "human", episodeRef: { channel, series, episode }, data: { path: `notes/${"n".repeat(400)}.md`, change: "added", by: "person" } })}\n`;
  gateway.put(`${at}/journal/events.jsonl`, Array.from({ length: 34_000 }, (_, n) => line(n)).join(""));
  const answer = await gateway.answered(`the status of ${level}, whose journal is long`, gateway.ask("person", get(`${unit}/status`)));
  expect(answer.status, JSON.stringify(answer.body).slice(0, 300)).toBe(200);
});
