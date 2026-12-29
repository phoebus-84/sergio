// ---------------------------------------------------------------------------
// git, run by the engine in a repository of the library
// ---------------------------------------------------------------------------
// A repository's own settings may name programs for git to run: a monitor of
// its files, a filter of what is added, hooks, a signer. A channel's are the
// library's, where the agent works, and what is in the library names no program
// the engine runs (ADR-0114). So every git call of the engine's in a library is
// made here, and none is of a kind that filters: a commit is built of the files'
// own bytes, of an index of its own, and never by `git add` nor `git commit`.
// The monitor and the hooks are turned off for each call, whatever the
// repository says, and the environment names no other repository. The person's
// own settings (their name, their global configuration) stand, but their filters
// and their signing do not run in what the engine commits.
//
// tools/test/library-git.test.mjs fails when another source runs git there.
// ---------------------------------------------------------------------------

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, copyFileSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { entriesIn, noText, openIn, shown, textOf, unseenAway, Unwritten } from "./channel-files.js";

/** Settings are given to git by the environment from this version on. */
const LEAST_GIT = [2, 31] as const;

/** What of git's own variables is kept: whose the commit is, and where the person's settings are. */
const PERSONS = /^GIT_(CONFIG_GLOBAL|CONFIG_SYSTEM|CONFIG_NOSYSTEM|AUTHOR_\w+|COMMITTER_\w+)$/i;

/** What git may start a hook at, of what is asked here. */
const EVENTS = ["post-index-change", "reference-transaction"];

/** Off for every call: what git would start by itself. A newer git has hooks in the settings too, each with a name, and a switch for an event. */
const OFF: readonly (readonly [string, string])[] = [
  ["core.fsmonitor", "false"],
  ["core.hooksPath", "/dev/null"],
  ...EVENTS.map((event) => [`hook.${event}.enabled`, "false"] as const),
];

/** What a link leads to, in words. */
function leadsTo(link: Buffer): string {
  try {
    return statSync(link).isDirectory() ? "a link to a folder" : "a link to what is no folder";
  } catch {
    return "a link to nothing";
  }
}

/** The id git gives a file's bytes, as long as another of the repository's. */
const blobId = (content: Buffer, length: number) => createHash(length === 64 ? "sha256" : "sha1").update(`blob ${content.length}\0`).update(content).digest("hex");

const heldBy = (lock: string) => `${shown(lock)} is there: another git is at work in this channel, or one ended before it took its lock away. When no git is at work there, take that file away, and run this again`;
const identityOf = (author?: { name: string; email: string }): Settings => (author ? [["user.name", author.name], ["user.email", author.email]] : []);

/** How long one git is waited for: far more than any takes, so that it is said, and not for ever, when what git reads never answers. */
const WAIT_MS = 10 * 60_000;

type Settings = readonly (readonly [string, string])[];

function environment(dir: string, settings: Settings, more: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^GIT_/i.test(name) || PERSONS.test(name)));
  return {
    ...env,
    // Never the repository of a folder above.
    GIT_CEILING_DIRECTORIES: dirname(dir),
    // Nothing is fetched: no protocol has this name.
    GIT_ALLOW_PROTOCOL: "none",
    GIT_NO_LAZY_FETCH: "1",
    GIT_TERMINAL_PROMPT: "0",
    GIT_CONFIG_COUNT: String(settings.length),
    ...Object.fromEntries(settings.flatMap(([name, value], i) => [[`GIT_CONFIG_KEY_${i}`, name], [`GIT_CONFIG_VALUE_${i}`, value]])),
    ...more,
  };
}

interface Asked { input?: string | Buffer; /** An open file it reads, in place of `input`. */ from?: number; well?: readonly number[]; more?: Record<string, string>; /** The folder its files are said to be in, when not the channel: asked after another call has found the repository the person's own. */ over?: string; waitMs?: number }

/** What git says of itself: every line after the first is said to be git's, so that none passes for the engine's, whatever name it has. */
const gitsWords = (said: Buffer) => unseenAway(said.toString("utf-8").trim()).split(/\n+/).join("\n  git: ");

/** git's answer, as bytes; it throws git's own words for a status not in `well`. */
function ask(dir: string, settings: Settings, args: readonly string[], { input, from, well = [0], more, waitMs = WAIT_MS }: Asked = {}): { status: number; stdout: Buffer } {
  const run = spawnSync("git", ["-C", dir, ...args], {
    env: environment(dir, settings, more), windowsHide: true, timeout: waitMs, maxBuffer: 256 * 1024 * 1024,
    stdio: [from ?? (input === undefined ? "ignore" : "pipe"), "pipe", "pipe"], ...(input === undefined ? {} : { input }),
  });
  const command = args.find((arg) => /^[a-z]/.test(arg));
  if ((run.error as NodeJS.ErrnoException | undefined)?.code === "ETIMEDOUT") {
    throw new Error(`git ${command} did not answer in ${waitMs / 1000} seconds in ${shown(dir)}, and was stopped. Something it reads gives no answer: a pipe where a file should be (a file its settings include, or core.excludesFile), or the disk`);
  }
  // one that ended before it read what it is asked (EPIPE) says why itself
  if (run.error && run.status === null) throw new Error((run.error as NodeJS.ErrnoException).code === "ENOENT" ? "git is not on PATH: install it to make a channel a repository" : `git did not run: ${run.error.message}`);
  if (run.status === null || !well.includes(run.status)) throw new Error(`git ${command} did not do it in ${shown(dir)}: ${gitsWords(run.stderr) || `status ${run.status ?? run.signal}`}`);
  return { status: run.status, stdout: run.stdout };
}

/** Each hook the settings name (a newer git's), off by its name too. */
function hooks(dir: string, waitMs?: number): [string, string][] {
  const { stdout } = ask(dir, OFF, ["config", "--includes", "--null", "--name-only", "--get-regexp", "^hook\\."], { well: [0, 1], waitMs });
  // hook.<name>.<key>: the name may hold dots, the key does not
  const keys = textOf(stdout);
  if (keys === null) throw new Unwritten(`git's settings for ${shown(dir)} name a hook whose name is no text (UTF-8), and the engine cannot turn it off by that name. Nothing was written. Give it another name, and run this again`);
  const names = new Set(keys.split("\0").filter(Boolean).map((key) => key.slice(0, key.lastIndexOf("."))).filter((name) => name.includes(".")));
  return [...names].map((name) => [`${name}.enabled`, "false"]);
}

/** Folders of a repository no command asked here opens: hooks are off, and the others are of other tools, or other repositories. */
const NOT_OPENED = new Set(["hooks", "lfs", "annex", "modules"]);

/**
 * Refuses a repository the engine does not run git in, before anything is
 * written: `dir` is the channel's folder. What git reads and writes must be in
 * the channel, in a `.git` that holds all of it.
 */
function requireOwn(dir: string): void {
  const own = join(dir, ".git");
  const there = lstatSync(own, { throwIfNoEntry: false });
  if (there && !there.isDirectory()) {
    throw new Unwritten(`${shown(own)} is ${there.isSymbolicLink() ? "a link" : "a file"} that leads to a repository kept elsewhere, and the engine runs git only in a channel that holds its own. Nothing was written. ` +
      `Move the repository's folder there as .git, or make the commits yourself, with git`);
  }
  if (there) {
    requirePlain(dir, own, true);
    if (lstatSync(join(own, "commondir"), { throwIfNoEntry: false })) {
      throw new Unwritten(`${shown(join(own, "commondir"))} says that this repository's commits are kept in another, and the engine runs git only in a channel that holds its own. Nothing was written. ` +
        `Make the commits yourself, with git, or make the channel a repository of its own`);
    }
    const format = requireHere(dir, own);
    const id = requireBranch(own);
    if (id && id.length !== (format === "sha256" ? 64 : 40)) {
      throw new Unwritten(`${shown(join(own, "config"))} says that this repository's ids are ${format} (objectFormat), and they are not: git could read none of its commits. Nothing was written. Set it as it was when the repository was made, and run this again`);
    }
  }
  const inside = nested(dir, dir);
  if (inside) {
    throw new Unwritten(`${shown(inside)} is a repository of its own inside this channel, and git would follow that one's settings too. Nothing was written. ` +
      `Move it out of the channel, or take its .git away if its files are the channel's, and run this again`);
  }
}

/** Refuses a repository whose settings, or whose objects' own list, keep a part of it elsewhere. Answers the kind of ids they say it has. */
function requireHere(dir: string, own: string): string {
  const config = join(own, "config");
  let format = "sha1";
  if (existsSync(config)) {
    // That file alone, read by git with no repository: what it says is not followed. A later value does not take an earlier one back here.
    const { stdout } = ask(dir, OFF, ["config", "--file", config, "--null", "--get-regexp", "^extensions\\."], { well: [0, 1], more: { GIT_DIR: join(own, "none") } });
    const rows = stdout.toString("utf-8").split("\0");
    format = rows.filter((row) => row.startsWith("extensions.objectformat\n")).at(-1)?.split("\n")[1]?.toLowerCase() ?? format;
    if (rows.some((row) => row.slice(row.indexOf("\n") + 1).includes("://"))) {
      throw new Unwritten(`${shown(config)} says that this repository's branches or objects are kept elsewhere (an address in [extensions]), and the engine runs git only in a channel that holds its own. Nothing was written. ` +
        `Make the commits yourself, with git, or make the channel a repository of its own`);
    }
  }
  const objects = join(own, "objects");
  const list = join(objects, "info", "alternates");
  // As git reads it: a line of white space names a folder too, one in objects, which may have such a list of its own.
  const elsewhere = existsSync(list) && readFileSync(list, "utf-8").split("\n").some((row) => row !== "" && !row.startsWith("#")) ? list
    : listing(objects).filter(({ entry }) => entry.isDirectory()).map(({ name }) => join(objects, name, "info", "alternates")).find((path) => existsSync(path));
  if (elsewhere) {
    throw new Unwritten(`${shown(elsewhere)} says that some of this repository's objects are kept in another (it was cloned with --shared or --reference), and the engine runs git only in a channel that holds its own. Nothing was written. ` +
      `Run git repack -a -d in the channel, which brings them in, take that file away, and run this again`);
  }
  return format;
}

/** What a folder of the channel holds; nothing when it is gone, as git's own upkeep takes away folders and files of .git at any time. */
function listing(folder: string): ReturnType<typeof entriesIn> {
  try {
    return entriesIn(folder);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/**
 * Refuses a link, a pipe or a device anywhere in a repository's folder but what
 * is not opened. All of it is walked, objects too, by the names and kinds its
 * folders list: no file of it is opened nor asked about, so that a large one
 * costs a listing. A socket is let be: git's own monitor has one there.
 */
function requirePlain(dir: string, folder: string, top = false): void {
  for (const { name, isText, entry } of listing(folder)) {
    const path = join(folder, name);
    if (top && NOT_OPENED.has(name)) continue;
    if (!isText) throw noText(relative(dir, folder), entry, "Give it another name (a branch, with git branch -m) or take it away");
    if (entry.isDirectory()) requirePlain(dir, path);
    else if (!entry.isFile() && !entry.isSocket()) {
      throw new Unwritten(`${shown(relative(dir, path).split(sep).join("/"))} is ${entry.isSymbolicLink() ? "a link" : "no file (a pipe or a device)"}, and the engine runs git only in a channel whose repository is all in its own .git. Nothing was written. ` +
        `Put what it leads to in its place, or take it away, and run this again`);
    }
  }
}

/** Whether `ref` is a branch, by git's own rules for its name. */
const isBranch = (ref: string) => /^refs\/heads\/./.test(ref) && !/[\0-\x20\x7f~^:?*[\\]|\.\.|@\{|\.$/.test(ref) && ref.split("/").every((part) => part !== "" && !part.startsWith(".") && !part.endsWith(".lock"));

/** Refuses a repository whose HEAD is neither a commit nor a branch, nor one that stands for another branch. */
function requireBranch(own: string): string | null {
  const head = join(own, "HEAD");
  if (!existsSync(head)) return null; // git says what it is not
  let at = "HEAD";
  for (let follow = 0; follow < 5; follow++) {
    const file = join(own, ...at.split("/"));
    if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) {
      // a branch with no commit, or one of the file of many, whose ids are all of one kind
      const packed = join(own, "packed-refs");
      return existsSync(packed) ? /^([0-9a-f]{40,64}) /m.exec(readFileSync(packed, "utf-8"))?.[1] ?? null : null;
    }
    const says = textOf(readFileSync(file))?.trim() ?? "";
    if (/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(says)) return says;
    const to = /^ref:\s*(.*)$/s.exec(says)?.[1] ?? "";
    // what stands in for HEAD where the branches are kept in tables
    if (at === "HEAD" && to === "refs/heads/.invalid" && existsSync(join(own, "reftable"))) return null;
    if (!isBranch(to)) break;
    at = to;
  }
  throw new Unwritten(`${shown(join(own, ...at.split("/")))} names no branch and no commit, and the engine commits to nothing else. Nothing was written. Set it with git switch <branch>, and run this again`);
}

/** Folders a machine makes for itself: never versioned, nor looked in. */
export const LOCAL_FOLDERS = [".cache", "node_modules"] as const;
/** What git reads in any folder it lists. */
const READ_ANYWHERE = new Set([".gitignore", ".gitattributes"]);

/** The first folder below `dir` that holds a `.git`, whatever it is, by its path in the channel. */
function nested(channel: string, dir: string): string | null {
  const said = (path: string) => relative(channel, path).split(sep).join("/");
  for (const { name, isText, entry } of listing(dir)) {
    if (name.toLowerCase() === ".git") {
      if (dir !== channel) return said(dir);
    } else if (entry.isDirectory()) {
      if (!isText) throw noText(relative(channel, dir), entry);
      const found = (LOCAL_FOLDERS as readonly string[]).includes(name) ? null : nested(channel, join(dir, name));
      if (found) return found;
    } else if (READ_ANYWHERE.has(name) && !entry.isFile() && !entry.isSymbolicLink()) {
      throw new Unwritten(`${shown(said(join(dir, name)))} is no file (a pipe or a device), and git would read it. Nothing was written. Move it away, and run this again`);
    }
  }
  return null;
}

/** Bytes: a file over the first is given to a git of its own, as it is open; the others are read, so many bytes at once. Over the last, it is said. */
const [LARGE, AT_ONCE, HUGE] = [1n << 20n, 32 << 20, 100_000_000n];
/** As many files are said to be on their way. */
const MANY = 1000;

/** The folder a run works in, inside .git, by the process it is of. */
const WORK = /^sergio-(\d+)-\w+$/;
/** What a disk with no hard links says. */
const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EXDEV"]);

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

/**
 * A path that was staged and is not for a first commit: it is off the index.
 * `disk`: "same", what was staged is there; "other", something else is, in a
 * file; "none", there is no file, and no link on its way; or in words, what is
 * in the way of knowing. `id`: by which git has what was staged, until it clears
 * what nothing names; null for a submodule's entry, which is none of git's here.
 */
export interface OffIndex { path: Buffer; disk: "same" | "other" | "none" | { inTheWay: string }; id: string | null; what: "a file" | "an empty file" | "a program" | "a link" | "a submodule" }
/** A commit made, by its short id, or null when all was committed already; and what was staged that it could not have. */
export interface Committed { id: string | null; off: OffIndex[] }

export interface LibraryGit {
  /** Make the repository, from no template. */
  init(): void;
  /** Ask git what it says of paths there; it throws, in git's words, for a status not in `well` (0 when not said). */
  ask(args: readonly string[], options?: { input?: string; well?: readonly number[] }): string;
  /** Every path the last commit has, in NFC, each with its id: nothing before there is one. */
  committed(): Map<string, string>;
  /** Whether the next commit is as a first one: there is none, or the last has no file. The one place that says so. */
  isFirst(): boolean;
  /** Refuses, in git's words, a commit nobody could be said to have made: git knows no name and address. Asked before a word is written. */
  requireIdentity(author?: { name: string; email: string }): void;
  /** Take away what a run of the engine's own left that ended; answers what to say of a lock that is there all the same, or null. With `look`, nothing is taken away. */
  clear(look?: boolean): string | null;
  /** What is under way in the repository, which a commit beside it would come between, or that no branch is checked out, and what puts older files back then; null when nothing is. */
  underWay(): string | null;
  /** Every entry of the last commit, or of the person's index, by the bytes of its path; `what` is its mode and its id. */
  entries(of: "commit" | "index"): { path: Buffer; what: string }[];
  /** What a file of the repository's holds, by its id. */
  content(id: string): Buffer;
  /** Every path the person's index has, in NFC. */
  staged(): Set<string>;
  /** Of these paths of the channel, those a .gitignore leaves out, staged or not, in NFC. */
  ignored(paths: readonly string[]): Set<string>;
  /**
   * A commit on the one there is, of `files`, paths in the channel: what the
   * person has staged stays staged, and is not in it. Or the first (`isFirst`), whenever the
   * repository has none: of all the person has staged, as they staged it, and of
   * every other file it does not ignore, but those of `leaving` (their paths in
   * NFC). Each file is as it is, byte for byte: a
   * link as a link, a program as a program. Its short id, or null when all is
   * committed already: then an index with none of `own`, the engine's files that
   * the last commit has, is given them, as one left behind by it. `gone`, paths
   * of the last commit, are not in the one made, nor in the index any more:
   * nothing of them is touched on the disk. The first commit has no path that is
   * `never`, and what was staged of one is taken off the index, or the person's
   * next commit would have it. One of `files` that is in
   * `contents` is committed as that says, and not as it is on the disk.
   */
  commit(message: string, files: readonly string[], { author, leaving }?: { author?: { name: string; email: string }; leaving?: readonly string[]; own?: readonly string[]; gone?: readonly Buffer[]; never?: (path: string) => boolean; contents?: ReadonlyMap<string, Buffer>; telling?: (message: string) => void }): Committed;
}

/** git in the repository `channelDir` is, or is to be. Throws where the engine does not run it, or git does not: nothing is written yet. */
export function libraryGit(channelDir: string, { waitMs }: { waitMs?: number } = {}): LibraryGit {
  const dir = realpathSync(channelDir);
  const version = /(\d+)\.(\d+)/.exec(ask(dir, [], ["version"], { waitMs }).stdout.toString("utf-8"));
  const [major, minor] = [Number(version?.[1] ?? 0), Number(version?.[2] ?? 0)];
  if (major < LEAST_GIT[0] || (major === LEAST_GIT[0] && minor < LEAST_GIT[1])) {
    throw new Error(`git ${version?.[0] ?? "of an unknown version"} is older than ${LEAST_GIT.join(".")}, the first the engine runs in a library: install a newer one`);
  }
  requireOwn(dir);
  /** With its files the channel's, whatever folder its settings say. */
  const git = (args: readonly string[], asked: Asked = {}, settings: Settings = []) => ask(dir, [...settings, ...OFF, ...hooks(dir, waitMs)], [...(asked.over ? ["-C", asked.over, `--git-dir=${join(dir, ".git")}`, `--work-tree=${asked.over}`] : [`--work-tree=${dir}`]), ...args], { waitMs, ...asked });
  // git's own refusals (whose it is, a setting it does not know) come before a word is written
  if (existsSync(join(dir, ".git"))) {
    // a folder that holds no repository: git would say one above, whose path the ceiling does not stop when it has a colon
    const none = (more: string, cause?: unknown) => new Unwritten(`${shown(join(dir, ".git"))} is not a git repository as it is${more}. Nothing was written. It may hold a history all the same, as when only its HEAD is lost: mend it, or move it away, and run this again`, { cause });
    let found;
    try {
      found = resolve(dir, git(["rev-parse", "--git-dir"]).stdout.toString("utf-8").replace(/\n$/, ""));
    } catch (error) {
      throw /not a git repository/.test(String(error)) ? none("", error) : error;
    }
    if (found !== join(dir, ".git")) throw none(`, and the one at ${shown(found)} is not the channel's`);
  } else hooks(dir, waitMs); // what the person's own settings hold is known to be read, before a repository is made
  const line = (args: readonly string[], asked: Asked = {}, settings: Settings = []) => git(args, asked, settings).stdout.toString("utf-8").trim();
  /** The person's, of what they stage. */
  const index = join(dir, ".git", "index");

  /** The last commit's id, or null before there is one. */
  const last = () => git(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { well: [0, 1] }).stdout.toString("utf-8").trim() || null;

  /** What git lists, each ended by a zero byte. */
  function listed(stdout: Buffer): Buffer[] {
    const paths: Buffer[] = [];
    for (let from = 0, to = stdout.indexOf(0); to >= 0; from = to + 1, to = stdout.indexOf(0, from)) paths.push(stdout.subarray(from, to));
    return paths;
  }

  const isFirst = () => last() === null || git(["ls-tree", "-z", "HEAD"]).stdout.length === 0;

  /** The person's index: each path, by its bytes, its mode and its id. */
  const inIndex = () => listed(git(["ls-files", "-z", "--stage"]).stdout).map((row) => {
    const tab = row.indexOf(0x09);
    const [mode = "", id = ""] = row.subarray(0, tab).toString("utf-8").split(" ");
    return { path: row.subarray(tab + 1), mode, id };
  });

  /** What the disk has at a path of the channel: its bytes, null for nothing, or in words what is in the way of knowing. No link is followed. */
  function atPath(path: Buffer): Buffer | null | { inTheWay: string } {
    const parts = path.toString("latin1").split("/");
    for (let i = 1; i <= parts.length; i++) {
      const upTo = Buffer.from(parts.slice(0, i).join("/"), "latin1");
      const at = Buffer.concat([Buffer.from(`${dir}/`), upTo]);
      const there = lstatSync(at, { throwIfNoEntry: false });
      if (!there) return null;
      if (i < parts.length && !there.isDirectory()) return { inTheWay: `${shown(upTo)} is ${there.isSymbolicLink() ? leadsTo(at) : "no folder"}` };
      if (i === parts.length && there.isDirectory()) return { inTheWay: "a folder is there now" };
      if (i === parts.length && !there.isFile() && !there.isSymbolicLink()) return { inTheWay: "what is there now is no file" };
    }
    try {
      const opened = openIn(dir, path);
      if ("link" in opened) return opened.link;
      try {
        return readFileSync(opened.fd);
      } finally {
        closeSync(opened.fd);
      }
    } catch {
      return { inTheWay: "the file there now cannot be read" };
    }
  }

  /** What is to be said of a staged file that is to leave the index, beside what the disk has. */
  function offIndex({ path, mode, id }: ReturnType<typeof inIndex>[number]): OffIndex {
    if (mode === "160000") return { path, disk: { inTheWay: "" }, id: null, what: "a submodule" };
    const isEmpty = id === blobId(Buffer.alloc(0), id.length);
    const what = mode === "120000" ? "a link" : isEmpty ? "an empty file" : mode === "100755" ? "a program" : "a file";
    const now = atPath(path);
    if (now === null) return { path, disk: "none", id, what };
    if (!Buffer.isBuffer(now)) return { path, disk: now, id, what };
    // an empty one that was staged is nothing the disk lacks; line ends are git's to write
    const isSame = blobId(now, id.length) === id || isEmpty || isTextOf(now, id);
    return { path, disk: isSame ? "same" : "other", id, what };
  }

  /** Whether these bytes are those git has by an id, but for line ends. */
  function isTextOf(now: Buffer, id: string): boolean {
    const text = (content: Buffer) => content.toString("latin1").replaceAll("\r\n", "\n");
    try {
      return text(now) === text(git(["cat-file", "blob", id]).stdout);
    } catch {
      return false; // too large to be compared: it is said to be another
    }
  }

  /** Every file git does not know and does not ignore, by its path; none of a machine's own folders, nor one half written. */
  function others(): Buffer[] {
    const paths = listed(git(["ls-files", "-z", "--others", "--exclude-standard", ...LOCAL_FOLDERS.map((name) => `--exclude=${name}/`), "--exclude=.*.sergio-write"]).stdout);
    const repository = paths.find((path) => path.at(-1) === 0x2f);
    if (repository) throw new Error(`${shown(repository)} is a repository of its own inside this channel: nothing was committed`);
    return paths;
  }

  /**
   * The files kept as git's objects, as they are, and the lines of an index
   * that name them. The engine opens each, as the file it looked at, and git is
   * handed bytes and no name: it runs no filter then, nor follows a link. A
   * large file is given it open; the others together, many to one git.
   */
  function kept(paths: readonly Buffer[], telling: (message: string) => void): Buffer {
    const rows: { mode: string; object: string; path: Buffer }[] = [];
    let waiting: { row: (typeof rows)[number]; content: Buffer }[] = [];
    let size = 0;
    const many = paths.length >= MANY;
    if (many) telling(`keeping ${paths.length} files in git`);
    const keep = () => {
      if (waiting.length === 0) return;
      const input = Buffer.concat([
        ...waiting.flatMap(({ content }, i) => [Buffer.from(`blob\nmark :${i + 1}\ndata ${content.length}\n`), content, Buffer.from("\n")]),
        Buffer.from(`${waiting.map((_, i) => `get-mark :${i + 1}\n`).join("")}`),
      ]);
      const ids = line(["fast-import", "--quiet"], { input }).split("\n");
      if (ids.length !== waiting.length || !ids.every((id) => /^[0-9a-f]{40,64}$/.test(id))) throw new Error(`git fast-import named ${ids.length} objects for ${waiting.length} files: nothing was committed`);
      waiting.forEach(({ row }, i) => { row.object = ids[i] ?? ""; });
      waiting = [];
      size = 0;
      if (many) telling(`${rows.length} of ${paths.length} files are in git`);
    };
    for (const path of paths) {
      const opened = openIn(dir, path);
      const row = { mode: "120000", object: "", path };
      rows.push(row);
      let content: Buffer;
      if ("link" in opened) content = opened.link;
      else {
        try {
          // a program, or a file
          row.mode = (opened.stat.mode & 0o100n) !== 0n ? "100755" : "100644";
          if (opened.stat.size > LARGE) {
            if (opened.stat.size > HUGE) telling(`keeping ${shown(path)} in git (${Math.round(Number(opened.stat.size) / 1e6)} MB)`);
            row.object = line(["hash-object", "-w", "--no-filters", "--stdin"], { from: opened.fd });
            continue;
          }
          content = readFileSync(opened.fd);
        } finally {
          closeSync(opened.fd);
        }
      }
      waiting.push({ row, content });
      size += content.length;
      if (size >= AT_ONCE || waiting.length >= MANY * 10) keep();
    }
    keep();
    return Buffer.concat(rows.flatMap(({ mode, object, path }) => [Buffer.from(`${mode} ${object}\t`), path, Buffer.from([0])]));
  }

  /**
   * The person's index with the files too, beside what else they staged, made
   * at `next`. git writing an index looks again at each file changed about when
   * the index was, through its filter: here it is told of a folder where there
   * are none. The index keeps its time, by which git looks at those files again
   * when the person asks it something, and sees what they changed.
   */
  function alsoStaged(next: string, lines: Buffer, over: string): void {
    copyIndex(next);
    git(["update-index", "-z", "--add", "--index-info"], { input: lines, over, more: { GIT_INDEX_FILE: next } });
    keepTime(next);
  }

  function copyIndex(to: string): void {
    if (!existsSync(index)) return;
    copyFileSync(index, to);
    keepTime(to);
  }

  function keepTime(file: string): void {
    const was = statSync(index, { throwIfNoEntry: false });
    if (was) utimesSync(file, Math.floor(was.mtimeMs / 1000), Math.floor(was.mtimeMs / 1000));
  }

  /**
   * Take git's own lock of the person's index, so that no git writes one while
   * the commit is made; `work` is the folder of this run, where the lock has a
   * second name, by which a later run knows whose it was. Answers what lets go.
   */
  function hold(work: string): () => void {
    const [lock, mine] = [`${index}.lock`, join(work, "lock")];
    writeFileSync(mine, "", { flag: "wx" });
    try {
      try {
        linkSync(mine, lock);
      } catch (error) {
        if (!NO_HARD_LINKS.has((error as NodeJS.ErrnoException).code ?? "")) throw error;
        writeFileSync(lock, "", { flag: "wx" });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      throw new Error(`${heldBy(lock)}. Nothing was committed`, { cause: error });
    }
    return () => rmSync(lock, { force: true });
  }

  /** Take away what a run that was killed left: its folder, and its lock. */
  function clearLeft(): void {
    const ended = new Set<number>();
    for (const name of readdirSync(join(dir, ".git"))) {
      const pid = Number(WORK.exec(name)?.[1] ?? 0);
      // all of a run is done at once: one of this process has ended
      if (!pid || (pid !== process.pid && isAlive(pid))) continue;
      const work = join(dir, ".git", name);
      const [mine, lock] = [join(work, "lock"), `${index}.lock`].map((file) => lstatSync(file, { bigint: true, throwIfNoEntry: false }));
      if (mine && lock && mine.dev === lock.dev && mine.ino === lock.ino) rmSync(`${index}.lock`, { force: true });
      rmSync(work, { recursive: true, force: true });
      ended.add(pid);
    }
    clearReports(ended);
  }

  /** Take away the reports git wrote of its own end when it was started by one of these processes. */
  function clearReports(by: ReadonlySet<number>): void {
    if (by.size === 0) return;
    for (const name of readdirSync(join(dir, ".git")).filter((each) => /^fast_import_crash_\d+$/.test(each))) {
      const report = join(dir, ".git", name);
      if (by.has(Number(/^\s*parent process\s*:\s*(\d+)$/m.exec(readFileSync(report, "utf-8"))?.[1]))) rmSync(report, { force: true });
    }
  }

  return {
    init: () => void ask(dir, OFF, ["init", "-q", "--template="], { waitMs }),
    ask: (args, asked) => git(args, asked).stdout.toString("utf-8"),
    committed: () => new Map(last() === null ? [] : listed(git(["ls-tree", "-r", "-z", "HEAD"]).stdout).map((row) => {
      const [what = "", ...path] = row.toString("utf-8").split("\t");
      return [path.join("\t").normalize("NFC"), what.split(" ")[2] ?? ""];
    })),
    clear(look = false) {
      if (!look) clearLeft();
      return existsSync(`${index}.lock`) ? heldBy(`${index}.lock`) : null;
    },
    isFirst,
    requireIdentity(author) {
      for (const who of ["GIT_AUTHOR_IDENT", "GIT_COMMITTER_IDENT"]) ask(dir, [...identityOf(author), ...OFF, ...hooks(dir, waitMs)], ["var", who], { waitMs });
    },
    underWay() {
      const there = (...names: string[]) => names.some((name) => existsSync(join(dir, ".git", name)));
      const what = there(join("rebase-apply", "applying")) ? "a git am" : there("rebase-merge", "rebase-apply") ? "a rebase"
        : there("MERGE_HEAD") ? "a merge" : there("REVERT_HEAD") ? "a revert" : there("CHERRY_PICK_HEAD", "sequencer") ? "a cherry-pick" : null;
      if (what) return `${what} is under way, and to abort it`;
      if (there("BISECT_LOG")) return "a bisect is under way, and each step of it";
      return git(["symbolic-ref", "-q", "HEAD"], { well: [0, 1] }).status === 0 ? null : "no branch is checked out (a detached HEAD), and to switch to one from before";
    },
    entries: (of) => (of === "commit" && last() === null ? [] : listed(git(of === "commit" ? ["ls-tree", "-r", "-z", "HEAD"] : ["ls-files", "-z", "--stage"]).stdout)).map((row) => {
      const tab = row.indexOf(0x09);
      const [mode, second, third] = row.subarray(0, tab).toString("utf-8").split(" ");
      return { path: row.subarray(tab + 1), what: `${mode} ${of === "commit" ? third : second}` }; // mode, type, id; mode, id, stage
    }),
    content: (id) => git(["cat-file", "blob", id]).stdout,
    staged: () => new Set(listed(git(["ls-files", "-z", "--cached"]).stdout).map((path) => path.toString("utf-8").normalize("NFC"))),
    // each after ./ and back without: a name of its own could be read as a rule
    ignored: (paths) => new Set(listed(git(["check-ignore", "-z", "--no-index", "--stdin"], { input: paths.map((path) => `./${path}\0`).join(""), well: [0, 1] }).stdout)
      .map((path) => path.toString("utf-8").slice(2).normalize("NFC"))),
    commit(message, files, { author, leaving = [], own: engines = [], gone = [], never = () => false, contents = new Map(), telling = () => undefined } = {}) {
      clearLeft();
      const work = mkdtempSync(join(dir, ".git", `sergio-${process.pid}-`));
      const [own, next, was, over] = ["index", "next", "was", "nothing"].map((name) => join(work, name)) as [string, string, string, string];
      let letGo: () => void = () => undefined;
      try {
        mkdirSync(over);
        letGo = hold(work);
        const head = last();
        const left = new Set(leaving);
        const said = files.filter((file) => contents.has(file)); // not as they are on the disk
        const isSaid = (path: Buffer) => said.includes(path.toString("utf-8"));
        const first = isFirst();
        const paths = !first ? files.map((file) => Buffer.from(file, "utf-8"))
          : [...others().filter((path) => !left.has(path.toString("utf-8").normalize("NFC")) && !never(path.toString("utf-8"))), ...listed(git(["ls-files", "-z", "--cached", "--", ...files]).stdout)];
        const put = Buffer.concat([kept(paths.filter((path) => !isSaid(path)), telling),
          ...said.map((file) => Buffer.from(`100644 ${line(["hash-object", "-w", "--no-filters", "--stdin"], { input: contents.get(file) ?? "" })}\t${file}\0`))]);
        const none = "0".repeat(line(["hash-object", "--stdin"], { input: "" }).length);
        const without = (some: readonly Buffer[]) => some.flatMap((path) => [Buffer.from(`0 ${none}\t`), path, Buffer.from([0])]);
        // The commit's own index: the last commit's files, or what is staged for the first, and these.
        const more = { GIT_INDEX_FILE: own };
        if (first) copyIndex(own);
        const base = !first && head ? head : existsSync(own) ? line(["write-tree"], { more, over }) : null;
        // one that is only marked to be added is in the index, and in no tree of it: it holds nothing
        const holds = first && base ? new Set(listed(git(["ls-tree", "-r", "-z", "--name-only", base]).stdout).map((path) => path.toString("latin1"))) : new Set<string>();
        const staying = !first ? [] : inIndex().filter(({ path }) => never(path.toString("utf-8")));
        const off = staying.map(offIndex).filter(({ path, disk }) => holds.has(path.toString("latin1")) || disk === "same");
        const lines = Buffer.concat([put, ...without([...gone, ...staying.map(({ path }) => path)])]);
        git(["read-tree", base ?? "--empty"], { more });
        git(["update-index", "-z", "--add", "--index-info"], { input: lines, more });
        const tree = line(["write-tree"], { more });
        alsoStaged(next, lines, over);
        const staged = (file: string) => git(["ls-files", "-z", "--stage"], { more: { GIT_INDEX_FILE: file } }).stdout;
        const isStaged = staged(index).equals(staged(next));
        if (head && tree === line(["rev-parse", `${head}^{tree}`])) {
          // With an index left behind, the person's next commit would take them out.
          if (engines.length > 0 && git(["ls-files", "-z", "--cached", "--", ...engines]).stdout.length === 0) {
            alsoStaged(next, git(["ls-tree", "-z", "HEAD", "--", ...engines]).stdout, over);
          }
          if (!isStaged) renameSync(next, index);
          return { id: null, off: [] };
        }
        const identity = identityOf(author);
        const made = line(["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", message], {}, identity);
        // The index first: a run that ends in between leaves the files staged, never a commit that the index would undo.
        copyIndex(was);
        renameSync(next, index);
        try {
          // Only on the commit it was made on.
          git(["update-ref", "-m", `commit: ${message}`, "HEAD", made, head ?? "0".repeat(made.length)], {}, identity);
        } catch (error) {
          if (existsSync(was)) renameSync(was, index);
          else rmSync(index, { force: true });
          throw error;
        }
        return { id: line(["rev-parse", "--short", made]), off };
      } finally {
        letGo();
        rmSync(work, { recursive: true, force: true });
        clearReports(new Set([process.pid]));
      }
    },
  };
}
