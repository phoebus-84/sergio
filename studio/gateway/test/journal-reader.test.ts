// ---------------------------------------------------------------------------
// The journals' reader keeps what it indexed, and no more than its bound (#228)
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendJournalEvent } from "@studio/contracts/src/journal.mjs";
import { JournalReader } from "../src/journal/reader.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function unitWith(lines: number) {
  const dir = await mkdtemp(join(tmpdir(), "gw-journal-reader-"));
  roots.push(dir);
  const ref = { channel: "lessons", series: "physics", episode: "tides" };
  const ids: string[] = [];
  for (let n = 0; n < lines; n += 1) {
    const written = await appendJournalEvent(dir, { type: "approval-requested", actor: "runtime", episode: ref, data: { stageId: "brief", note: `n${n}` } });
    ids.push(written!.id);
  }
  return { file: join(dir, "journal", "events.jsonl"), ids };
}

describe("JournalReader", () => {
  it("indexes no more lines than its bound, dropping the journal read least recently", async () => {
    const reader = new JournalReader({ maxLines: 5 });
    const a = await unitWith(3);
    const b = await unitWith(3);
    expect((await reader.current(a.file))!.count).toBe(3);
    expect(reader.indexedLines).toBe(3);
    const ib = (await reader.current(b.file))!;
    expect([reader.indexedJournals, reader.indexedLines]).toEqual([1, 3]);
    // The journal it kept still reads, and the one it dropped is read again when asked.
    expect((await reader.events(ib, [0, 2])).map((e) => e.id)).toEqual([b.ids[0], b.ids[2]]);
    const ia = (await reader.current(a.file))!;
    expect((await reader.events(ia, [1])).map((e) => e.id)).toEqual([a.ids[1]]);
    expect([reader.indexedJournals, reader.indexedLines]).toEqual([1, 3]);
  });

  it("keeps the index of a journal that did not change, and reads on from where it stopped when one grew", async () => {
    const reader = new JournalReader();
    const { file, ids } = await unitWith(2);
    const first = (await reader.current(file))!;
    expect(await reader.current(file)).toBe(first);
    const ref = { channel: "lessons", series: "physics", episode: "tides" };
    const more = await appendJournalEvent(join(file, "..", ".."), { type: "approval-requested", actor: "runtime", episode: ref, data: { stageId: "brief" } });
    const grown = (await reader.current(file))!;
    expect(grown).toBe(first);
    expect(grown.count).toBe(3);
    expect((await reader.events(grown, [0, 1, 2])).map((e) => e.id)).toEqual([...ids, more!.id]);
  });
});
