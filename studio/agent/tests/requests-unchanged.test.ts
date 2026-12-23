// What each tool that asks a model sends, and what it reserves, held to the
// byte (ADR-0096). The record in fixtures/requests-unchanged.json was taken
// from the code before a model was resolved by its role: with nothing chosen
// in the library, and with what each call could already choose, no request and
// no price may differ from it.
//
// The record is changed only with a request that is meant to change:
// RECORD_REQUESTS=1 writes it.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ASKS, canAsk, closeStudio, kept, openStudio, type Kept } from "./fixtures/every-ask.js";

const RECORD = fileURLToPath(new URL("./fixtures/requests-unchanged.json", import.meta.url));

describe.skipIf(!canAsk)("what is sent and reserved, with nothing chosen but by the call", () => {
  beforeAll(openStudio, 60_000);
  afterAll(closeStudio);

  const record = existsSync(RECORD) ? JSON.parse(readFileSync(RECORD, "utf-8")) as Record<string, Kept> : {};
  if (process.env.RECORD_REQUESTS) {
    it("is recorded", async () => {
      const all: Record<string, Kept> = {};
      for (const [name, ask] of Object.entries(ASKS)) {
        const { said, ...one } = await kept(name, ask);
        if (one.refused) console.log(`${name}: ${said}`);
        all[name] = one;
      }
      writeFileSync(process.env.RECORD_REQUESTS === "1" ? RECORD : process.env.RECORD_REQUESTS!, `${JSON.stringify(all, null, 1)}\n`);
    }, 120_000);
  } else {
    it("has every way of asking in its record", () => expect(Object.keys(record)).toEqual(Object.keys(ASKS)));
    it.each(Object.keys(ASKS))("%s", async (name) => {
      const { said: _said, ...one } = await kept(name, ASKS[name]!);
      expect(one).toEqual(record[name]);
    }, 60_000);
  }
});
