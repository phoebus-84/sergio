// What the library's watcher says of a path that changed (#231): whether it
// was written or removed, a file or a folder, and the unit it belongs to; and
// that it goes on saying it of a file once that file was replaced by a
// rename, as an atomic save does (#240).

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, watch as fsWatch, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import { createFilm, createScene, createShot } from "@studio/film";
import { EventBus, type GatewayEvent } from "../src/events/bus.js";
import { WorkspaceWatcher } from "../src/events/watcher.js";
import { writeText } from "../src/routes/workspace-files.js";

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

  it("says a save through the gateway of the file alone, never of the temporary file it is written through", async () => {
    const level = join(root, "lessons/series/physics/episodes/tides");
    const script = "lessons/series/physics/episodes/tides/artifacts/script.md";
    writeFileSync(join(root, script), "one");
    await heard(script, "written");
    expect((await writeText(join(root, script), Buffer.from("two"), { history: { root, levelDir: level, unit: null, origin: "agent" } })).outcome).toBe("written");
    await expect.poll(() => events.some((e) => e.type === "file-changed" && e.data.path === native(script)), { timeout: 5_000, interval: 20 }).toBe(true);
    // The temporary file is made before the rename: had it been said, it would be said first.
    const inLevel = events.filter((e) => e.type === "file-changed" && String(e.data.path).startsWith(native("lessons/series/physics/episodes/tides/artifacts/")));
    expect(inLevel.map((e) => e.data.path)).toEqual([native(script)]);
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

  it("says nothing of a renderer's or a measure's cache, and watches no folder of it", async () => {
    const episode = "lessons/series/physics/episodes/tides";
    const all: string[] = [];
    bus.subscribe({ send: (event) => void all.push(String(event.data.path)), close: () => undefined, isAlive: () => true });
    // Made after the start, as a render or a measure makes it: folders, a half-made file, its rename.
    mkdirSync(join(root, episode, ".cache/remotion/segments"), { recursive: true });
    writeFileSync(join(root, episode, ".cache/remotion/segments/0001.partial.mp4"), "half");
    renameSync(join(root, episode, ".cache/remotion/segments/0001.partial.mp4"), join(root, episode, ".cache/remotion/segments/0001.mp4"));
    mkdirSync(join(root, episode, ".making/a1"), { recursive: true });
    writeFileSync(join(root, episode, ".making/a1/clip.mp4"), "half");
    mkdirSync(join(root, "lessons/.cache/media/ab12/.poster.partial"), { recursive: true });
    writeFileSync(join(root, "lessons/.cache/media/ab12/.poster.partial/poster.jpg"), "jpeg");
    writeFileSync(join(root, episode, ".cache/remotion/segments/0002.mp4"), "later");
    // Nor of the library's locks, made and removed with every change of a file (ADR-0084).
    mkdirSync(join(root, ".locks"));
    writeFileSync(join(root, ".locks/ab12.lock"), "{}");
    writeFileSync(join(root, episode, "artifacts/script.md"), "a sentinel, written last");
    await heard(`${episode}/artifacts/script.md`, "written");
    await new Promise((r) => setTimeout(r, 100));
    expect(all).toContain(native(`${episode}/artifacts/script.md`));
    expect(all.filter((path) => path.split(sep).includes(".cache") || path.split(sep).includes(".making") || path.startsWith(".locks"))).toEqual([]);
    expect([...(watcher as unknown as { folders: Map<string, unknown> }).folders.keys()].filter((dir) => dir.split(sep).includes(".cache") || dir.split(sep).includes(".making") || dir === ".locks")).toEqual([]);
  });

  it("says a folder was made, and names no unit for a path outside every unit", async () => {
    mkdirSync(join(root, "lessons/series/physics/episodes/tides/assets"));
    expect((await heard("lessons/series/physics/episodes/tides/assets", "written")).data).toMatchObject({ entry: "folder", unit: "lessons/physics/tides" });

    writeFileSync(join(root, "lessons/series/physics/notes.md"), "a series'");
    const outside = await heard("lessons/series/physics/notes.md", "written");
    expect(outside.data.unit).toBeUndefined();
  });

  it("goes on hearing a file after it was replaced by a rename (#240)", async () => {
    const script = join(root, "lessons/series/physics/episodes/tides/artifacts/script.md");
    const path = "lessons/series/physics/episodes/tides/artifacts/script.md";
    writeFileSync(script, "first");
    await heard(path, "written");

    // An atomic save: a new file beside it, renamed over it.
    writeFileSync(`${script}.tmp`, "second");
    renameSync(`${script}.tmp`, script);
    await heard(path, "written");

    // Written again in place, and again by a rename: each is heard.
    writeFileSync(script, "third");
    await heard(path, "written");
    writeFileSync(`${script}.tmp`, "fourth");
    renameSync(`${script}.tmp`, script);
    await heard(path, "written");
    writeFileSync(script, "fifth");
    await heard(path, "written");
  });

  it("hears what is written in a folder made after it started, and after the folder is replaced", async () => {
    const shots = join(root, "tide/scenes/010-shore/shots");
    mkdirSync(join(shots, "020-sea", "artifacts"), { recursive: true });
    await heard("tide/scenes/010-shore/shots/020-sea", "written");
    writeFileSync(join(shots, "020-sea/artifacts/notes.md"), "new");
    await heard("tide/scenes/010-shore/shots/020-sea/artifacts/notes.md", "written");

    rmSync(join(shots, "020-sea"), { recursive: true });
    await heard("tide/scenes/010-shore/shots/020-sea", "removed");
    mkdirSync(join(shots, "020-sea"));
    await heard("tide/scenes/010-shore/shots/020-sea", "written");
    writeFileSync(join(shots, "020-sea/notes.md"), "again");
    await heard("tide/scenes/010-shore/shots/020-sea/notes.md", "written");
  });

  /** Every file event's path from now until `sentinel` is heard: what one burst of changes said, and nothing it did not. */
  async function pathsUntilSentinel(): Promise<string[]> {
    const sentinel = "lessons/sentinel.md";
    writeFileSync(join(root, sentinel), String(Math.random()));
    await expect.poll(() => events.some((e) => e.data.path === native(sentinel)), { timeout: 5_000, interval: 20 }).toBe(true);
    const paths = events.filter((e) => e.type === "file-changed" && e.data.path !== native(sentinel)).map((e) => `${String(e.data.path).split(sep).join("/")} ${String(e.data.change)}`);
    events.length = 0;
    return [...new Set(paths)].sort();
  }

  it("says exactly the paths a folder's removal removed", async () => {
    const sea = "tide/scenes/010-shore/shots/020-sea";
    mkdirSync(join(root, sea, "artifacts", "frames"), { recursive: true });
    writeFileSync(join(root, sea, "artifacts", "notes.md"), "x");
    await heard(`${sea}/artifacts/notes.md`, "written");
    await pathsUntilSentinel();

    rmSync(join(root, sea), { recursive: true });
    // Each removed path is said, and nothing else: no path that never was.
    expect(await pathsUntilSentinel()).toEqual(
      [sea, `${sea}/artifacts`, `${sea}/artifacts/frames`, `${sea}/artifacts/notes.md`].map((p) => `${p} removed`).sort(),
    );
  });

  it("hears an entry that has its folder's own name", async () => {
    const folder = "tide/scenes/010-shore/sketches";
    mkdirSync(join(root, folder), { recursive: true });
    await heard(folder, "written");
    writeFileSync(join(root, folder, "sketches"), "same name");
    await heard(`${folder}/sketches`, "written");
    writeFileSync(join(root, folder, "sketches"), "again");
    await heard(`${folder}/sketches`, "written");
  });

  it("does not follow a link to a folder: a write is heard once, under its own path", async () => {
    symlinkSync(root, join(root, "tide", "alias"), "dir");
    await heard("tide/alias", "written");
    await pathsUntilSentinel();
    writeFileSync(join(root, "lessons/series/physics/episodes/tides/artifacts/script.md"), "once");
    expect(await pathsUntilSentinel()).toEqual(["lessons/series/physics/episodes/tides/artifacts/script.md written"]);
  });

  it("says once, and how many, when the system runs out of watches for folders, and still starts", async () => {
    // A system with no watch to spare below the root: as Linux answers once fs.inotify.max_user_watches is spent.
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const spent = new WorkspaceWatcher(bus, {
      root, debounceMs: 30,
      watch: ((dir: string, listener: never) => {
        if (dir !== root) throw Object.assign(new Error("ENOSPC: System limit for number of file watchers reached"), { code: "ENOSPC" });
        return fsWatch(dir, listener);
      }) as never,
    });
    try {
      await spent.start();
      expect(warn).toHaveBeenCalledTimes(1);
      const message = String(warn.mock.calls[0]![0]);
      // tide, its scenes and shots, the folders of each, and the series' tree: all below the root.
      expect(message).toMatch(/\d+ folders? of the library (?:is|are) not watched/);
      expect(message).toContain("fs.inotify.max_user_watches");
      expect(Number(/(\d+) folders?/.exec(message)![1])).toBeGreaterThan(5);
      // The root is still watched.
      writeFileSync(join(root, "top.md"), "heard");
      await heard("top.md", "written");
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      await spent.stop();
      warn.mockRestore();
    }
  });
});
