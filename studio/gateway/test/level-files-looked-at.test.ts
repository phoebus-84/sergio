// What a person looks at of a level, its references, its sources and its look, that
// is not a regular file: it is said to be unreadable or is passed over, and the
// gateway goes on answering, whoever asks and whatever level it is of.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GatewayApart, LEVELS, NO_FILE, hasPipes, type Request } from "./support/gateway-apart.js";

const gateway = new GatewayApart();
beforeAll(async () => {
  gateway.library();
  await gateway.start();
}, 60_000);
beforeEach(() => gateway.library());
afterAll(() => gateway.close());

const get = (url: string): Request => ({ method: "GET", url });
/** Each reading of a file of a level: what the file is, its name there, and, by level, what reads it. */
const every = (of: (files: string) => Request[]): Record<string, Request[]> => Object.fromEntries(Object.entries(LEVELS).map(([level, { files }]) => [level, of(files)]));
const styled = (of: (style: string) => Request[]): Record<string, Request[]> => Object.fromEntries(Object.entries(LEVELS).filter(([, { style }]) => style !== undefined).map(([level, { style }]) => [level, of(style!)]));
const READ: Record<string, { file: string; by: Record<string, Request[]> }> = {
  "the record of a reference": { file: "references/a.reference.json", by: every((files) => [get(`${files}/research/references`)]) },
  "a source": { file: "research/sources/s1.json", by: every((files) => [get(`${files}/research/sources`)]) },
  "a style": { file: "style/style.json", by: styled((style) => [get(style)]) },
  "a level's own metadata": { file: ".workspace/metadata.json", by: styled((style) => [get(style)]) },
};

describe.skipIf(!hasPipes).each(Object.entries(READ))("%s", (_what, { file, by }) => {
  describe.each(Object.entries(by))("of %s", (level, requests) => {
    it.each(Object.entries(NO_FILE))("that is %s: who reads it is answered, and so is everybody else", async (kind, make) => {
      for (const request of requests) {
        gateway.library();
        if (file.startsWith(".workspace/")) gateway.put(`${LEVELS[level]!.at}/style/style.json`, { id: "plain" }); // it is read of a level that has a look
        gateway.stand(`${LEVELS[level]!.at}/${file}`, make);
        const answer = await gateway.answered(`${file} of ${level}, ${kind}: ${request.method} ${request.url}`, gateway.ask("person", request));
        expect(answer.status, JSON.stringify(answer.body)).toBeGreaterThanOrEqual(200);
      }
    });
  });
});

