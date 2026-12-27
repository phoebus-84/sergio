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
import { closeSync, existsSync, lstatSync, readdirSync, readSync, statSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";
import { openIn, ownText, placesOf, putOwn } from "./channel-files.js";
import { libraryGit, LOCAL_FOLDERS } from "./library-git.js";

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

const GITIGNORE = `# A channel's repository (vpr channel init): its text is versioned here; its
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

const GITATTRIBUTES = `# Stage journals are append-only: two people adding events merge by union.
**/journal/*.jsonl merge=union
# One line a media file: two people naming new media merge by union too.
${MEDIA_LOCK} merge=union
# Sealed bundles are built, never edited by hand.
*.cjs -diff linguist-generated
`;

/** What the engine writes in a channel for git, where there is none. */
const OWN = [[GITIGNORE_AT, GITIGNORE], [GITATTRIBUTES_AT, GITATTRIBUTES]] as const;

/** A file by its bytes, or a symlink by where it points (never followed). */
export type MediaEntry = { hash: string; size: number } | { link: string };

const HEADER = { apiVersion: "studio.video/v1alpha1", kind: "MediaLock" } as const;

const isMedia = (file: string) => MEDIA_EXTENSIONS.includes(extname(file).toLowerCase());
/** Relative, `/`-separated and NFC: macOS and Linux spell é the same way in the lock. */
const keyOf = (channelDir: string, file: string) => relative(channelDir, file).split(sep).join("/").normalize("NFC");
const sameEntry = (a: MediaEntry, b: MediaEntry) =>
  "link" in a ? "link" in b && a.link === b.link : "hash" in b && a.hash === b.hash && a.size === b.size;

/** Every heavy media file of the channel, by its key, outside the local folders. Symlinks are not followed. Throws, as nothing is written yet, where a name is no text: the lock could not name it. */
function mediaFiles(channelDir: string): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name);
      if (entry.name.includes("\uFFFD") && (entry.isDirectory() || isMedia(entry.name)) && !readdirSync(dir, { encoding: "buffer" }).some((name) => name.equals(Buffer.from(entry.name)))) {
        throw new Error(`${relative(channelDir, dir).split(sep).join("/") || "The channel's folder"} holds ${entry.isDirectory() ? "a folder" : "a file"} whose name is no text (UTF-8), which reads as ${JSON.stringify(entry.name)}. Nothing was written. Give it another name, and run this again`);
      }
      if (entry.isDirectory()) {
        if (!LOCAL_DIRS.has(entry.name)) walk(file);
      } else if ((entry.isFile() || entry.isSymbolicLink()) && isMedia(entry.name)) {
        out.set(keyOf(channelDir, file), file);
      }
    }
  };
  walk(channelDir);
  return new Map([...out].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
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
  if (!existsSync(channelDir) || !statSync(channelDir).isDirectory()) throw new Error(`${channelDir} is not a channel folder`);
  const git = libraryGit(channelDir);
  placesOf(channelDir, [GITIGNORE_AT, GITATTRIBUTES_AT, HASHES, MEDIA_LOCK]);
  mediaFiles(channelDir);
  const created: string[] = [];
  const kept: string[] = [];
  if (existsSync(join(channelDir, ".git"))) kept.push(".git");
  else git.init();
  for (const [name, content] of OWN) {
    if (existsSync(join(channelDir, name))) kept.push(name);
    else {
      putOwn(channelDir, name, content);
      created.push(name);
    }
  }
  const media = writeMediaLock(channelDir);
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
    const name = channelDir.split(sep).filter(Boolean).pop();
    // one that was kept, but that no commit has and that is word for word the engine's, is of a run that did not end
    const before = git.committed();
    const mine = OWN.filter(([path, content]) => created.includes(path) || (!before.has(path) && ownText(channelDir, path) === content)).map(([path]) => path);
    commit = git.commit(`The ${name} channel as a repository: its media named in ${MEDIA_LOCK}`, [...mine, MEDIA_LOCK], { author: options.author, telling: options.telling, leaving: notIgnored, own: [...OWN.map(([path]) => path), MEDIA_LOCK] });
  }
  const committed = git.committed();
  const staged = git.staged();
  const some = (paths: readonly string[]) => ({
    many: `${paths.length} media file${paths.length > 1 ? "s" : ""}`,
    names: `${paths.slice(0, 5).join(", ")}${paths.length > 5 ? ` and ${paths.length - 5} more` : ""}`,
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
  const uncommitted = [...OWN.map(([path]) => path).filter((path) => !committed.has(path)), ...(committed.get(MEDIA_LOCK) === lock ? [] : [MEDIA_LOCK])];
  return { created, kept, media, notIgnored, warnings, uncommitted, commit };
}
