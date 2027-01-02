// ---------------------------------------------------------------------------
// The library as it is, or as it would be after a change
// ---------------------------------------------------------------------------
// What a change comes to is told by reading the same files twice, as they are
// and as they would be (who-decides.ts), and at once, since what writes cannot
// wait. Links are followed as the disk does; nothing is written.
// ---------------------------------------------------------------------------

import { lstatSync, readdirSync, readlinkSync } from "node:fs";
import * as path from "node:path";
import { textHeld } from "@studio/contracts/src/budget-said.mjs";
import { mostOf, readHeldTextSync } from "@studio/contracts/src/held-files.mjs";

/** What a file would hold: a text, or its bytes, which are made a text where what it says is read; null for gone, undefined for not known. */
type Content = string | NodeJS.ArrayBufferView | null | undefined;
/** A change: files that would hold something, each at its real place; and an entry taken away, or moved to `put`. */
export interface LibraryChange {
  writes?: readonly { real: string; content: Content }[];
  op?: { taken: string; put: string | null } | undefined;
}

type Kind = "file" | "folder" | "link" | "other";
/** What a file says: its text; that nothing is there; or that something is, and cannot be read. */
export type Text = { text: string } | "absent" | "unread";

const MOST_LINKS = 40;

export class LibraryView {
  private readonly writes: Map<string, { real: string; content: Content }>;
  private readonly op: { taken: string; put: string | null } | undefined;

  /** `key`, a path as the library's disk compares it. */
  constructor(private readonly key: (file: string) => string, change: LibraryChange = {}) {
    this.writes = new Map((change.writes ?? []).map((one) => [key(one.real), one]));
    this.op = change.op;
  }

  private holds(folder: string, file: string): boolean {
    const [a, b] = [this.key(folder), this.key(file)];
    return a === b || b.startsWith(a.endsWith(path.sep) ? a : a + path.sep);
  }

  /** Where what is at `file`, a path through no link, is on the disk now; null when the change takes it away. */
  private origin(file: string): string | null {
    if (!this.op) return file;
    const { taken, put } = this.op;
    if (put !== null && this.holds(put, file)) return path.join(taken, ...file.split(path.sep).slice(put.split(path.sep).length));
    return this.holds(taken, file) ? null : file;
  }

  /** Whether the change puts something below `folder`. */
  private isAbove(folder: string): boolean {
    return [...this.writes.values()].some(({ real, content }) => content !== null && this.holds(folder, real)) ||
      (this.op !== undefined && this.op.put !== null && this.holds(folder, this.op.put));
  }

  private kind(file: string): Kind | null {
    const written = this.writes.get(this.key(file));
    if (written) return written.content === null ? null : "file";
    const origin = this.origin(file);
    if (origin !== null) {
      try {
        const stat = lstatSync(origin);
        return stat.isSymbolicLink() ? "link" : stat.isDirectory() ? "folder" : stat.isFile() ? "file" : "other";
      } catch (error) {
        if (!isGone(error)) return "other";
      }
    }
    return this.isAbove(file) ? "folder" : null;
  }

  /** Where `file` leads, through whatever links, and what is there, as the disk finds it: on the way through what is no folder, also by a slash or a dot after it, is an error there (`other`), and no absence. */
  private resolve(file: string): { real: string; kind: Kind | null; linked: boolean } {
    const { root } = path.parse(file);
    let at = root;
    let hops = 0;
    let isFolder = true;
    const left = file.slice(root.length).split(path.sep).filter(Boolean);
    while (left.length > 0) {
      const name = left.shift()!;
      if (!isFolder) return { real: path.join(at, name, ...left), kind: "other", linked: hops > 0 };
      if (name === ".") continue;
      if (name === "..") {
        at = path.dirname(at);
        continue;
      }
      const next = path.join(at, name);
      const kind = this.kind(next);
      if (kind === null) return { real: path.join(next, ...left), kind: null, linked: hops > 0 };
      if (kind !== "link") {
        at = next;
        isFolder = kind === "folder";
        continue;
      }
      if ((hops += 1) > MOST_LINKS) return { real: next, kind: "other", linked: true };
      let to: string;
      try {
        to = readlinkSync(this.origin(next)!);
      } catch {
        return { real: next, kind: "other", linked: true };
      }
      if (path.isAbsolute(to)) at = path.parse(to).root;
      const names = (path.isAbsolute(to) ? to.slice(path.parse(to).root.length) : to).split(path.sep === "\\" ? /[\\/]/ : "/");
      // A slash at its end asks for a folder, as a dot after it does.
      if (names.at(-1) === "") names.push(".");
      left.unshift(...names.filter(Boolean));
    }
    return { real: at, kind: at === root ? "folder" : this.kind(at), linked: hops > 0 };
  }

  /** What the file at `file` says. A link that leads to nothing, what is no regular file, and one longer than any is something that cannot be read. */
  read(file: string): Text {
    const { real, kind, linked } = this.resolve(file);
    if (kind === null) return linked ? "unread" : "absent";
    if (kind !== "file") return "unread";
    const written = this.writes.get(this.key(real));
    if (written) return written.content !== null && written.content !== undefined && Buffer.byteLength(written.content) <= mostOf("pipeline") ? { text: textHeld(written.content) } : "unread";
    try {
      return { text: readHeldTextSync("pipeline", this.origin(real)!) };
    } catch {
      return "unread";
    }
  }

  /** What the settings at `file` say, as a reader of the disk finds them (sheet-reviews.mjs): where a link leads to nothing, there are none. `unknown`: they would be written, and what they would say was not told. */
  settings(file: string): Text | "unknown" {
    const { real, kind } = this.resolve(file);
    if (kind === null) return "absent";
    const written = this.writes.get(this.key(real));
    return written && written.content === undefined ? "unknown" : this.read(file);
  }

  /** The folder at `file`, links followed: where it is now on the disk, in a form that tells two apart; null when none is there, or it is new. */
  folder(file: string): string | null {
    const { real, kind } = this.resolve(file);
    if (kind !== "folder") return null;
    return this.origin(real);
  }

  /** What the folder at `file` holds, by name; `absent`, or `unread` when it is there and cannot be listed. */
  list(file: string): Map<string, Kind> | "absent" | "unread" {
    const { real, kind, linked } = this.resolve(file);
    if (kind === null) return linked ? "unread" : "absent";
    if (kind !== "folder") return "unread";
    const names = new Set<string>();
    const origin = this.origin(real);
    if (origin !== null) {
      try {
        for (const name of readdirSync(origin)) names.add(name);
      } catch (error) {
        if (!isGone(error)) return "unread";
      }
    }
    for (const place of [...[...this.writes.values()].map((one) => one.real), ...(this.op?.put ? [this.op.put] : [])]) {
      if (this.key(place) !== this.key(real) && this.holds(real, place)) {
        const name = place.split(path.sep)[real === path.parse(real).root ? 1 : real.split(path.sep).length]!;
        if (![...names].some((one) => this.key(path.join(real, one)) === this.key(path.join(real, name)))) names.add(name);
      }
    }
    return new Map([...names].sort().flatMap((name) => {
      const is = this.kind(path.join(real, name));
      return is === null ? [] : [[name, is] as const];
    }));
  }
}

const isGone = (error: unknown): boolean => ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "");
