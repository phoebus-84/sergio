// A stage's event says which unit it is about, as every other event about a
// unit does (#208): with two films open, each film's own unit is `_/_`.
// A unit made after the gateway started has its first stage states said, and
// a claim whose time ran out says so when it runs out (#236).

import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, createScene, filmUnit, sceneUnit, unitDir, type UnitRef } from "@studio/film";
import { appendJournalEvent } from "@studio/contracts/src/journal.mjs";
import { EventPublisher } from "../src/events/publisher.js";
import { unitsWithJournal } from "../src/events/production-watch.js";
import { EventBus, type GatewayEvent } from "../src/events/bus.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function library(...films: string[]): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "gw-stage-events-")));
  roots.push(root);
  for (const slug of films) createFilm(root, { slug, title: slug, format: "scope-24" });
  return root;
}

function capture() {
  const bus = new EventBus();
  const seen: GatewayEvent[] = [];
  bus.subscribe({ send: (e) => void seen.push(e), close: () => {}, isAlive: () => true });
  return { bus, seen };
}

let leases = 0;
/** A stage claimed and started, as the runtime writes it in the unit's journal. */
async function start(root: string, ref: UnitRef, stageId: string, ttlMs = 600_000) {
  const leaseId = `seeded-${stageId}-${leases++}`;
  const common = { episode: ref, actor: "runtime" as const };
  await appendJournalEvent(unitDir(root, ref), {
    type: "stage-leased", ...common,
    data: { stageId, leaseId, attemptNumber: 1, ttlMs, expiresAt: new Date(Date.now() + ttlMs).toISOString(), holder: "seed" },
  });
  await appendJournalEvent(unitDir(root, ref), { type: "stage-started", ...common, data: { stageId, leaseId, attemptNumber: 1 } });
  return leaseId;
}

describe("a stage's event", () => {
  it("names the unit whose stage moved, among two films", async () => {
    const root = library("tide", "reef");
    const { bus, seen } = capture();
    const publisher = new EventPublisher({ bus, libraryRoot: root, operatorKey: null });
    const tide = filmUnit("tide");
    const reef = filmUnit("reef");
    await publisher.pollForEpisode(tide, "film-project");
    await publisher.pollForEpisode(reef, "film-project");
    seen.splice(0);

    await start(root, reef, "development");
    await publisher.pollForEpisode(tide, "film-project");
    await publisher.pollForEpisode(reef, "film-project");

    const started = seen.filter((e) => e.type === "stage.started");
    expect(started).toHaveLength(1);
    expect(started[0]!.data).toMatchObject({ stageId: "development", unit: "reef/_/_", newState: "running" });
  });

  it("says the first states of a unit made after it started, and nothing of one that was there", async () => {
    const root = library("tide");
    const tide = filmUnit("tide");
    await start(root, tide, "development");
    const { bus, seen } = capture();
    const publisher = new EventPublisher({ bus, libraryRoot: root, operatorKey: null });
    // What the server does when it starts: the units there are, read once.
    await publisher.prime(unitsWithJournal(root), async () => "film-project");
    expect(seen).toEqual([]);

    // A film that was there, read again with nothing new: nothing to say.
    await publisher.pollForEpisode(tide, "film-project");
    expect(seen).toEqual([]);

    // A film made since: its first claim is the first the gateway hears of it.
    createFilm(root, { slug: "reef", title: "reef", format: "scope-24" });
    const reef = filmUnit("reef");
    await start(root, reef, "development");
    await publisher.pollForEpisode(reef, "film-project");
    const first = seen.filter((e) => e.data.unit === "reef/_/_");
    expect(first.find((e) => e.data.stageId === "development")).toMatchObject({
      type: "stage.started", data: { previousState: "unknown", newState: "running" },
    });
    expect(first.length).toBeGreaterThan(1);
    expect(seen.filter((e) => e.data.unit === "tide/_/_")).toEqual([]);
  });

  it("finds the units that keep a journal: a film's, a scene's, an episode's", async () => {
    const root = library("tide");
    createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
    const episode = { channel: "lessons", series: "physics", episode: "tides" };
    mkdirSync(join(root, "lessons", "series", "physics", "episodes", "tides"), { recursive: true });
    // A film and its scenes are made with a journal; an episode's folder alone has none.
    expect(unitsWithJournal(root)).toEqual([filmUnit("tide"), sceneUnit("tide", "010-shore")]);
    await appendJournalEvent(join(root, "lessons", "series", "physics", "episodes", "tides"), {
      type: "stage-leased", episode, actor: "runtime",
      data: { stageId: "brief", leaseId: "l-1", attemptNumber: 1, ttlMs: 1000, expiresAt: new Date().toISOString(), holder: "seed" },
    });
    expect(unitsWithJournal(root)).toEqual([episode, filmUnit("tide"), sceneUnit("tide", "010-shore")]);
  });

  it("says a claim lapsed when its time runs out, on its own", async () => {
    const root = library("tide");
    const tide = filmUnit("tide");
    const { bus, seen } = capture();
    const publisher = new EventPublisher({ bus, libraryRoot: root, operatorKey: null, pollMs: 3_600_000 });
    publisher.start({} as never);
    try {
      await publisher.pollForEpisode(tide, "film-project");
      await start(root, tide, "development", 300);
      await publisher.pollForEpisode(tide, "film-project");
      expect(seen.find((e) => e.type === "stage.started")).toBeDefined();

      // Nothing is written when a claim lapses: the gateway reads the unit again at its expiry.
      await expect.poll(() => seen.some((e) => e.type === "stage.claim-lapsed"), { timeout: 5_000, interval: 20 }).toBe(true);
      const lapsed = seen.find((e) => e.type === "stage.claim-lapsed")!;
      expect(lapsed).toMatchObject({ channel: "pipeline", episodeSlug: "_", data: { unit: "tide/_/_", stageId: "development", holder: "seed", newState: "failed" } });
      expect(typeof lapsed.data.expiresAt).toBe("string");
      // The stage's own event is published as before, after it.
      expect(seen.map((e) => e.type).slice(-2)).toEqual(["stage.claim-lapsed", "stage.failed"]);
    } finally {
      publisher.stop();
    }
  });

  it("says the first change of a unit whose priming read had not come yet", async () => {
    const root = library("tide", "reef");
    const tide = filmUnit("tide");
    const reef = filmUnit("reef");
    const { bus, seen } = capture();
    const publisher = new EventPublisher({ bus, libraryRoot: root, operatorKey: null });
    // Priming reads tide, then waits on reef's pipeline: reef is not read yet.
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    let asked!: () => void;
    const reached = new Promise<void>((resolve) => { asked = resolve; });
    const priming = publisher.prime([tide, reef], async (ref) => {
      if (ref.channel === "reef") { asked(); await held; }
      return "film-project";
    });
    await reached;

    await start(root, reef, "development");
    await publisher.pollForEpisode(reef, "film-project");
    expect(seen.find((e) => e.type === "stage.started")).toMatchObject({ data: { unit: "reef/_/_", stageId: "development", previousState: "unknown" } });

    release();
    await priming;
    // The priming read that comes after compares with what was read: nothing new.
    const after = seen.length;
    await publisher.pollForEpisode(reef, "film-project");
    expect(seen.length).toBe(after);
  });

  it("says the first reading of a unit whose priming read failed", async () => {
    const root = library("tide");
    const tide = filmUnit("tide");
    const { bus, seen } = capture();
    const publisher = new EventPublisher({ bus, libraryRoot: root, operatorKey: null });
    // A pipeline there is not: the priming read fails, and tide is not primed.
    await publisher.prime([tide], async () => "no-such-pipeline");
    expect(seen).toEqual([]);
    await start(root, tide, "development");
    await publisher.pollForEpisode(tide, "film-project");
    expect(seen.find((e) => e.type === "stage.started")).toMatchObject({ data: { unit: "tide/_/_", previousState: "unknown" } });
  });

  it("reads one unit once at a time: a poll asked during a reading runs once after it", async () => {
    const tide = filmUnit("tide");
    const { bus, seen } = capture();
    const readings: { resolve: (state: string) => void }[] = [];
    let running = 0;
    let most = 0;
    const publisher = new EventPublisher({
      bus, libraryRoot: "unused", operatorKey: null,
      readStatus: async () => {
        running += 1;
        most = Math.max(most, running);
        const state = await new Promise<string>((resolve) => readings.push({ resolve }));
        running -= 1;
        return { ok: true, value: { stages: [{ stageId: "development", state, lease: { state: "none" } }] } } as never;
      },
    });
    const first = publisher.pollForEpisode(tide);
    await expect.poll(() => readings.length).toBe(1);
    readings[0]!.resolve("runnable");
    await first;

    // Three polls while a reading runs: one more reading after it, not three, never two at once.
    const a = publisher.pollForEpisode(tide);
    await expect.poll(() => readings.length).toBe(2);
    const b = publisher.pollForEpisode(tide);
    const c = publisher.pollForEpisode(tide);
    readings[1]!.resolve("running");
    await expect.poll(() => readings.length).toBe(3);
    readings[2]!.resolve("running");
    await Promise.all([a, b, c]);
    expect(readings).toHaveLength(3);
    expect(most).toBe(1);
    expect(seen.map((e) => e.type)).toEqual(["stage.started"]);
  });

  it("does not keep in silence a priming reading that a change was asked about during", async () => {
    const tide = filmUnit("tide");
    const { bus, seen } = capture();
    const readings: ((state: string) => void)[] = [];
    const publisher = new EventPublisher({
      bus, libraryRoot: "unused", operatorKey: null,
      readStatus: async () => {
        const state = await new Promise<string>((resolve) => readings.push(resolve));
        return { ok: true, value: { stages: [{ stageId: "development", state, lease: { state: "none" } }] } } as never;
      },
    });
    const priming = publisher.prime([tide]);
    await expect.poll(() => readings.length).toBe(1);
    // The stage moved, and its journal's change is heard while priming reads it.
    const poll = publisher.pollForEpisode(tide);
    readings[0]!("running");
    await expect.poll(() => readings.length).toBe(2);
    readings[1]!("running");
    await Promise.all([priming, poll]);
    expect(seen.map((e) => [e.type, e.data.previousState])).toEqual([["stage.started", "unknown"]]);
  });
});
