// What a connected client is told of a unit whose journal a person sets aside
// (ADR-0142): each line that is added is said once, in its order, whether it came
// before, while or after; and each answer of a person's.

import { afterEach, expect, it } from "vitest";
import { appendFileSync, copyFileSync, renameSync, rmSync, statSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, createScene, createShot } from "@studio/film";
import { setJournalAside } from "@studio/contracts/src/journal-aside.mjs";
import { appendJournalEvent, buildJournalEvent } from "@studio/contracts/src/journal.mjs";
import { peopleOf } from "@studio/contracts/src/people.mjs";
import { EventBus, createEvent, type GatewayEvent } from "../src/events/bus.js";
import { JournalFeed } from "../src/events/journal-feed.js";
import { unitsWithJournal } from "../src/events/production-watch.js";
import { EventPublisher } from "../src/events/publisher.js";
import { WorkspaceWatcher } from "../src/events/watcher.js";

const ends: (() => unknown)[] = [];
afterEach(async () => { for (const end of ends.splice(0).reverse()) await end(); });

const REF = { channel: "tide", series: "010-shore", episode: "010-sky" }, AT = "tide/scenes/010-shore/shots/010-sky";
async function library() {
  const root = await mkdtemp(join(tmpdir(), "gw-aside-events-"));
  ends.push(() => rm(root, { recursive: true, force: true }));
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
  createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
  const bus = new EventBus(), events: GatewayEvent[] = [];
  bus.subscribe({ send: (event) => void events.push(event), close: () => undefined, isAlive: () => true });
  const dir = join(root, AT), file = join(dir, "journal/events.jsonl");
  const filler = () => Array.from({ length: 240 }, () => `${JSON.stringify(buildJournalEvent({ type: "file-changed", actor: "human", episode: REF, data: { change: "written", path: "x".repeat(4_000), kind: "file", previous: null, origin: "human" } }))}\n`).join("");
  const fill = () => { while (statSync(file).size <= 31 * 2 ** 20) appendFileSync(file, filler()); };
  /** A line that a tool, a person or `vpr` adds: what the disk has of it, or null. */
  const note = async (type: "approval-requested" | "approval-rejected" = "approval-requested") => (await appendJournalEvent(dir, { type, actor: "human", episode: REF, data: { stageId: "brief", ...(type === "approval-rejected" ? { decision: "rejected" } : {}) } }))!.id;
  const aside = () => setJournalAside(root, dir, REF, { people: peopleOf(root, "tide", { key: "k" }) });
  const said = () => events.filter(({ type }) => type === "journal.appended").map(({ data }) => data.entry as { id: string; type: string });
  const feed = new JournalFeed({ bus, root }).start();
  ends.push(() => feed.close());
  const changed = async () => {
    bus.publish(createEvent("workspace", "file-changed", { path: `${AT}/journal/events.jsonl`, absolute: file, change: "written", entry: "file" }));
    await feed.settled();
  };
  return { root, dir, file, bus, events, fill, note, aside, said, feed, changed };
}

it.each(["by its second name", "by a copy, where the disk has no second names"])("what was added before, between and after is said once, in order, of a journal set aside twice before anybody looked, kept %s", async (how) => {
  const { dir, file, fill, note, aside, said, feed, changed, root } = await library();
  const old = await note();
  fill();
  await feed.prime(unitsWithJournal(root));
  const wanted = [await note()];
  await changed();
  for (let round = 0; round < 2; round += 1) {
    wanted.push(await note());
    const { aside: kept } = await aside();
    if (how.startsWith("by a copy")) {
      copyFileSync(join(dir, kept.file), `${file}.copy`);
      renameSync(`${file}.copy`, join(dir, kept.file));
    }
    wanted.push("the line of the change", await note());
    if (round === 0) {
      const before = statSync(file).size;
      fill();
      expect(statSync(file).size).toBeGreaterThan(before);
    }
  }
  await changed();
  const lines = said().filter(({ type }) => type !== "file-changed");
  expect(lines.map(({ id, type }) => (type === "journal-set-aside" ? "the line of the change" : id))).toEqual(wanted);
  expect(said().map(({ id }) => id)).not.toContain(old);
  expect(new Set(said().map(({ id }) => id)).size).toBe(said().length);
  wanted.push(await note());
  await changed();
  expect(said().at(-1)!.id).toBe(wanted.at(-1));
}, 60_000);

it("one that had no line when it was last looked at is said from its first", async () => {
  const { fill, note, aside, said, feed, changed, root } = await library();
  await feed.prime(unitsWithJournal(root));
  const wanted = [await note()];
  fill();
  await aside();
  wanted.push(await note());
  await changed();
  expect(said().filter(({ type }) => type === "approval-requested").map(({ id }) => id)).toEqual(wanted);
}, 30_000);

it("one whose kept journal is gone when it is looked at says its first line, at which a client reads the unit again, and nothing twice", async () => {
  const { dir, fill, note, aside, said, feed, changed, root } = await library();
  fill();
  await feed.prime(unitsWithJournal(root));
  await note();
  await changed();
  const missed = await note();
  const { aside: kept } = await aside();
  rmSync(join(dir, kept.file));
  const since = await note();
  await changed();
  expect(said().slice(1).map(({ id, type }) => (type === "journal-set-aside" ? type : id))).toEqual(["journal-set-aside", since]);
  expect(said().map(({ id }) => id)).not.toContain(missed);
  const then = await note();
  await changed();
  expect(said().map(({ id }) => id).slice(3)).toEqual([then]);
  // The same journal written again, by whoever mends it, is not another one: none of it is said again.
  copyFileSync(join(dir, "journal/events.jsonl"), join(dir, "journal/again"));
  renameSync(join(dir, "journal/again"), join(dir, "journal/events.jsonl"));
  await changed();
  expect(said()).toHaveLength(4);
}, 30_000);

it("while lines are added one after another, two journals are set aside: the client is told each line once, in order", async () => {
  const { root, bus, fill, note, aside, said, feed } = await library();
  fill();
  await feed.prime(unitsWithJournal(root));
  const watcher = new WorkspaceWatcher(bus, { root, debounceMs: 20 });
  await watcher.start();
  ends.push(() => watcher.stop());
  const wanted: string[] = [];
  let isOver = false;
  const writing = (async () => { while (!isOver) wanted.push(await note()); })();
  const marks: number[] = [];
  for (let round = 0; round < 2; round += 1) {
    await new Promise((done) => setTimeout(done, 100));
    // One that a line was added to as it was read is asked again, as it says it can be.
    for (;;) {
      try {
        await aside();
        marks.push(wanted.length);
        break;
      } catch (error) {
        if ((error as { code?: string }).code !== "FILE_BUSY") throw error;
      }
    }
    if (round === 0) fill();
  }
  await new Promise((done) => setTimeout(done, 100));
  isOver = true;
  await writing;
  const last = await note();
  wanted.push(last);
  const own = () => said().filter(({ type }) => type === "approval-requested").map(({ id }) => id);
  const until = Date.now() + 15_000;
  while (own().at(-1) !== last && Date.now() < until) await new Promise((done) => setTimeout(done, 25));
  await feed.settled();
  expect(own()).toEqual(wanted);
  expect(said().filter(({ type }) => type === "journal-set-aside")).toHaveLength(2);
  expect(wanted.length).toBeGreaterThan(marks[1]!);
}, 60_000);

it("each answer of a person's is said once, also one given between the reading before and the one after", async () => {
  const { root, bus, events, fill, note, aside } = await library();
  const publisher = new EventPublisher({ bus, libraryRoot: root, operatorKey: "k" });
  ends.push(() => publisher.stop());
  for (let i = 0; i < 4; i += 1) { await note(); await note("approval-rejected"); }
  fill();
  await publisher.prime([REF], async () => "film-shot");
  const read = async () => {
    await publisher.pollForEpisode(REF, "film-shot");
    return events.splice(0).filter(({ channel }) => channel === "pipeline").map(({ type }) => type);
  };
  expect(await read()).toEqual([]);
  await aside();
  await note("approval-rejected");
  expect(await read()).toEqual(["review.answered"]);
  expect(await read()).toEqual([]);
  await note();
  expect(await read()).toEqual(["review.requested"]);
}, 30_000);
