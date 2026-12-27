// ---------------------------------------------------------------------------
// Each line appended to a unit's journal is said once on the event stream (#228)
// ---------------------------------------------------------------------------
// A client that showed a unit's history learned that the journal grew only
// by asking it again. The feed publishes each line appended after the start,
// whoever wrote it, as `pipeline` `journal.appended` with the unit and the
// whole entry; every event it publishes is held to gateway-event.schema.json
// (test/support/hold-events.ts).
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { appendFileSync } from "node:fs";
import { appendFile, mkdir, mkdtemp, open, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, createScene, createShot } from "@studio/film";
import { appendJournalEvent, buildJournalEvent } from "@studio/contracts/src/journal.mjs";
import { EventBus, createEvent, type GatewayEvent } from "../src/events/bus.js";
import { JournalFeed } from "../src/events/journal-feed.js";
import { unitsWithJournal } from "../src/events/production-watch.js";
import { WorkspaceWatcher } from "../src/events/watcher.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const SKY = { channel: "tide", series: "010-shore", episode: "010-sky" };
const SKY_JOURNAL = "tide/scenes/010-shore/shots/010-sky/journal/events.jsonl";

async function library() {
  const root = await mkdtemp(join(tmpdir(), "gw-journal-feed-"));
  roots.push(root);
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
  createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
  const bus = new EventBus();
  const events: GatewayEvent[] = [];
  bus.subscribe({ send: (event) => void events.push(event), close: () => undefined, isAlive: () => true });
  const skyDir = join(root, "tide", "scenes", "010-shore", "shots", "010-sky");
  const note = async (n: number, ref = SKY, dir = skyDir) =>
    (await appendJournalEvent(dir, { type: "approval-requested", actor: "runtime", episode: ref, data: { stageId: "brief", note: `n${n}` } }))!;
  const appended = () => events.filter((e) => e.type === "journal.appended");
  const changed = (path: string, change: "written" | "removed" = "written") =>
    bus.publish(createEvent("workspace", "file-changed", { path, absolute: join(root, path), change, ...(change === "written" ? { entry: "file" } : {}) }));
  return { root, bus, skyDir, note, appended, changed };
}

describe("JournalFeed", () => {
  it("says each line appended after the start once, in order, with its unit and the whole entry; none that was there before", async () => {
    const { root, bus, note, appended, changed } = await library();
    const before = [await note(0), await note(1)];
    const feed = new JournalFeed({ bus, root }).start();
    await feed.prime(unitsWithJournal(root));
    // Said for a journal that did not grow: nothing.
    changed(SKY_JOURNAL);
    await feed.settled();
    expect(appended()).toEqual([]);

    const after = [await note(2), await note(3)];
    changed(SKY_JOURNAL);
    changed(SKY_JOURNAL);
    const last = await note(4);
    changed(SKY_JOURNAL);
    changed(SKY_JOURNAL);
    await feed.settled();
    expect(appended().map((e) => [e.channel, e.episodeSlug, e.data.unit, (e.data.entry as { id: string }).id])).toEqual(
      [...after, last].map((entry) => ["pipeline", "tide/010-shore/010-sky", "tide/010-shore/010-sky", entry.id]),
    );
    expect(appended()[0]!.data.entry).toEqual(after[0]);
    expect(appended().map((e) => (e.data.entry as { id: string }).id)).not.toContain(before[0]!.id);
    feed.close();
  });

  it("says a series' own lines, and nothing of what a link in the place of its journal leads to", async () => {
    const { root, bus, appended, changed } = await library();
    const ref = { channel: "harbour", series: "tides", episode: "_" };
    const JOURNAL = "harbour/series/tides/journal/events.jsonl";
    const line = (path: string) => `${JSON.stringify(buildJournalEvent({ type: "file-changed", actor: "human", episode: ref, data: { change: "created", path, kind: "file", previous: null, origin: "human" } }))}\n`;
    await mkdir(join(root, "harbour/series/tides/journal"), { recursive: true });
    const warned: string[] = [];
    const feed = new JournalFeed({ bus, root, warn: (message: string) => warned.push(message) }).start();
    await feed.prime([]);
    await writeFile(join(root, "apart.jsonl"), line("theirs.md"));
    await symlink(join(root, "apart.jsonl"), join(root, JOURNAL));
    changed(JOURNAL);
    await feed.settled();
    expect(appended()).toEqual([]);
    expect(warned).toEqual([expect.stringContaining("harbour/tides/_")]);
    // A file in its place is its journal.
    await rm(join(root, JOURNAL));
    await writeFile(join(root, JOURNAL), line("ours.md"));
    changed(JOURNAL);
    await feed.settled();
    expect(appended().map((e) => [e.data.unit, (e.data.entry as { data: { path: string } }).data.path])).toEqual([["harbour/tides/_", "ours.md"]]);
    feed.close();
  });

  it("reads no change before it knows where each journal ended at the start", async () => {
    const { root, bus, note, appended, changed } = await library();
    await note(0);
    const feed = new JournalFeed({ bus, root }).start();
    const priming = feed.prime(unitsWithJournal(root));
    changed(SKY_JOURNAL);
    await priming;
    await feed.settled();
    expect(appended()).toEqual([]);
  });

  it("says once a line appended while it takes where each journal ended", async () => {
    const { root, bus, skyDir, note, appended, changed } = await library();
    // Journals before the sky's in the order they are taken.
    await note(0, { channel: "tide", series: "_", episode: "_" }, join(root, "tide"));
    await note(1, { channel: "tide", series: "010-shore", episode: "_" }, join(root, "tide", "scenes", "010-shore"));
    await note(2);
    const feed = new JournalFeed({ bus, root }).start();
    const priming = feed.prime(unitsWithJournal(root));
    // Appended by another process at once, while the priming runs.
    const line = JSON.stringify(buildJournalEvent({ type: "approval-requested", actor: "runtime", episode: SKY, data: { stageId: "plan" } }));
    appendFileSync(join(skyDir, "journal", "events.jsonl"), `${line}\n`);
    changed(SKY_JOURNAL);
    await priming;
    changed(SKY_JOURNAL);
    await feed.settled();
    expect(appended().map((e) => (e.data.entry as { id: string }).id)).toEqual([JSON.parse(line).id]);
  });

  it("says a line once it ends, and not a line that is no event this version reads", async () => {
    const { root, bus, skyDir, note, appended, changed } = await library();
    const feed = new JournalFeed({ bus, root }).start();
    await feed.prime(unitsWithJournal(root));
    const file = join(skyDir, "journal", "events.jsonl");
    const line = JSON.stringify(buildJournalEvent({ type: "approval-requested", actor: "human", episode: SKY, data: { stageId: "brief" } }));
    await appendFile(file, line.slice(0, 40));
    changed(SKY_JOURNAL);
    await feed.settled();
    expect(appended()).toEqual([]);
    await appendFile(file, `${line.slice(40)}\n{not json\n${JSON.stringify({ id: "evt_x", type: "stage-paused" })}\n`);
    const next = await note(1);
    changed(SKY_JOURNAL);
    await feed.settled();
    expect(appended().map((e) => (e.data.entry as { id: string }).id)).toEqual([JSON.parse(line).id, next.id]);
  });

  it("says nothing of a journal replaced or cut shorter, and goes on from its end; reads a journal made since from its first line", async () => {
    const { root, bus, skyDir, note, appended, changed } = await library();
    const feed = new JournalFeed({ bus, root }).start();
    await feed.prime(unitsWithJournal(root));
    const file = join(skyDir, "journal", "events.jsonl");
    const kept = await note(0);
    changed(SKY_JOURNAL);
    await feed.settled();
    expect(appended()).toHaveLength(1);

    // Another file put in its place, with lines the gateway never saw appended.
    const other = buildJournalEvent({ type: "approval-requested", actor: "runtime", episode: SKY, data: { stageId: "script" } });
    await writeFile(`${file}.new`, `${JSON.stringify(kept)}\n${JSON.stringify(other)}\n`);
    await rename(`${file}.new`, file);
    changed(SKY_JOURNAL);
    await feed.settled();
    expect(appended()).toHaveLength(1);
    // Cut shorter.
    await writeFile(file, "");
    changed(SKY_JOURNAL);
    await feed.settled();
    expect(appended()).toHaveLength(1);
    const then = await note(1);
    changed(SKY_JOURNAL);
    await feed.settled();
    expect(appended().map((e) => (e.data.entry as { id: string }).id)).toEqual([kept.id, then.id]);

    // A shot made after the start: its journal's every line is new.
    createShot(root, { film: "tide", scene: "010-shore", slug: "020-sea", title: "The sea", source: "generated" });
    const sea = { channel: "tide", series: "010-shore", episode: "020-sea" };
    const first = await note(2, sea, join(root, "tide", "scenes", "010-shore", "shots", "020-sea"));
    changed("tide/scenes/010-shore/shots/020-sea/journal/events.jsonl");
    await feed.settled();
    expect(appended().at(-1)!.data).toEqual({ unit: "tide/010-shore/020-sea", entry: first });
  });

  it("says nothing old twice of a journal rewritten in place, at its inode and longer, and says what is appended after", async () => {
    const { root, bus, skyDir, appended, changed } = await library();
    const file = join(skyDir, "journal", "events.jsonl");
    await writeFile(file, "");
    const feed = new JournalFeed({ bus, root }).start();
    await feed.prime(unitsWithJournal(root));
    const line = (note: string) => JSON.stringify(buildJournalEvent({ type: "approval-requested", actor: "runtime", episode: SKY, data: { stageId: "plan", note } }));
    const [a, b] = [line("a"), line("b")];
    await appendFile(file, `${a}\n${b}\n`);
    changed(SKY_JOURNAL);
    await feed.settled();
    expect(appended()).toHaveLength(2);
    // The same inode written over, longer: where the feed stopped is now the start of b again.
    const handle = await open(file, "r+");
    await handle.write(`${b}\n${a}\n${b}\n`, 0);
    await handle.close();
    changed(SKY_JOURNAL);
    await feed.settled();
    expect(appended()).toHaveLength(2);
    const c = line("c");
    await appendFile(file, `${c}\n`);
    changed(SKY_JOURNAL);
    await feed.settled();
    expect(appended().map((e) => (e.data.entry as { id: string }).id)).toEqual([a, b, c].map((l) => JSON.parse(l).id));
  });

  it("hears a line another writer appends through the workspace watcher", async () => {
    const { root, bus, note, appended } = await library();
    await note(0);
    const feed = new JournalFeed({ bus, root }).start();
    await feed.prime(unitsWithJournal(root));
    const watcher = new WorkspaceWatcher(bus, { root, debounceMs: 50 });
    await watcher.start();
    try {
      await new Promise((done) => setTimeout(done, 200));
      const written = await note(1);
      const deadline = Date.now() + 5000;
      while (appended().length === 0 && Date.now() < deadline) await new Promise((done) => setTimeout(done, 25));
      await feed.settled();
      expect(appended().map((e) => (e.data.entry as { id: string }).id)).toEqual([written.id]);
    } finally {
      await watcher.stop();
      feed.close();
    }
  });
});
