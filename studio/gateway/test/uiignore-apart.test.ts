// A listing whose .uiignore is long, or has lines that ask for much, at each level and
// in a folder below it: it is answered, and so is whoever asks the gateway meanwhile.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mostOf } from "@studio/contracts/src/held-files.mjs";
import { MOST_RULE } from "../src/workspace/ignore-rules.js";
import { GatewayApart, LEVELS } from "./support/gateway-apart.js";

const gateway = new GatewayApart();
beforeAll(async () => {
  gateway.library();
  await gateway.start();
}, 60_000);
beforeEach(() => gateway.library());
afterAll(() => gateway.close());

const MOST = mostOf("ignore");
const filled = (line: string): string => `${line}\n`.repeat(Math.floor(MOST / (line.length + 1)));
/** A name as long as one may be, and folders in folders. */
const NAME = "a".repeat(250), DEEP = "a/".repeat(100);
const LINES: Record<string, { text: string; isRead: boolean }> = {
  "longer than one may be": { text: `notes.md\n${"b".repeat(MOST)}`, isRead: false },
  "with a line longer than one may be": { text: `${"b".repeat(MOST_RULE + 1)}\nnotes.md\n`, isRead: true },
  "with a line of many stars": { text: `${"*a".repeat(60)}b\nnotes.md\n`, isRead: true },
  "full of lines of many stars": { text: `${filled(`${"*a".repeat(60)}b`).slice(0, MOST - 200).replace(/[^\n]*$/, "")}notes.md\n`, isRead: true },
  "full of lines of many folders": { text: `${filled(`${"**/a/".repeat(20)}b`).slice(0, MOST - 200).replace(/[^\n]*$/, "")}notes.md\n`, isRead: true },
};

describe.each(Object.entries(LEVELS))("%s", (_level, { at, files }) => {
  it.each(Object.entries(LINES))("whose .uiignore is %s: its listing is answered, and the gateway meanwhile", async (_what, { text, isRead }) => {
    for (const below of ["", "kept/"]) {
      gateway.library();
      gateway.put(`${at}/kept/notes.md`, "a note");
      for (let i = 0; i < 20; i += 1) gateway.put(`${at}/kept/${NAME}${i}`, "");
      gateway.put(`${at}/kept/${DEEP}c`, "");
      gateway.put(`${at}/${below}.uiignore`, text);
      const listed = gateway.ask("person", { method: "GET", url: `${files}/files?path=kept&recursive=true` });
      const healthy = gateway.ask("person", { method: "GET", url: "/health" });
      expect((await gateway.answered("the gateway's health", healthy)).status).toBe(200);
      const { status, body } = await gateway.answered("the listing", listed);
      const names = (body.entries as { name: string }[]).map(({ name }) => name);
      expect([below, status, names.includes("notes.md"), names.includes(`${NAME}0`)]).toEqual([below, 200, !isRead, true]);
    }
  });
});
