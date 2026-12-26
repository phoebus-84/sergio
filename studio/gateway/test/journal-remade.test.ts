// ---------------------------------------------------------------------------
// A journal removed and made again is another journal (#391)
// ---------------------------------------------------------------------------
// A disk may give the new file the inode of the old one, and lines as long put
// an end of line where the old file ended: neither says that it only grew.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { appendFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildJournalEvent, ulid } from "@studio/contracts/src/journal.mjs";
import { JournalReader } from "../src/journal/reader.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
async function scratch(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "gw-journal-remade-"));
  roots.push(root);
  return root;
}

const REF = { channel: "lessons", series: "physics", episode: "tides" };
type Ref = typeof REF;

/** A run's first line, as long whatever the run: its ids and its time are of one length. */
const started = (ref: Ref, run = `run_${ulid()}`, prompt = "a lamp") => {
  const event = buildJournalEvent({
    type: "tool-run-started", actor: "human", episode: ref, correlationId: run,
    data: { tool: "pva_generate_image", origin: "human", params: { sceneId: "s1", prompt }, assets: [{ asset: "assets/images/s1", kind: "image" }] },
  });
  return { id: event.id, run, line: `${JSON.stringify(event)}\n` };
};
const textOf = (lines: { line: string }[]) => lines.map(({ line }) => line).join("");

const idsOf = async (reader: JournalReader, file: string) => {
  const index = (await reader.current(file))!;
  return (await reader.events(index, [...Array(index.count).keys()])).map(({ id }) => id);
};

describe("a journal removed and made again between two readings", () => {
  const journal = async (lines: { line: string }[]) => {
    const file = join(await scratch(), "events.jsonl");
    writeFileSync(file, textOf(lines));
    return file;
  };

  it("is read as a new one, though it has the old one's inode and an end of line where that one ended", async () => {
    const old = [started(REF), started(REF)];
    const made = [started(REF), started(REF), started(REF)];
    const file = await journal(old);
    const { size } = statSync(file);
    const reader = new JournalReader();
    // Again until the disk gives the inode back; on one that never does (some
    // number each file anew) it is written over, which is the same to a reader.
    for (let tries = 0, same = false; !same; tries += 1) {
      writeFileSync(file, textOf(old));
      const { ino } = statSync(file);
      expect(await idsOf(reader, file)).toEqual(old.map(({ id }) => id));
      if (tries < 200) rmSync(file);
      writeFileSync(file, textOf(made));
      same = statSync(file).ino === ino;
    }
    expect(textOf(made)[size - 1]).toBe("\n");
    expect(statSync(file).size).toBeGreaterThan(size);

    const index = (await reader.current(file))!;
    expect([...Array(index.count).keys()].map((place) => index.idAt(place))).toEqual(made.map(({ id }) => id));
    expect(await idsOf(reader, file)).toEqual(made.map(({ id }) => id));
  });

  it("and one that only grew is read from where it was, after a check no longer for a longer journal or a longer line", async () => {
    const more = started(REF);
    const read: number[] = [];
    for (const lines of [[started(REF)], [...Array(3_000)].map(() => started(REF)), [started(REF), started(REF, undefined, "a lamp ".repeat(20_000))]]) {
      const file = await journal(lines);
      const reader = new JournalReader();
      await reader.current(file);
      const before = reader.bytesRead;
      appendFileSync(file, more.line);
      expect((await reader.current(file))!.count).toBe(lines.length + 1);
      read.push(reader.bytesRead - before - Buffer.byteLength(more.line));
    }
    // The start of the last line, and the byte that ends it.
    for (const bytes of read) expect(bytes).toBeLessThanOrEqual(513);
  });
});
