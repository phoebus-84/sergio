// What the library's watcher says of a path that changed (#231): whether it
// was written or removed, a file or a folder, and the unit it belongs to.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { createFilm, createScene, createShot } from "@studio/film";
import { EventBus, type GatewayEvent } from "../src/events/bus.js";
import { WorkspaceWatcher } from "../src/events/watcher.js";

describe("the library's watcher", () => {
  let root: string;
  let bus: EventBus;
  let events: GatewayEvent[];
  let watcher: WorkspaceWatcher;
  const native = (path: string) => path.split("/").join(sep);

  beforeEach(async () => {
    root = realpathSync(mkdtempSync(join(tmpdir(), "gw-watcher-")));
    mkdirSync(join(root, "lessons", "series", "physics", "episodes", "tides", "artifacts"), { recursive: true });
    createFilm(root, { slug: "tide", title: "Tide", format: "scope-24" });
    createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
    createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
    bus = new EventBus();
    events = [];
    bus.subscribe({ send: (event) => void events.push(event), close: () => undefined, isAlive: () => true });
    watcher = new WorkspaceWatcher(bus, { root, debounceMs: 30 });
    await watcher.start();
  });

  afterEach(async () => {
    await watcher.stop();
    rmSync(root, { recursive: true, force: true });
  });

  /** The last file event about `path`, once one says `change`. */
  async function heard(path: string, change: string): Promise<GatewayEvent> {
    let found: GatewayEvent | undefined;
    await expect.poll(() => {
      found = events.find((e) => e.type === "file-changed" && e.data.path === native(path) && e.data.change === change);
      return found !== undefined;
    }, { timeout: 5_000, interval: 20 }).toBe(true);
    events.length = 0;
    return found!;
  }

  it("says a file was written, and names the unit it belongs to", async () => {
    writeFileSync(join(root, "lessons/series/physics/episodes/tides/artifacts/script.md"), "one");
    const written = await heard("lessons/series/physics/episodes/tides/artifacts/script.md", "written");
    expect(written.data).toMatchObject({ change: "written", entry: "file", unit: "lessons/physics/tides" });

    writeFileSync(join(root, "tide/scenes/010-shore/shots/010-sky/notes.md"), "a shot's");
    expect((await heard("tide/scenes/010-shore/shots/010-sky/notes.md", "written")).data).toMatchObject({ unit: "tide/010-shore/010-sky" });

    writeFileSync(join(root, "tide/scenes/010-shore/notes.md"), "a scene's");
    expect((await heard("tide/scenes/010-shore/notes.md", "written")).data).toMatchObject({ unit: "tide/010-shore/_" });

    writeFileSync(join(root, "tide/notes.md"), "the film's");
    expect((await heard("tide/notes.md", "written")).data).toMatchObject({ unit: "tide/_/_" });
  });

  it("says a file was removed", async () => {
    const file = join(root, "tide/notes.md");
    writeFileSync(file, "soon gone");
    await heard("tide/notes.md", "written");
    rmSync(file);
    const removed = await heard("tide/notes.md", "removed");
    expect(removed.data).toMatchObject({ change: "removed", unit: "tide/_/_" });
    expect(removed.data.entry).toBeUndefined();
  });

  it("says a folder was made, and names no unit for a path outside every unit", async () => {
    mkdirSync(join(root, "lessons/series/physics/episodes/tides/assets"));
    expect((await heard("lessons/series/physics/episodes/tides/assets", "written")).data).toMatchObject({ entry: "folder", unit: "lessons/physics/tides" });

    writeFileSync(join(root, "lessons/series/physics/notes.md"), "a series'");
    const outside = await heard("lessons/series/physics/notes.md", "written");
    expect(outside.data.unit).toBeUndefined();
  });
});
