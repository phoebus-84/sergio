// A stage's event says which unit it is about, as every other event about a
// unit does (#208): with two films open, each film's own unit is `_/_`.

import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, filmUnit, unitDir, type UnitRef } from "@studio/film";
import { appendJournalEvent } from "@studio/contracts/src/journal.mjs";
import { EventPublisher } from "../src/events/publisher.js";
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
});
