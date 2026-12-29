// ---------------------------------------------------------------------------
// Workspace file watcher
// ---------------------------------------------------------------------------
// Watches the library root for file changes and emits workspace-change
// events through the EventBus, with debouncing.
//
// On macOS and Windows one recursive fs.watch does it: the system watches the
// tree. On Linux, Node's recursive watch is made in JavaScript and watches
// each file by itself; a file replaced by a rename (an atomic save, the
// gateway's own PUT …/file/* among them) loses its watch, and nothing more
// was heard of that path while the gateway ran (#240). There the watcher
// keeps one watch per folder instead, which hears its entries by name
// whatever replaced them, and arms one for each folder made under it.
// ---------------------------------------------------------------------------

import * as fs from "node:fs";
import * as path from "node:path";
import type { EventBus } from "./bus.js";
import { createEvent } from "./bus.js";
import { isSessionRecord } from "../agent/session-record.js";
import { isWriteTemporary } from "@studio/contracts/src/write-temporary.mjs";
import { REQUESTS_DIR, STAGING_DIR } from "@studio/contracts/src/engine-records.mjs";
import { LIBRARY_LOCKS_DIR } from "@studio/contracts/src/file-locks.mjs";
import { unitKey } from "@studio/film";
import { unitContaining } from "./production-watch.js";
import { say } from "../logging/index.js";

export interface WatcherOptions {
  /** Library root directory to watch. */
  root: string;
  /** Debounce window in ms (default 500). */
  debounceMs?: number;
  /** Interval for polling-based detection when native watcher misses events. */
  pollIntervalMs?: number;
  /** How one folder is watched on Linux; fs.watch by default. Given by tests that make the system run out of watches. */
  watch?: (dir: string, listener: (eventType: string, filename: string | null) => void) => fs.FSWatcher;
}

/** Whether this system's fs.watch watches a tree itself. */
/**
 * A path in a cache: the renderer's (a unit's .cache/remotion) or the
 * measures' (a project's .cache/media). The machine's own, rebuilt from the
 * library, read by no client: a render or a measure writes many files there,
 * half-made ones among them, and none is news. Not said, and not watched.
 * Nor are the library's own locks, made and removed with every change, nor
 * what a unit's tools at work are making (.making), nor the keys of the
 * requests that started a level's work (.requests).
 */
const isMachines = (rel: string): boolean => {
  const names = rel.split(path.sep);
  return names.includes(".cache") || names.includes(STAGING_DIR) || names.includes(REQUESTS_DIR) || names[0] === LIBRARY_LOCKS_DIR;
};

const NATIVE_RECURSIVE = process.platform === "darwin" || process.platform === "win32";

export class WorkspaceWatcher {
  private bus: EventBus;
  private root: string;
  private debounceMs: number;
  private watcher: fs.FSWatcher | null = null;
  /** Without a native recursive watch: one watch per folder, by its path relative to the root ("" the root). */
  private folders = new Map<string, fs.FSWatcher>();
  private stopped = false;
  private watchFolder: NonNullable<WatcherOptions["watch"]>;
  /** Folders below the root left unwatched because the system had no watch to spare, and whether that was said. */
  private unwatched = 0;
  private warned = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private pendingPaths = new Set<string>();

  /** One recursive watch (macOS, Windows), or one per folder. */
  private readonly recursive = NATIVE_RECURSIVE;

  constructor(bus: EventBus, options: WatcherOptions) {
    this.bus = bus;
    this.root = options.root;
    this.debounceMs = options.debounceMs ?? 500;
    this.watchFolder = options.watch ?? ((dir, listener) => fs.watch(dir, listener));
  }

  /** Start watching the workspace. */
  async start(): Promise<void> {
    this.stopped = false;
    // Ensure the root exists
    try {
      await fs.promises.access(this.root);
    } catch {
      // Root doesn't exist yet — we'll still try to watch (fs.watch may fail gracefully)
    }

    if (!this.recursive) {
      this.starting = true;
      this.watchTree("");
      this.starting = false;
      this.warnUnwatched();
      return;
    }

    try {
      this.watcher = fs.watch(this.root, { recursive: true }, (_eventType, filename) => {
        if (filename) this.changed(filename);
      });

      this.watcher.on("error", (err) => {
        // Log but don't crash
        say(`Workspace watcher error: ${err.message}`);
      });
    } catch (err) {
      say(`Failed to start workspace watcher: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Stop watching. */
  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.watcher) {
      this.watcher.close();
      this.watcher = null;
    }
    for (const watch of this.folders.values()) watch.close();
    this.folders.clear();
  }

  /** A path under the root changed: said at the next flush. */
  private changed(filename: string): void {
    // A unit's record of its session with the agent changes with each thing
    // the agent says or does; `session-entry` announces it (ADR-0064).
    if (isSessionRecord(path.dirname(filename), path.basename(filename))) return;
    // The file a save is written through before its rename: the save is
    // said of the file it writes, once. A folder being deleted is renamed so
    // too: nothing in it is news.
    if (filename.split(path.sep).some(isWriteTemporary)) return;
    if (isMachines(filename)) return;
    this.pendingPaths.add(filename);
    this.scheduleFlush();
  }

  /** Watch a folder and every folder under it that is not watched yet. */
  private watchTree(relDir: string): void {
    if (this.stopped || this.folders.has(relDir) || isMachines(relDir) || isWriteTemporary(relDir)) return;
    const dir = path.join(this.root, relDir);
    let watch: fs.FSWatcher;
    let inode: number | null = null;
    try {
      inode = fs.lstatSync(dir).ino;
    } catch { /* gone already: fs.watch says so below */ }
    try {
      watch = this.watchFolder(dir, (eventType, filename) => {
        if (!filename) return;
        // A folder removed or moved away is told so on its own watch, under
        // its own name: that is not an entry of it (a/b/b), and its parent's
        // watch says the folder went. Its watch is closed (#240 review).
        if (eventType === "rename" && relDir !== "" && filename === path.basename(relDir) && !this.isFolder(relDir, inode)) {
          this.unwatchTree(relDir);
          return;
        }
        const rel = relDir ? path.join(relDir, filename) : filename;
        // Something came or went by this name: a folder made or renamed here
        // is watched in turn, and the watches of one that went are closed.
        if (eventType === "rename") this.renamed(rel);
        this.changed(rel);
      });
    } catch (err) {
      // A folder gone before it could be watched, or one that cannot be read.
      if (relDir === "") say(`Failed to start workspace watcher: ${err instanceof Error ? err.message : String(err)}`);
      else if (["ENOSPC", "EMFILE"].includes((err as NodeJS.ErrnoException).code ?? "")) {
        // No watch to spare: this folder and every one under it go unheard. Said once.
        this.unwatched += 1 + this.foldersUnder(relDir);
        if (!this.starting) this.warnUnwatched();
      }
      return;
    }
    watch.on("error", () => this.unwatchTree(relDir));
    this.folders.set(relDir, watch);
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) this.watchTree(relDir ? path.join(relDir, entry.name) : entry.name);
    }
  }

  /** While start() arms the watches: what runs out is said once, when they are all armed. */
  private starting = false;

  /** How many folders are under one, at any depth, links not followed. */
  private foldersUnder(relDir: string): number {
    let count = 0;
    try {
      for (const entry of fs.readdirSync(path.join(this.root, relDir), { withFileTypes: true })) {
        if (entry.isDirectory()) count += 1 + this.foldersUnder(path.join(relDir, entry.name));
      }
    } catch { /* gone or unreadable */ }
    return count;
  }

  /** Say, once, that folders of the library are not watched, and what to raise. */
  private warnUnwatched(): void {
    if (this.warned || this.unwatched === 0) return;
    this.warned = true;
    const n = this.unwatched;
    say(
      `Workspace watcher: ${n} ${n === 1 ? "folder" : "folders"} of the library ${n === 1 ? "is" : "are"} not watched: the system has no file watch to spare, ` +
      `and changes there reach no client. Raise fs.inotify.max_user_watches (sysctl), or the open-file limit, and restart the gateway.`,
      "warn",
    );
  }

  /** Whether the folder that was watched is still at its path: the same folder, not one made in its place. */
  private isFolder(relDir: string, inode: number | null): boolean {
    try {
      const stat = fs.lstatSync(path.join(this.root, relDir));
      return stat.isDirectory() && (inode === null || stat.ino === inode);
    } catch {
      return false;
    }
  }

  /** An entry came or went by a rename, a creation or a removal. */
  private renamed(rel: string): void {
    let isFolder = false;
    try {
      // lstat: a link to a folder is not followed. A link to the root would
      // watch the library twice, and say each write again under the link.
      isFolder = fs.lstatSync(path.join(this.root, rel)).isDirectory();
    } catch { /* gone */ }
    if (!isFolder) {
      this.unwatchTree(rel);
      return;
    }
    // A folder that replaced another of its name is a new folder: watch it afresh.
    this.unwatchTree(rel);
    this.watchTree(rel);
    // What was made in it before its watch was armed is said too.
    this.pendingUnder(rel);
  }

  /** Close the watches of a folder and of every folder under it. */
  private unwatchTree(relDir: string): void {
    const prefix = relDir + path.sep;
    for (const [dir, watch] of [...this.folders]) {
      if (dir === relDir || dir.startsWith(prefix)) {
        watch.close();
        this.folders.delete(dir);
      }
    }
  }

  /** Every path under a folder just watched, said as changed. */
  private pendingUnder(relDir: string): void {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(path.join(this.root, relDir), { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = path.join(relDir, entry.name);
      if (isMachines(rel)) continue;
      this.changed(rel);
      if (entry.isDirectory()) this.pendingUnder(rel);
    }
  }

  /** Schedule a debounced flush of pending changes. */
  private scheduleFlush(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), this.debounceMs);
  }

  /** Flush pending changes as events. */
  private async flush(): Promise<void> {
    if (this.pendingPaths.size === 0) return;

    const paths = [...this.pendingPaths];
    this.pendingPaths.clear();
    this.timer = null;

    for (const relPath of paths) {
      const episodeSlug = this.inferEpisodeSlug(relPath);
      const absolute = path.join(this.root, relPath);
      // What is there now, when the event is said (#231): several changes of
      // one path within the pause are one event, and say where it ended up.
      let what: { change: "written"; entry: "file" | "folder" } | { change: "removed" };
      try {
        const stat = await fs.promises.stat(absolute);
        what = { change: "written", entry: stat.isDirectory() ? "folder" : "file" };
      } catch {
        what = { change: "removed" };
      }
      const unit = unitContaining(this.root, relPath);
      const event = createEvent(
        "workspace",
        "file-changed",
        {
          path: relPath,
          absolute,
          ...what,
          ...(unit ? { unit: unitKey(unit) } : {}),
        },
        episodeSlug,
      );

      this.bus.publish(event);
    }
  }

  /** Infer the episode slug from a relative path like "channel/series/episode/file". */
  private inferEpisodeSlug(relPath: string): string | undefined {
    const parts = relPath.split(path.sep);
    if (parts.length >= 3) {
      return `${parts[0]}/${parts[1]}/${parts[2]}`;
    }
    return undefined;
  }
}
