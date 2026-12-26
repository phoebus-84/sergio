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
import { existsSync, lstatSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmdirSync, rmSync, statSync, utimesSync, type Stats } from "node:fs";
import { dirname, join, relative, sep } from "node:path";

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

interface Asked { input?: string | Buffer; well?: readonly number[]; more?: Record<string, string>; /** The folder its files are said to be in, when not the channel: asked after another call has found the repository the person's own. */ over?: string }

/** git's answer, as bytes; it throws git's own words for a status not in `well`. */
function ask(dir: string, settings: Settings, args: readonly string[], { input, well = [0], more }: Asked = {}): { status: number; stdout: Buffer } {
  const run = spawnSync("git", ["-C", dir, ...args], {
    env: environment(dir, settings, more), windowsHide: true, maxBuffer: 256 * 1024 * 1024,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"], ...(input === undefined ? {} : { input }),
  });
  // one that ended before it read what it is asked (EPIPE) says why itself
  if (run.error && run.status === null) throw new Error((run.error as NodeJS.ErrnoException).code === "ENOENT" ? "git is not on PATH: install it to make a channel a repository" : `git did not run: ${run.error.message}`);
  if (run.status === null || !well.includes(run.status)) throw new Error(`git ${args.find((arg) => /^[a-z]/.test(arg))} did not do it in ${dir}: ${run.stderr.toString("utf-8").trim() || `status ${run.status ?? run.signal}`}`);
  return { status: run.status, stdout: run.stdout };
}

/** Each hook the settings name (a newer git's), off by its name too. */
function hooks(dir: string): [string, string][] {
  const { stdout } = ask(dir, OFF, ["config", "--includes", "--null", "--name-only", "--get-regexp", "^hook\\."], { well: [0, 1] });
  // hook.<name>.<key>: the name may hold dots, the key does not
  const names = new Set(stdout.toString("utf-8").split("\0").filter(Boolean).map((key) => key.slice(0, key.lastIndexOf("."))).filter((name) => name.includes(".")));
  return [...names].map((name) => [`${name}.enabled`, "false"]);
}

/** Refuses a repository the engine does not run git in, before anything is written: `dir` is the channel's folder. */
function requireOwn(dir: string): void {
  let there;
  try {
    there = lstatSync(join(dir, ".git"));
  } catch {
    there = null;
  }
  if (there && !there.isDirectory()) {
    throw new Error(`${join(dir, ".git")} is ${there.isSymbolicLink() ? "a link" : "a file"} that leads to a repository kept elsewhere, and the engine runs git only in a channel that holds its own. Nothing was written. ` +
      `Move the repository's folder there as .git, or make the commits yourself, with git`);
  }
  const inside = nested(dir, dir);
  if (inside) {
    throw new Error(`${inside} is a repository of its own inside this channel, and git would follow that one's settings too. Nothing was written. ` +
      `Move it out of the channel, or take its .git away if its files are the channel's, and run this again`);
  }
}

/** The first folder below `dir` that holds a `.git`, whatever it is, by its path in the channel. */
function nested(channel: string, dir: string): string | null {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.toLowerCase() === ".git") {
      if (dir !== channel) return relative(channel, dir).split(sep).join("/");
    } else if (entry.isDirectory()) {
      const found = nested(channel, join(dir, entry.name));
      if (found) return found;
    }
  }
  return null;
}

/** A program, or a file. */
const modeOf = (stat: Stats) => ((stat.mode & 0o100) !== 0 ? "100755" : "100644");
/** How many files one git is handed. */
const AT_ONCE = 100;

export interface LibraryGit {
  /** Make the repository, from no template. */
  init(): void;
  /** Ask git what it says of paths there; it throws, in git's words, for a status not in `well` (0 when not said). */
  ask(args: readonly string[], options?: { input?: string; well?: readonly number[] }): string;
  /**
   * A commit on the one there is: of `files`, paths in the channel, or of every
   * file it does not ignore when the repository has none yet. Each is as it is,
   * byte for byte: a link as a link, a program as a program. What the person has
   * staged stays staged, and is not in it. Its short id, or null when all is
   * committed already.
   */
  commit(message: string, files: readonly string[] | "all", author?: { name: string; email: string }): string | null;
}

/** git in the repository `channelDir` is, or is to be. Throws where the engine does not run it. */
export function libraryGit(channelDir: string): LibraryGit {
  const dir = realpathSync(channelDir);
  const version = /(\d+)\.(\d+)/.exec(ask(dir, [], ["version"]).stdout.toString("utf-8"));
  const [major, minor] = [Number(version?.[1] ?? 0), Number(version?.[2] ?? 0)];
  if (major < LEAST_GIT[0] || (major === LEAST_GIT[0] && minor < LEAST_GIT[1])) {
    throw new Error(`git ${version?.[0] ?? "of an unknown version"} is older than ${LEAST_GIT.join(".")}, the first the engine runs in a library: install a newer one`);
  }
  requireOwn(dir);
  /** With its files the channel's, whatever folder its settings say. */
  const git = (args: readonly string[], asked: Asked = {}, settings: Settings = []) => ask(dir, [...settings, ...OFF, ...hooks(dir)], [...(asked.over ? ["-C", asked.over, `--git-dir=${join(dir, ".git")}`, `--work-tree=${asked.over}`] : [`--work-tree=${dir}`]), ...args], asked);
  const line = (args: readonly string[], asked: Asked = {}, settings: Settings = []) => git(args, asked, settings).stdout.toString("utf-8").trim();
  const at = (path: Buffer) => Buffer.concat([Buffer.from(`${dir}/`), path]);

  /** Every file git does not know and does not ignore, by its path. */
  function others(): Buffer[] {
    const { stdout } = git(["ls-files", "-z", "--others", "--exclude-standard"]);
    const paths: Buffer[] = [];
    for (let from = 0, to = stdout.indexOf(0); to >= 0; from = to + 1, to = stdout.indexOf(0, from)) paths.push(stdout.subarray(from, to));
    const repository = paths.find((path) => path.at(-1) === 0x2f);
    if (repository) throw new Error(`${repository.toString("utf-8")} is a repository of its own inside this channel: nothing was committed`);
    return paths;
  }

  /** The files kept as git's objects, as they are, and the lines of an index that name them. */
  function kept(paths: readonly Buffer[]): Buffer {
    const id = (content: Buffer) => line(["hash-object", "-w", "--no-filters", "--stdin"], { input: content });
    const rows: [mode: string, id: string, path: Buffer][] = [];
    const plain: [stat: Stats, name: string, path: Buffer][] = [];
    for (const path of paths) {
      const stat = lstatSync(at(path));
      const mode = modeOf(stat);
      const name = path.toString("utf-8");
      if (stat.isSymbolicLink()) rows.push(["120000", id(readlinkSync(at(path), { encoding: "buffer" })), path]);
      else if (!stat.isFile()) throw new Error(`${name} is no file: nothing was committed`);
      else if (Buffer.from(name, "utf-8").equals(path)) plain.push([stat, name, path]);
      else rows.push([mode, id(readFileSync(at(path))), path]); // a name that is no text cannot be handed over
    }
    for (let i = 0; i < plain.length; i += AT_ONCE) {
      const some = plain.slice(i, i + AT_ONCE);
      const ids = line(["hash-object", "-w", "--no-filters", "--", ...some.map(([, name]) => name)]).split("\n");
      some.forEach(([stat, , path], n) => rows.push([modeOf(stat), ids[n]!, path]));
    }
    return Buffer.concat(rows.flatMap(([mode, object, path]) => [Buffer.from(`${mode} ${object}\t`), path, Buffer.from([0])]));
  }

  /**
   * The person's index has the files too, beside what else they staged. git
   * writing an index looks again at each file changed about when the index was,
   * through its filter: here it is told of a folder where there are none. The
   * index keeps its time, by which git looks at those files again when the
   * person asks it something, and sees what they changed.
   */
  function alsoStaged(lines: Buffer): void {
    const index = join(dir, ".git", "index");
    const before = existsSync(index) ? Math.floor(statSync(index).mtimeMs / 1000) : null;
    const empty = mkdtempSync(join(dir, ".git", "no-files-"));
    try {
      git(["update-index", "-z", "--add", "--index-info"], { input: lines, over: empty });
      if (before !== null) utimesSync(index, before, before);
    } finally {
      rmdirSync(empty);
    }
  }

  return {
    init: () => void ask(dir, OFF, ["init", "-q", "--template="]),
    ask: (args, asked) => git(args, asked).stdout.toString("utf-8"),
    commit(message, files, author) {
      const head = git(["rev-parse", "--verify", "--quiet", "HEAD^{commit}"], { well: [0, 1] }).stdout.toString("utf-8").trim() || null;
      const lines = kept(files === "all" ? others() : files.map((file) => Buffer.from(file, "utf-8")));
      // The commit's own index: the last commit's files, and these.
      const index = join(dir, ".git", `index-of-sergio-${process.pid}`);
      const more = { GIT_INDEX_FILE: index };
      try {
        git(["read-tree", head ?? "--empty"], { more });
        git(["update-index", "-z", "--add", "--index-info"], { input: lines, more });
        const tree = line(["write-tree"], { more });
        if (head && tree === line(["rev-parse", `${head}^{tree}`])) return null;
        const identity: Settings = author ? [["user.name", author.name], ["user.email", author.email]] : [];
        const made = line(["commit-tree", tree, ...(head ? ["-p", head] : []), "-m", message], {}, identity);
        // Only on the commit it was made on.
        git(["update-ref", "-m", `commit: ${message}`, "HEAD", made, head ?? "0".repeat(made.length)], {}, identity);
        alsoStaged(lines);
        return line(["rev-parse", "--short", made]);
      } finally {
        for (const file of [index, `${index}.lock`]) rmSync(file, { force: true });
      }
    },
  };
}
