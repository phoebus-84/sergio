// ---------------------------------------------------------------------------
// A channel as its own git repository (avg-d1x, phase 5)
// ---------------------------------------------------------------------------
// A channel's code, releases and data — specs, templates, kits, themes, takes'
// records, timings, timelines, journals, reviews — are text, small, and
// versioned in the channel's own repository, which several people can share.
// Its heavy media are not: pictures, audio and video stay out of git, and
// media.lock.jsonl names each one by its path, sha256 and size, one line a
// file, so a collaborator who pulls knows exactly which files they lack and
// can fetch them by hash (the storage that serves them is a later issue).
//
// The lock is shared work, so it never forgets: a file the lock names stays
// named on a machine that has not fetched it, until someone prunes it on
// purpose. Its lines merge by union; a file two people named differently
// shows twice until the next `vpr channel media` settles it from the bytes.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { closeSync, existsSync, lstatSync, readSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative, sep } from "node:path";
import { entriesIn, noText, openIn, ownBytes, ownText, placesOf, putOwn, requireWritable, sayingWritten, shown, Unwritten } from "./channel-files.js";
import { isWork, LOCAL_PLACES, localPlaceOf, TRAVELLING_EXAMPLE, WORK_EXAMPLES } from "@studio/contracts/src/travels.mjs";
import { libraryGit, LOCAL_FOLDERS, type LibraryGit, type OffIndex } from "./library-git.js";

export const MEDIA_LOCK = "media.lock.jsonl";

/** What counts as heavy media: kept out of git, named in the lock. */
export const MEDIA_EXTENSIONS = [
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".tif", ".tiff", ".psd",
  ".mp4", ".mov", ".mkv", ".webm",
  ".wav", ".mp3", ".m4a", ".aac", ".flac", ".ogg",
  ".woff", ".woff2", ".ttf", ".otf",
  ".blend", ".zip",
];

/** Folders never versioned nor locked: what a machine makes for itself. */
const LOCAL_DIRS = new Set<string>([".git", ...LOCAL_FOLDERS]);

/** `*.[pP][nN][gG]`: git's ignore rules are case-sensitive on Linux. */
const anyCase = (ext: string) => `*${[...ext].map((c) => (/[a-z]/.test(c) ? `[${c}${c.toUpperCase()}]` : c)).join("")}`;

const GITIGNORE_AT = ".gitignore";
const GITATTRIBUTES_AT = ".gitattributes";

const MEDIA_RULES = `# A channel's repository (vpr channel init): its text is versioned here; its
# heavy media are not. ${MEDIA_LOCK} names each of them by hash and size:
# \`vpr channel media <channel>\` updates it, \`--check\` says what you lack.

# Heavy media, in any case
${MEDIA_EXTENSIONS.map(anyCase).join("\n")}

# What a machine makes for itself
.cache/
node_modules/
*.tmp
# A rebuild's backup of the timeline it replaced: git keeps the history now.
*.bak.json
.DS_Store
`;

/** The places that stay on the machine whose rules, in their order, these bytes of a .gitignore do not have. */
function missingRules(content: Buffer): typeof LOCAL_PLACES {
  const lines = content.toString("latin1").split("\n").map((line) => line.trimEnd());
  return LOCAL_PLACES.filter(({ rules }) => {
    let at = -1;
    return !rules.every((rule) => (at = lines.indexOf(rule, at + 1)) >= 0);
  });
}

/** A .gitignore with the rules it lacks for what stays on the machine, after all it has: not a line of it is changed. */
function withRules(content: Buffer): Buffer {
  const missing = missingRules(content);
  if (missing.length === 0) return content;
  const joint = content.length === 0 ? "" : content.at(-1) === 0x0a ? "\n" : "\n\n";
  const block = `${joint}# What stays on this machine, and is not for who shares the channel (vpr channel init).
# A rule of yours that is to say otherwise goes below.
${missing.flatMap(({ rules }) => rules).join("\n")}
`;
  // with the line ends it has
  const end = content.indexOf(0x0a);
  return Buffer.concat([content, Buffer.from(end > 0 && content[end - 1] === 0x0d ? block.replaceAll("\n", "\r\n") : block)]);
}

const GITIGNORE = withRules(Buffer.from(MEDIA_RULES));

const GITATTRIBUTES = `# Stage journals are append-only: two people adding events merge by union.
**/journal/*.jsonl merge=union
# One line a media file: two people naming new media merge by union too.
${MEDIA_LOCK} merge=union
# Sealed bundles are built, never edited by hand.
*.cjs -diff linguist-generated
`;

/** What the engine writes in a channel for git, where there is none. */
const OWN = [[GITIGNORE_AT, GITIGNORE], [GITATTRIBUTES_AT, Buffer.from(GITATTRIBUTES)]] as const;

/** A file by its bytes, or a symlink by where it points (never followed). */
export type MediaEntry = { hash: string; size: number } | { link: string };

const HEADER = { apiVersion: "studio.video/v1alpha1", kind: "MediaLock" } as const;

const isMedia = (file: string) => MEDIA_EXTENSIONS.includes(extname(file).toLowerCase());
/** Relative, `/`-separated and NFC: macOS and Linux spell é the same way in the lock. */
const keyOf = (channelDir: string, file: string) => relative(channelDir, file).split(sep).join("/").normalize("NFC");
const sameEntry = (a: MediaEntry, b: MediaEntry) =>
  "link" in a ? "link" in b && a.link === b.link : "hash" in b && a.hash === b.hash && a.size === b.size;

/** Every heavy media file of the channel, by its key, outside what stays on the machine. Symlinks are not followed. Throws, as nothing is written yet, where a name is no text: the lock could not name it. */
function mediaFiles(channelDir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    for (const { name, isText, entry } of entriesIn(dir)) {
      const file = join(dir, name);
      if (!isText && (entry.isDirectory() || isMedia(name))) {
        throw noText(relative(channelDir, dir), entry);
      }
      if (entry.isDirectory()) {
        if (!LOCAL_DIRS.has(name)) walk(file);
      } else if ((entry.isFile() || entry.isSymbolicLink()) && isMedia(name)) {
        const key = keyOf(channelDir, file);
        if (!localPlaceOf(key)) out.set(key, file);
      }
    }
  };
  walk(channelDir);
  return new Map([...out].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** The files of the channel that are `wanted`, by their paths, outside the local folders; what has a name that is no text is passed over. */
function filesOf(channelDir: string, wanted: (path: string) => boolean): string[] {
  const walk = (folder: string): string[] => entriesIn(join(channelDir, folder)).flatMap(({ name, isText, entry }) => {
    const path = folder + name;
    if (!isText) return [];
    if (entry.isDirectory()) return LOCAL_DIRS.has(name) ? [] : walk(`${path}/`);
    return entry.isFile() && wanted(path) ? [path] : [];
  });
  return walk("").sort();
}

/** sha256 of an open file read in chunks: a video of any size, never whole in memory. */
function hashOf(fd: number): string {
  const hash = createHash("sha256");
  const buffer = Buffer.allocUnsafe(1 << 20);
  for (let read; (read = readSync(fd, buffer, 0, buffer.length, null)) > 0;) hash.update(buffer.subarray(0, read));
  return `sha256:${hash.digest("hex")}`;
}

/** Where the hashes of this machine's files are kept, in the channel. */
const HASHES = ".cache/media-hashes.json";

/**
 * A file's entry, its hash from this machine's cache when its size and mtime
 * have not moved: hashing 1.7 GB on every call would be the slow part. The
 * cache is local (.cache/), never versioned: mtimes mean nothing elsewhere.
 * `verify` hashes every byte again.
 */
function hasher(channelDir: string, options: { verify?: boolean } = {}) {
  let cache: Record<string, { size: number; mtimeMs: number; hash: string }> = {};
  if (!options.verify) {
    try {
      cache = JSON.parse(ownText(channelDir, HASHES) ?? "{}");
    } catch { /* none that can be read: every file is hashed */ }
  }
  const next: typeof cache = {};
  return {
    entry(key: string, file: string): MediaEntry {
      const seen = lstatSync(file);
      const { size, mtimeMs } = seen;
      const hit = cache[key];
      if (!seen.isSymbolicLink() && hit && hit.size === size && hit.mtimeMs === mtimeMs) {
        next[key] = hit;
        return { hash: hit.hash, size };
      }
      const opened = openIn(channelDir, relative(channelDir, file).split(sep).join("/"));
      if ("link" in opened) return { link: opened.link.toString("utf-8") };
      try {
        const entry = { hash: hashOf(opened.fd), size: Number(opened.stat.size) };
        next[key] = { ...entry, mtimeMs };
        return entry;
      } finally {
        closeSync(opened.fd);
      }
    },
    save() {
      putOwn(channelDir, HASHES, JSON.stringify(next));
    },
  };
}

/**
 * The lock's entries by key. A key may hold two entries after a union merge
 * of two people's lines; identical lines count once. A missing lock is empty.
 */
export function readMediaLock(channelDir: string): Map<string, MediaEntry[]> {
  const out = new Map<string, MediaEntry[]>();
  for (const [index, line] of (ownText(channelDir, MEDIA_LOCK) ?? "").split("\n").entries()) {
    if (!line.trim()) continue;
    let row: Record<string, unknown>;
    try {
      row = JSON.parse(line);
    } catch {
      throw new Error(`${MEDIA_LOCK} line ${index + 1} is not JSON (a merge conflict left in it?)`);
    }
    if (row.kind === HEADER.kind) continue;
    const key = typeof row.path === "string" ? row.path.normalize("NFC") : "";
    const entry: MediaEntry | null = typeof row.link === "string" ? { link: row.link }
      : typeof row.hash === "string" && typeof row.size === "number" ? { hash: row.hash, size: row.size } : null;
    if (!key || !entry) throw new Error(`${MEDIA_LOCK} line ${index + 1} names no path with a hash and size, or a link`);
    // one that stays on a machine is nobody's to fetch: a lock written before names some. None ever named a cache: that one is left for who refuses it
    if ((localPlaceOf(key) ?? ".cache/") !== ".cache/") continue;
    const entries = out.get(key) ?? [];
    if (!entries.some((e) => sameEntry(e, entry))) entries.push(entry);
    out.set(key, entries);
  }
  return out;
}

/**
 * Name every heavy file on this machine in the lock, as it is now, keeping
 * what the lock names that this machine lacks: another person's media, not
 * fetched here. `prune` forgets those instead: files deleted on purpose.
 */
export function writeMediaLock(
  channelDir: string,
  options: { prune?: boolean; verify?: boolean } = {},
): { files: number; bytes: number; absent: number; pruned: number } {
  return sayingWritten((written) => {
    requireWritable(channelDir);
    return lockMedia(channelDir, options, written);
  });
}

function lockMedia(channelDir: string, options: { prune?: boolean; verify?: boolean }, written: string[]): ReturnType<typeof writeMediaLock> {
  placesOf(channelDir, [HASHES, MEDIA_LOCK]);
  const before = readMediaLock(channelDir);
  const hash = hasher(channelDir, options);
  const lines = new Map<string, MediaEntry[]>();
  let bytes = 0;
  for (const [key, file] of mediaFiles(channelDir)) {
    const entry = hash.entry(key, file);
    lines.set(key, [entry]);
    if ("size" in entry) bytes += entry.size;
  }
  hash.save();
  written.push(HASHES);
  let absent = 0;
  let pruned = 0;
  for (const [key, entries] of before) {
    if (lines.has(key)) continue;
    if (options.prune) pruned++;
    else {
      lines.set(key, entries);
      absent++;
    }
  }
  const rows = [...lines].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .flatMap(([path, entries]) => entries.map((entry) => JSON.stringify({ path, ...entry })));
  putOwn(channelDir, MEDIA_LOCK, [JSON.stringify(HEADER), ...rows, ""].join("\n"));
  written.push(MEDIA_LOCK);
  return { files: lines.size, bytes, absent, pruned };
}

export interface MediaCheck {
  ok: boolean;
  /** Named in the lock, not on this machine: to fetch. */
  missing: string[];
  /** On this machine, but not the bytes (or the link) the lock names. */
  changed: string[];
  /** On this machine, not yet named: `vpr channel media` adds them. */
  unlisted: string[];
}

/** The channel's heavy media against its lock. Reads only; `verify` ignores the hash cache. */
export function checkMedia(channelDir: string, options: { verify?: boolean; pathPrefix?: string; paths?: ReadonlySet<string> } = {}): MediaCheck {
  if (!existsSync(join(channelDir, MEDIA_LOCK))) throw new Error(`${MEDIA_LOCK} is missing: make it with vpr channel media`);
  const lock = readMediaLock(channelDir);
  const hash = hasher(channelDir, options);
  const inScope = (key: string) => !options.pathPrefix || key === options.pathPrefix || key.startsWith(`${options.pathPrefix}/`) || options.paths?.has(key);
  const onDisk = new Map([...mediaFiles(channelDir)].filter(([key]) => inScope(key)));
  const missing: string[] = [];
  const changed: string[] = [];
  for (const [key, entries] of [...lock].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (!inScope(key)) continue;
    const file = onDisk.get(key);
    if (!file) missing.push(key);
    else {
      const entry = hash.entry(key, file);
      if (!entries.some((e) => sameEntry(e, entry))) changed.push(key);
    }
    onDisk.delete(key);
  }
  const unlisted = [...onDisk.keys()];
  return { ok: missing.length === 0 && changed.length === 0 && unlisted.length === 0, missing, changed, unlisted };
}

export interface ChannelRepo {
  created: string[];
  kept: string[];
  /** What the .gitignore that was there now leaves out besides: places that stay on this machine. */
  added: string[];
  media: { files: number; bytes: number; absent: number; pruned: number };
  /** Media on this machine that git would commit: a .gitignore kept from before does not leave them out. */
  notIgnored: string[];
  /** What to tell the person: what the kept .gitattributes lacks for merging by union, and the media their .gitignore does not leave out. */
  warnings: string[];
  /** Of the engine's own files, those the last commit does not have as they are. */
  uncommitted: string[];
  commit: string | null;
}

/**
 * Make `channelDir` a git repository: .gitignore and .gitattributes as above
 * (a repository or a file already there is kept as it is), the lock written,
 * and with `commit` a commit — the first of a repository holds everything
 * (but media that a kept .gitignore does not leave out: it says which), a later
 * one only the engine's own files — or none when nothing changed. git runs
 * as library-git.ts says: nothing the repository's settings name, nor the
 * person's own filters and signing.
 */
export function initChannelRepo(
  channelDir: string,
  options: { commit?: boolean; author?: { name: string; email: string }; /** Told, in words, how far a long run is. */ telling?: (message: string) => void } = {},
): ChannelRepo {
  return sayingWritten((written) => initNow(channelDir, options, written));
}

function initNow(channelDir: string, options: NonNullable<Parameters<typeof initChannelRepo>[1]>, written: string[]): ChannelRepo {
  if (!existsSync(channelDir) || !statSync(channelDir).isDirectory()) throw new Error(`${shown(channelDir)} is not a channel folder`);
  const git = libraryGit(channelDir);
  placesOf(channelDir, [GITIGNORE_AT, GITATTRIBUTES_AT, HASHES, MEDIA_LOCK]);
  mediaFiles(channelDir);
  if (options.commit) git.requireIdentity(options.author);
  requireWritable(channelDir);
  const created: string[] = [];
  const kept: string[] = [];
  const added: string[] = [];
  if (existsSync(join(channelDir, ".git"))) kept.push(".git");
  else {
    try {
      git.init();
    } finally {
      // git may leave some of one that it could not make
      if (existsSync(join(channelDir, ".git"))) written.push(".git");
    }
  }
  for (const [name, content] of OWN) {
    const there = ownBytes(channelDir, name);
    if (there && name === GITIGNORE_AT) added.push(...addRules(channelDir, there));
    if (added.length > 0 && name === GITIGNORE_AT) written.push(name);
    if (there) kept.push(name);
    else {
      putOwn(channelDir, name, content);
      written.push(name);
      created.push(name);
    }
  }
  const media = lockMedia(channelDir, {}, written);
  created.push(MEDIA_LOCK);

  // git is asked by the names on the disk, whatever way they are spelled
  const files = [...mediaFiles(channelDir)].map(([key, file]) => ({ key, name: relative(channelDir, file).split(sep).join("/") }));
  const ignored = git.ignored(files.map(({ name }) => name));
  const notIgnored = files.map(({ key }) => key).filter((key) => !ignored.has(key));
  const warnings: string[] = [];
  const merge = (path: string) => git.ask(["check-attr", "merge", "--", path]).trim().endsWith(": union");
  if (!merge(MEDIA_LOCK)) warnings.push(`.gitattributes does not merge ${MEDIA_LOCK} by union: add "${MEDIA_LOCK} merge=union"`);
  if (!merge("series/x/episodes/y/journal/events.jsonl")) warnings.push('.gitattributes does not merge stage journals by union: add "**/journal/*.jsonl merge=union"');

  let commit: string | null = null;
  if (options.commit) {
    const mine = OWN.flatMap(([path, content]) => {
      const wanted = ofOurs(git, channelDir, path, content);
      return wanted ? [[path, wanted] as const] : [];
    });
    const contents = new Map(mine.filter(([path, wanted]) => !ownBytes(channelDir, path)?.equals(wanted)));
    const made = git.commit(`The channel as a repository: its media named in ${MEDIA_LOCK}`, [...mine.map(([path]) => path), MEDIA_LOCK], { author: options.author, contents, never: (path) => localPlaceOf(path) !== null, telling: options.telling, leaving: notIgnored, own: [...OWN.map(([path]) => path), MEDIA_LOCK] });
    commit = made.id;
    warnings.push(...offIndex(made.off));
  }
  const committed = git.committed();
  const staged = git.staged();
  const some = (paths: readonly string[]) => ({
    many: `${paths.length} media file${paths.length > 1 ? "s" : ""}`,
    names: few(paths),
    one: paths.length === 1,
  });
  const out = notIgnored.filter((path) => !committed.has(path) && !staged.has(path));
  if (out.length > 0) {
    const { many, names, one } = some(out);
    warnings.push(commit
      ? `${many} ${one ? "is" : "are"} not in this commit, because heavy media stay out of git and your .gitignore does not leave ${one ? "it" : "them"} out: ${names}. ${MEDIA_LOCK} names ${one ? "it; add it" : "them; add them"} to .gitignore, or a later git add -A takes ${one ? "it" : "them"} in. Until then git clean, run by hand, would delete ${one ? "it" : "them"}`
      : `your .gitignore leaves ${many} to git: ${names}. Add ${one ? "it" : "them"} to .gitignore before you commit`);
  }
  const waiting = files.map(({ key }) => key).filter((path) => staged.has(path) && !committed.has(path));
  if (commit && waiting.length > 0) {
    const { many, names, one } = some(waiting);
    warnings.push(`${many} you staged ${one ? "is" : "are"} not in this commit, which holds Sergio's own files alone: ${names}. ${one ? "It stays" : "They stay"} staged`);
  }
  const lock = git.ask(["hash-object", "--no-filters", "--stdin"], { input: ownText(channelDir, MEDIA_LOCK) ?? "" }).trim();
  warnings.push(...ofLocal(git, channelDir));
  const uncommitted = [...OWN.map(([path]) => path).filter((path) => !isCommitted(git, committed, path)), ...(committed.get(MEDIA_LOCK) === lock ? [] : [MEDIA_LOCK])];
  return { created, kept, added, media, notIgnored, warnings, uncommitted, commit };
}

/** Give the .gitignore that is there the rules it lacks for what stays on this machine; answers the places they are of. */
function addRules(channelDir: string, there: Buffer): string[] {
  const missing = missingRules(there);
  if (missing.length > 0) putOwn(channelDir, GITIGNORE_AT, withRules(there));
  return missing.map(({ place }) => place);
}

/** The same text whatever its line ends are: git keeps them in one way, and may write them in another (core.autocrlf). */
const isSameText = (a: Buffer, b: Buffer) => a.toString("latin1").replaceAll("\r\n", "\n") === b.toString("latin1").replaceAll("\r\n", "\n");

/**
 * What the engine commits of one of its own files; null when that is a person's
 * to do. It commits one that git has not, as the engine writes it, and a
 * .gitignore as git has it with the rules added: not when a person changed
 * something besides, on the disk or in what they staged.
 */
function ofOurs(git: LibraryGit, channelDir: string, path: string, content: Buffer): Buffer | null {
  const idIn = (of: "commit" | "index") => git.entries(of).find((entry) => entry.path.toString("utf-8") === path)?.what.split(" ")[1];
  const [now, last, staged] = [ownBytes(channelDir, path), idIn("commit"), idIn("index")];
  if (!now) return null;
  const isFirst = git.isFirst();
  const id = isFirst ? staged : last;
  const before = id === undefined ? null : git.content(id);
  const wanted = before === null ? content : path === GITIGNORE_AT ? withRules(before) : before;
  if (!isSameText(now, wanted) || before?.equals(wanted)) return null;
  // what a run that was stopped staged is the engine's too
  return isFirst || staged === last || (staged !== undefined && git.content(staged).equals(wanted)) ? wanted : null;
}

/** Whether the last commit has a file of the engine's, a .gitignore with the rules for what stays. */
const isCommitted = (git: LibraryGit, committed: ReadonlyMap<string, string>, path: string) => {
  const id = committed.get(path);
  return id !== undefined && (path !== GITIGNORE_AT || missingRules(git.content(id)).length === 0);
};

/** The files git has of the places that stay on a machine, in the last commit or staged: how many of each. And their paths in the commit, and those staged otherwise than it has them. */
function localInGit(git: LibraryGit): { places: Map<string, number>; committed: Buffer[]; staged: Buffer[] } {
  const last = new Map(git.entries("commit").map(({ path, what }) => [path.toString("latin1"), { path, what }]));
  const local = (path: Buffer) => localPlaceOf(path.toString("utf-8"));
  const index = git.entries("index").filter(({ path }) => local(path));
  const committed = [...last.values()].filter(({ path }) => local(path)).map(({ path }) => path);
  const places = new Map<string, number>();
  for (const at of new Set([...committed, ...index.map(({ path }) => path)].map((path) => path.toString("latin1")))) {
    const place = local(Buffer.from(at, "latin1"));
    if (place) places.set(place, (places.get(place) ?? 0) + 1);
  }
  // one that did not merge is in the index more than once
  const staged = [...new Set(index.filter(({ path, what }) => last.get(path.toString("latin1"))?.what !== what).map(({ path }) => path.toString("latin1")))].map((path) => Buffer.from(path, "latin1"));
  return { places, committed, staged };
}

/** A few of many names, as they are said. */
const few = (names: readonly (string | Buffer)[]) => `${names.slice(0, 5).map(shown).join(", ")}${names.length > 5 ? ` and ${names.length - 5} more` : ""}`;
const counted = (places: ReadonlyMap<string, number>) => {
  const files = [...places.values()].reduce((sum, n) => sum + n, 0);
  return `${files} file${files === 1 ? "" : "s"} (${[...places].map(([place, n]) => `${place} ${n}`).join(", ")})`;
};
/** With no name in it, as in no command the engine says: the folder can be named otherwise in another copy, and a name can be more than a name to a shell. */
const UNTRACK = "vpr channel init <channel> --untrack-local";
/** What whoever takes these files out of git has to know: git takes them from the disk of a colleague who pulls it. */
const BEFORE_PULLING = `Everyone who has this channel must run ${UNTRACK} --everyone-told in their own copy BEFORE they pull that. ` +
  "Whoever pulls first loses those files from their disk, for git takes them away: what undoes a change of a file, and of the cut, is among them. " +
  "ON YOUR OWN DISK TOO: git deletes and overwrites these files without asking when you check out a commit or a branch from before this and come back, when you revert that commit, and when you merge or pull a branch that changed one of them, for it does not look after what it ignores. What changed in them since is in no commit then: copy them out of the channel first";

/** How to say of some files that the engine lets git have them, or not: one, or many. */
const them = (files: readonly (string | Buffer)[]) => (files.length === 1 ? "it" : "them");

/**
 * What was done of the staged files a first commit does not have, all of them
 * off the index. Of each whose staged version the disk does not have, or that
 * could not be told, its name and its id, a line each. No command has a name in it.
 */
function offIndex(off: readonly OffIndex[]): string[] {
  const here = off.filter(({ disk }) => disk === "same" || disk === "other").map(({ path }) => path);
  const line = ({ path, disk, id, what }: OffIndex) => {
    if (id === null) return `\n  ${shown(path)}: a submodule's entry, of which git has nothing to bring back`;
    const more = [what === "a file" ? "" : what === "a link" ? "a link: where it led" : what, typeof disk === "object" ? disk.inTheWay : ""].filter(Boolean).join("; ");
    return `\n  ${shown(path)}: ${id}${more ? ` (${more})` : ""}`;
  };
  const lines = (is: (one: OffIndex) => boolean) => off.filter(is).map(line).join("");
  const others = lines(({ disk }) => disk === "other");
  const only = lines(({ disk }) => disk === "none");
  const unknown = lines(({ disk }) => typeof disk === "object");
  const one = here.length === 1;
  return [
    ...(here.length > 0 ? [`taken off the index, as ${one ? "it stays" : "they stay"} on this machine: ${few(here)}. ${one ? "It is" : "They are"} on the disk as ${one ? "it was" : "they were"}`] : []),
    ...(others ? [`something else than the disk has was staged of these, and is off the index:${others}`] : []),
    ...(only ? [`taken off the index, which had the only copy, as the disk has none:${only}`] : []),
    ...(unknown ? [`taken off the index, and not compared with the disk:${unknown}`] : []),
    ...(off.some(({ disk, id }) => disk !== "same" && id !== null) ? ["to see or bring back what was staged: git cat-file blob <id> > <a file you choose>, in the channel's folder, and soon: git has it only until it clears what nothing names. Choose a file that is not there: one that is loses what it has"] : []),
  ];
}

/** What to say of each .gitignore that lets back in what stays on this machine, the channel's and those of its folders; and of files that one does by their own path. */
function letBackIn(git: LibraryGit, channelDir: string): string[] {
  const folders = filesOf(channelDir, (path) => basename(path) === GITIGNORE_AT && !localPlaceOf(path)).map((path) => path.slice(0, -GITIGNORE_AT.length));
  // in a folder that is not there, so that no link is on the way
  const at = (folder: string, example: string) => `${folder}.none/${example}`;
  const ignored = git.ignored(folders.flatMap((folder) => LOCAL_PLACES.map(({ example }) => at(folder, example))));
  const back = new Map(folders.map((folder) => [folder, LOCAL_PLACES.filter(({ example }) => !ignored.has(at(folder, example).normalize("NFC"))).map(({ place }) => place)]));
  const isSaid = (path: string) => folders.some((folder) => path.startsWith(folder) && back.get(folder)?.includes(localPlaceOf(path) ?? ""));
  const files = filesOf(channelDir, (path) => localPlaceOf(path) !== null);
  const kept = git.ignored(files);
  const inGit = git.staged();
  const one = files.filter((path) => !kept.has(path.normalize("NFC")) && !inGit.has(path.normalize("NFC")) && !isSaid(path));
  const then = (what: string) => `A git add takes ${what}, and whoever shares the channel gets ${what}`;
  return [
    ...[...back].filter(([, places]) => places.length > 0).map(([folder, places]) => `a rule of yours in ${shown(folder)}${GITIGNORE_AT} lets back in what stays on this machine: ${places.join(", ")}. ${then("it")}`),
    ...(one.length > 0 ? [`a rule of yours lets back in files that stay on this machine: ${few(one)}. ${then(them(one))}`] : []),
  ];
}

/** What to say of what stays on this machine and of what travels: what git has all the same, and what a rule of the person's lets back in or leaves out. */
function ofLocal(git: LibraryGit, channelDir: string): string[] {
  const { places, committed, staged } = localInGit(git);
  const none = ".none/"; // a folder that is not there, so that no link is on the way
  const ignored = git.ignored([none + TRAVELLING_EXAMPLE, ...WORK_EXAMPLES.map((path) => none + path)]);
  const work = filesOf(channelDir, isWork);
  const has = new Set([...git.committed().keys(), ...git.staged()]);
  const left = git.ignored(work);
  const hidden = work.filter((path) => left.has(path.normalize("NFC")) && !has.has(path.normalize("NFC")));
  const hides = hidden.length > 0 ? hidden : WORK_EXAMPLES.filter((path) => ignored.has(none + path));
  return [
    ...(committed.length > 0 ? [`git has ${counted(places)} of what stays on one machine. ${UNTRACK} says what to do before anyone takes them out`] : []),
    ...(staged.length > 0 ? [`staged, and of what stays on one machine: ${few(staged)}. The next commit you make has ${them(staged)}, for good and for whoever shares the channel: take ${them(staged)} off the index with git reset -- <file>, which leaves the disk as it is`] : []),
    ...letBackIn(git, channelDir),
    ...(ignored.has(none + TRAVELLING_EXAMPLE) ? [`a rule of yours in .gitignore leaves out ${dirname(TRAVELLING_EXAMPLE).replace("/a.", "/*.")}/, which is to travel: by it a picture kept as a reference only is known as one`] : []),
    ...(hides.length > 0 ? [`a rule of yours leaves out of git what the channel is shared for: ${few(hides)}. Whoever pulls it does not get it`] : []),
  ];
}

/** What git has of the places that stay on a machine, for whoever only asks: null where the channel is no repository, `notLooked` where git is not run. */
export function localTracked(channelDir: string): { places: Record<string, number>; said: string | null } | { notLooked: string } | null {
  if (!lstatSync(join(channelDir, ".git"), { throwIfNoEntry: false })) return null;
  try {
    const { places } = localInGit(libraryGit(channelDir));
    return { places: Object.fromEntries(places), said: places.size === 0 ? null : `git has ${counted(places)} of what stays on one machine: run ${UNTRACK} before your next pull, which may take them from your disk` };
  } catch (error) {
    return { notLooked: error instanceof Error ? error.message : String(error) };
  }
}

export interface Untracked {
  /** The files taken out of git, or that would be: how many of each place, and their paths. */
  places: Record<string, number>;
  files: string[];
  /** What a person has to know and do. */
  said: string;
  warnings: string[];
  commit: string | null;
}

/**
 * Take out of git what stays on this machine, in one commit of that alone, with
 * the rules that keep it out: nothing of it is touched on the disk. Only with
 * `everyoneTold`; else nothing is written, and what would be done is said.
 * Refuses where something of it is staged.
 */
export function untrackLocal(
  channelDir: string,
  options: { everyoneTold?: boolean; author?: { name: string; email: string }; telling?: (message: string) => void } = {},
): Untracked {
  return sayingWritten((written) => untrackNow(channelDir, options, written));
}

function untrackNow(channelDir: string, options: NonNullable<Parameters<typeof untrackLocal>[1]>, written: string[]): Untracked {
  if (!existsSync(channelDir) || !statSync(channelDir).isDirectory()) throw new Error(`${shown(channelDir)} is not a channel folder`);
  if (!lstatSync(join(channelDir, ".git"), { throwIfNoEntry: false })) throw new Error(`${shown(channelDir)} is no git repository: nothing of it is in git. Make it one with vpr channel init`);
  const git = libraryGit(channelDir);
  placesOf(channelDir, [GITIGNORE_AT]);
  const { places, committed, staged } = localInGit(git);
  // before the answer that there is nothing to do: a run that was stopped as it ended may have left its lock
  const held = git.clear(!options.everyoneTold);
  const underWay = places.size > 0 ? git.underWay() : null;
  if (underWay) throw new Unwritten(`${underWay} puts what git had of these files over those on the disk. Nothing was written. Copy these files out of the channel, end that or switch to a branch, and run this again`);
  if (staged.length > 0) {
    throw new Unwritten(`staged, and of what stays on one machine: ${few(staged)}. Nothing was written. Take them off the index with git reset -- <file>, which leaves the disk as it is, and run this again`);
  }
  const files = committed.map(shown);
  const found = { places: Object.fromEntries(places), files };
  if (committed.length === 0) return { ...found, said: "git has nothing of what stays on this machine", warnings: held ? [held] : [], commit: null };
  const told = BEFORE_PULLING;
  if (!options.everyoneTold) {
    return { ...found, said: `${counted(places)} would leave git, and stay on this disk. Nothing was written. ${told}. Once everyone is told: ${UNTRACK} --everyone-told`, warnings: held ? [held] : [], commit: null };
  }
  git.requireIdentity(options.author);
  requireWritable(channelDir);
  options.telling?.(told);
  const there = ownBytes(channelDir, GITIGNORE_AT);
  if (there ? addRules(channelDir, there).length > 0 : (putOwn(channelDir, GITIGNORE_AT, GITIGNORE), true)) written.push(GITIGNORE_AT);
  const rules = ofOurs(git, channelDir, GITIGNORE_AT, GITIGNORE);
  const commit = git.commit(`What stays on one machine leaves git: run \`${UNTRACK} --everyone-told\` before pulling this`, rules ? [GITIGNORE_AT] : [], { author: options.author, gone: committed, contents: new Map(rules ? [[GITIGNORE_AT, rules]] : []) }).id;
  const warnings = [
    ...(isCommitted(git, git.committed(), GITIGNORE_AT) ? [] : [".gitignore has changes of yours, on the disk or staged, and is not in this commit: commit it, so that these files are not added again"]),
    ...ofLocal(git, channelDir),
  ];
  return { ...found, said: `${counted(places)} left git, and stay on this disk. ${told}`, warnings, commit };
}
