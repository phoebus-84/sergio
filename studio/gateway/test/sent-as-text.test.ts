// What the agent sends is read as text only where its place is judged by what it says:
// a long file is taken as a person's is, and what such a place may not say is refused
// whatever it is sent by, and by whatever name.

import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { GatewayApart, LEVELS, type Answer, type Who } from "./support/gateway-apart.js";

const gateway = new GatewayApart("what-is-read.cjs");
beforeAll(() => gateway.start());
beforeEach(() => gateway.library());
afterAll(() => gateway.close());

const upload = (who: Who, files: string, name: string, bytes: Buffer): Promise<Answer> => {
  const dir = dirname(name) === "." ? "" : `--b\r\nContent-Disposition: form-data; name="dir"\r\n\r\n${dirname(name)}\r\n`;
  return gateway.sendBytes(who, `${files}/upload`, Buffer.concat([Buffer.from(`${dir}--b\r\nContent-Disposition: form-data; name="file"; filename="${basename(name)}"\r\n\r\n`), bytes, Buffer.from("\r\n--b--\r\n")]), { "content-type": "multipart/form-data; boundary=b" });
};
/** How many long texts were made, and long files read whole, since it began. */
const read = (): { texts: number; files: number } => JSON.parse(readFileSync(join(gateway.box, "read.json"), "utf-8")) as { texts: number; files: number };
const LONG = Buffer.alloc(300_000, "x");

describe.each(Object.entries(LEVELS))("%s", (_level, { at, files }) => {
  it("a long file the agent uploads or moves where nothing is judged by it is not read", async () => {
    // One that is judged is read, so what is counted is there.
    expect(await upload("agent", files, "kept/settings.yaml", Buffer.from(`# ${LONG}`))).toMatchObject({ status: 201 });
    rmSync(gateway.at(at, "kept"), { recursive: true });
    const before = read();
    expect(before.texts).toBeGreaterThan(0);
    for (const name of ["a.bin", "clip.mp4", "deep/words.md", "settings.yaml.txt"]) expect(await upload("agent", files, name, LONG)).toMatchObject({ status: 201 });
    expect(await gateway.ask("agent", { method: "POST", url: `${files}/move`, body: { from: "a.bin", to: "deep/b.bin" } })).toMatchObject({ status: 200 });
    expect(read()).toEqual(before);
  });
});

/** Work under way that a person is asked about, and every place that is judged by its text, each by a name of its own. */
const asks = (pipeline: string, isAsked = true): string => `pipeline:\n  id: ${pipeline}\n  version: "1.0.0"\n  description: "x"\n  stages:\n    - id: plan\n      name: "p"\n      type: editorial\n      description: "d"\n      inputs: []\n      outputs: []\n      gates: { autopilot: ${!isAsked}, review: ${isAsked ? "required" : "none"}, retry_on_failure: 1 }\n      depends_on: []\n`;
const CHANNEL = LEVELS["a channel"]!, SERIES = LEVELS["a series"]!, EPISODE = LEVELS["an episode"]!, FILM = LEVELS["a film"]!, SHOT = LEVELS["a shot"]!;
const link = (to: string, from: string): void => {
  const at = gateway.at(from);
  rmSync(at, { recursive: true, force: true });
  mkdirSync(dirname(at), { recursive: true });
  symlinkSync(relative(dirname(at), gateway.at(to)) || ".", at);
};
const AS_BEFORE = "sheet: { approval: review }\n";
const [FREE, BUDGET, NO_REVIEW, NOT_READ] = [`${AS_BEFORE}agent: { mode: free }\n`, `${AS_BEFORE}budget: { currency: USD, limitMicros: 9 }\n`, "sheet: { approval: auto }\n", "a: [\n"];
const PLACES: Record<string, { level: { at: string; files: string }; name: string; taken: string; refused: string[]; make?: () => void }> = {
  "a channel's settings": { level: CHANNEL, name: "settings.yaml", taken: AS_BEFORE, refused: [FREE, BUDGET, NO_REVIEW, NOT_READ] },
  "a series' settings": { level: SERIES, name: "settings.yaml", taken: AS_BEFORE, refused: [FREE, BUDGET, NO_REVIEW, NOT_READ] },
  "a shot's settings": { level: SHOT, name: "settings.yaml", taken: "# none\n", refused: [BUDGET, NOT_READ] },
  "settings by another case": { level: CHANNEL, name: "SETTINGS.YAML", taken: AS_BEFORE, refused: [FREE, BUDGET, NOT_READ] },
  "settings by a name that ends with a space": { level: CHANNEL, name: "settings.yaml ", taken: AS_BEFORE, refused: [FREE, BUDGET, NOT_READ] },
  "settings in a folder that is kept": { level: CHANNEL, name: "kept/settings.yaml", taken: AS_BEFORE, refused: [FREE, BUDGET, NOT_READ] },
  "what settings are read from through a link": { level: CHANNEL, name: "any.txt", taken: AS_BEFORE, refused: [FREE, BUDGET, NO_REVIEW, NOT_READ], make: () => { gateway.put("lessons/any.txt", AS_BEFORE); link("lessons/any.txt", "lessons/series/physics/settings.yaml"); } },
  "the same, by a folder that is a link": { level: CHANNEL, name: "way/any.txt", taken: AS_BEFORE, refused: [FREE, BUDGET, NO_REVIEW, NOT_READ], make: () => { gateway.put("lessons/any.txt", AS_BEFORE); link("lessons/any.txt", "lessons/series/physics/settings.yaml"); link("lessons", "lessons/way"); } },
  "what the settings of a unit set aside are read from": { level: SERIES, name: "any.txt", taken: AS_BEFORE, refused: [FREE, BUDGET, NOT_READ], make: () => { gateway.put("lessons/series/physics/any.txt", AS_BEFORE); gateway.put("lessons/series/physics/episodes/_old/episode.json", "{}"); link("lessons/series/physics/any.txt", "lessons/series/physics/episodes/_old/settings.yaml"); } },
  "a film's manifest of a pipeline": { level: FILM, name: "pipelines/strict.yaml", taken: asks("strict"), refused: [asks("strict", false), NOT_READ] },
  "a channel's manifest of a pipeline": { level: CHANNEL, name: "pipelines/strict.yaml", taken: asks("strict"), refused: [asks("strict", false), NOT_READ] },
  "what a film says its units run": { level: FILM, name: "pipeline.yaml", taken: "shots: strict\n", refused: ["shots: free\n", NOT_READ] },
  "the same, read through a link": { level: FILM, name: "any.txt", taken: "shots: strict\n", refused: ["shots: free\n", NOT_READ], make: () => { gateway.put("tide/any.txt", "shots: strict\n"); link("tide/any.txt", "tide/pipeline.yaml"); } },
};
const DOORS: Record<string, (level: { at: string; files: string }, name: string, text: string) => Promise<Answer>> = {
  "an upload": ({ files }, name, text) => upload("agent", files, name, Buffer.from(text)),
  "a write": ({ files }, name, text) => gateway.ask("agent", { method: "PUT", url: `${files}/files`, body: { path: name, content: text } }),
  "a move": ({ at, files }, name, text) => {
    writeFileSync(gateway.at(at, "sent.bin"), text);
    return gateway.ask("agent", { method: "POST", url: `${files}/move`, body: { from: "sent.bin", to: name } });
  },
};
describe.each(Object.entries(PLACES))("%s", (_place, { level, name, taken, refused, make }) => {
  const library = (): void => {
    gateway.library();
    for (const { at } of [EPISODE, SHOT]) gateway.put(`${at}/journal/events.jsonl`, '{"type":"stage-leased"}\n');
    gateway.put("lessons/settings.yaml", AS_BEFORE);
    gateway.put(`${EPISODE.at}/pipeline.yaml`, "pipeline: strict\n");
    gateway.put("tide/pipeline.yaml", "shots: strict\n");
    for (const project of ["lessons", "tide"]) {
      gateway.put(`${project}/pipelines/strict.yaml`, asks("strict"));
      gateway.put(`${project}/pipelines/free.yaml`, asks("free", false));
    }
    make?.();
  };
  it.each(Object.entries(DOORS))("is judged by what it would say: %s", async (door, ask) => {
    for (const text of refused) {
      library();
      const isThere = existsSync(gateway.at(level.at, name));
      const answer = await ask(level, name, text) as { status: number; body: { error: string } };
      // A move puts nothing in the place of what is there.
      if (door === "a move" && isThere) expect(answer.status).toBe(409);
      else expect([text, answer.status, answer.body.error]).toEqual([text, 403, "operator"]);
      // Longer than it is read for, it says nothing that can be told: that is as little taken, but for who reviews a sheet, which is then a person.
      if (text === NO_REVIEW) continue;
      library();
      expect([403, ...(door === "a move" && isThere ? [409] : [])], text).toContain((await ask(level, name, `${text}# ${"x".repeat(1_100_000)}`) as { status: number }).status);
    }
    library();
    const answer = await ask(level, name, taken) as { status: number };
    expect([201, 200, ...(door === "a move" ? [409] : [])]).toContain(answer.status);
  });
});
