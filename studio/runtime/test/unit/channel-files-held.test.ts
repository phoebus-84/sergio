import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import type * as Fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * A file of the channel is read as the one that was looked at, and one of the
 * engine's is written in the folder that was: whatever takes the place of
 * either meanwhile. The change is placed before each call the engine makes of
 * the disk, one after another, and put back before each later one.
 */

const calls = vi.hoisted(() => ({ before: null as ((name: string, at: unknown, how?: unknown) => void) | null }));
vi.mock("node:fs", async (original) => {
  const real = await original<typeof Fs>();
  const told = Object.fromEntries(Object.entries(real).map(([name, value]) => [name, typeof value === "function" && name.endsWith("Sync")
    ? (...args: unknown[]) => { calls.before?.(name, args[0], args[1]); return (value as (...all: unknown[]) => unknown)(...args); } : value]));
  return { ...told, default: told };
});
const fs = await vi.importActual<typeof Fs>("node:fs");
const { openIn, putOwn } = await import("../../src/channel-files.js");
const { libraryGit } = await import("../../src/library-git.js");
const { initChannelRepo, untrackLocal, writeMediaLock } = await import("../../src/channel-repo.js");

const PRIVATE = "not the channel's";
let root: string;
const channel = () => join(root, "channel");
const outside = () => join(root, "outside");

beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "channel-files-held-")));
  for (const [top, text] of [[join(channel(), "notes"), "the channel's"], [outside(), PRIVATE]] as const) {
    for (const folder of [top, join(top, "deep")]) {
      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(join(folder, "one.md"), text);
      fs.symlinkSync(text, join(folder, "link"));
    }
  }
});
afterEach(() => {
  calls.before = null;
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

/** A thing of the channel, for a link out of it; and back. */
const swap = (at: string, to: string) => ({
  there: () => { fs.renameSync(join(channel(), at), join(root, "aside")); fs.symlinkSync(to, join(channel(), at)); },
  back: () => { fs.rmSync(join(channel(), at)); fs.renameSync(join(root, "aside"), join(channel(), at)); },
});
const SWAPS: Record<string, () => ReturnType<typeof swap>> = {
  "the file": () => swap("notes/one.md", join(outside(), "one.md")),
  "its folder": () => swap("notes", outside()),
};

/** What `work` gives, or null when it refuses, with the change made before its call `from`, and undone before its call `to`. */
function placed<T>(work: () => T, change: ReturnType<typeof swap>, from: number, to: number): { gave: T | null; made: number } {
  let made = 0;
  let there = false;
  calls.before = () => {
    made += 1;
    if (made === from) { change.there(); there = true; }
    if (made === to) { change.back(); there = false; }
  };
  try {
    return { gave: work(), made };
  } catch {
    return { gave: null, made };
  } finally {
    calls.before = null;
    if (there) change.back();
  }
}

/** The change at every place of `work`, each with every place it is put back at, or none. */
function everywhere<T>(work: () => T, change: () => ReturnType<typeof swap>, look: (gave: T | null, where: string) => void, back = true): void {
  const { made } = placed(work, change(), 0, 0);
  expect(made).toBeGreaterThan(5);
  for (let from = 1; from <= made; from++) {
    for (let to = back ? from + 1 : made + 100; to <= made + (back ? 1 : 100); to++) look(placed(work, change(), from, to).gave, `there before call ${from} of ${made}, back before ${to}`);
  }
}

/** What is read of a path: the text of a file, or where a link leads. */
const read = (path: string) => () => {
  const opened = openIn(channel(), path);
  if ("link" in opened) return opened.link.toString("utf-8");
  try {
    return fs.readFileSync(opened.fd, "utf-8");
  } finally {
    fs.closeSync(opened.fd);
  }
};
const files = (dir: string) => fs.readdirSync(dir).sort().map((name) => [name, fs.lstatSync(join(dir, name)).isFile() ? fs.readFileSync(join(dir, name), "utf-8") : null]);

describe.skipIf(process.platform !== "linux")("in a folder held open", () => {
  it.each(Object.keys(SWAPS))("a file is read as itself, with a link in place of %s at any moment", (what) => {
    let itself = 0;
    everywhere(read("notes/one.md"), SWAPS[what]!, (gave, where) => {
      expect(["the channel's", join(outside(), "one.md"), null], where).toContain(gave);
      if (gave === "the channel's") itself += 1;
    });
    expect(itself).toBeGreaterThan(0);
  });

  it.each(["notes/link", "notes/deep/link", "notes/deep/one.md"])("and so is where a link leads, and what is deeper: %s", (path) => {
    everywhere(read(path), SWAPS["its folder"]!, (gave, where) => expect(["the channel's", null], where).toContain(gave));
  });

  it.each(["notes", "notes/deep"])("and the engine's file is written in it: %s", (folder) => {
    const outer = () => [...files(outside()), ...files(join(outside(), "deep"))];
    const before = outer();
    everywhere(() => putOwn(channel(), `${folder}/hashes.json`, "{}"), SWAPS["its folder"]!, (_, where) => expect(outer(), where).toEqual(before));
    expect(fs.readFileSync(join(channel(), folder, "hashes.json"), "utf-8")).toBe("{}");
    expect(fs.readdirSync(join(channel(), folder)).filter((name) => name !== "deep").sort()).toEqual(["hashes.json", "link", "one.md"]);
  });
});

it("a folder of .git that git's own upkeep takes away while it is looked at is no matter", () => {
  execFileSync("git", ["-C", channel(), "init", "-q"]);
  const id = execFileSync("git", ["-C", channel(), "hash-object", "-w", "notes/one.md"], { encoding: "utf-8" });
  const gone = join(channel(), ".git", "objects", id.slice(0, 2));
  calls.before = (name, at) => { if (name === "readdirSync" && at === gone) fs.rmSync(gone, { recursive: true }); };
  libraryGit(channel());
  expect(fs.existsSync(gone)).toBe(false);
});

it("a pipe is refused before it is opened", () => {
  const pipe = join(channel(), "notes", "pipe");
  execFileSync("mkfifo", [pipe]);
  const other = fs.openSync(pipe, "r+"); // so that no open of it waits
  const opened: unknown[] = [];
  calls.before = (name, at) => { if (name === "openSync") opened.push(String(at)); };
  try {
    expect(() => openIn(channel(), "notes/pipe")).toThrow("notes/pipe is no file");
    expect(opened.filter((at) => String(at).endsWith("pipe"))).toEqual([]);
  } finally {
    fs.closeSync(other);
  }
});

it("the engine's file is whole before it has its name, and nothing is left of one that cannot have it", () => {
  const at = join(channel(), "notes", "hashes.json");
  const seen: [string, boolean][] = [];
  calls.before = (name, to) => { if (["writeFileSync", "renameSync"].includes(name)) seen.push([String(to).split("/").pop() ?? "", fs.existsSync(at)]); };
  putOwn(channel(), "notes/hashes.json", "{}");
  expect(seen).toEqual([[expect.stringMatching(/^\.hashes\.json\.\d+\.\d+\.sergio-write$/), false], [seen[0]?.[0], false]]);
  fs.rmSync(at);
  calls.before = (name) => { if (name === "renameSync") fs.mkdirSync(at); };
  expect(() => putOwn(channel(), "notes/hashes.json", "{}")).toThrow(/EISDIR/);
  expect(fs.readdirSync(join(channel(), "notes")).sort()).toEqual(["deep", "hashes.json", "link", "one.md"]);
});

describe("what the disk refuses is said in words, with what was written before, if anything was", () => {
  const author = { name: "Test", email: "test@example.invalid" };
  const refusing = (is: (name: string, at: string) => boolean, code = "EACCES") => {
    calls.before = (name, at) => { if (is(name, String(at))) throw Object.assign(new Error(`${code}: raw words, open '/proc/self/fd/3/x'`), { code }); };
  };
  const said = (work: () => unknown) => {
    try { work(); } catch (error) { return (error as Error).message; }
    return "";
  };
  const ASKS: Record<string, () => unknown> = {
    init: () => initChannelRepo(channel(), { commit: true, author }),
    media: () => writeMediaLock(channel()),
  };

  it.each([["init", "EACCES"], ["init", "EPERM"], ["media", "EACCES"]])("a folder that cannot be entered: %s, %s", (ask, code) => {
    const closed = join(channel(), "notes", "a\nb");
    fs.mkdirSync(closed);
    refusing((name, at) => name === "accessSync" && at === closed, code);
    expect(said(ASKS[ask]!)).toMatch(/notes\/a\\x0ab cannot be listed and entered by whoever runs this\. Its owner lets them in with chmod u\+rx\. Nothing was written$/);
    expect(fs.readdirSync(channel())).toEqual(["notes"]);
  });

  it("a media file that cannot be read, once the rules are there: init says what it wrote", () => {
    fs.writeFileSync(join(channel(), "notes", "sea.png"), "a sea");
    refusing((name, at) => name === "openSync" && at.endsWith("/sea.png"));
    expect(said(ASKS.init!)).toBe("notes/sea.png cannot be read by whoever runs this. Written before that: .git, .gitignore, .gitattributes");
    expect(fs.readdirSync(channel()).sort()).toEqual([".git", ".gitattributes", ".gitignore", "notes"]);
    // the next run finds them there, and has written nothing
    expect(said(ASKS.init!)).toBe("notes/sea.png cannot be read by whoever runs this. Nothing was written");
    expect(said(ASKS.media!)).toBe("notes/sea.png cannot be read by whoever runs this. Nothing was written");
  });

  it.each([["init"], ["media"]])("a channel nobody may write in, before anything is: %s", (ask) => {
    calls.before = (name, at, how) => { if (name === "accessSync" && String(at) === channel() && how === fs.constants.W_OK) throw Object.assign(new Error("EACCES: raw words"), { code: "EACCES" }); };
    expect(said(ASKS[ask]!)).toMatch(/channel cannot be written in by whoever runs this\. Nothing was written$/);
    expect(fs.readdirSync(channel())).toEqual(["notes"]);
  });

  it.each([["EACCES"], ["EROFS"]])("a file of the engine's that cannot be made, though the channel can be written in (%s)", (code) => {
    refusing((name, at) => name === "writeFileSync" && at.includes(".gitattributes"), code);
    expect(said(ASKS.init!)).toBe(".gitattributes cannot be written by whoever runs this. Written before that: .git, .gitignore");
  });

  it("a .gitignore of the channel's own that the rules were added to is said as written", () => {
    fs.writeFileSync(join(channel(), ".gitignore"), "mine\n");
    refusing((name, at) => name === "writeFileSync" && at.includes(".gitattributes"));
    expect(said(ASKS.init!)).toBe(".gitattributes cannot be written by whoever runs this. Written before that: .git, .gitignore");
    expect(fs.readFileSync(join(channel(), ".gitignore"), "utf-8")).toMatch(/^mine\n[^]*\.locks/);
  });

  it("the hashes are said as written when the lock after them cannot be", () => {
    refusing((name, at) => name === "writeFileSync" && at.includes("media.lock.jsonl"));
    expect(said(ASKS.media!)).toMatch(/^media\.lock\.jsonl cannot be written by whoever runs this\. Written before that: \S+\.json$/);
  });

  it.each([["Nothing was written.png"], ["Written before that: .git.png"]])("a file's own name does not stand for what the engine says: %s", (name) => {
    fs.writeFileSync(join(channel(), "notes", name), "a sea");
    refusing((call, at) => call === "openSync" && at.endsWith(name));
    expect(said(ASKS.init!)).toBe(`notes/${name} cannot be read by whoever runs this. Written before that: .git, .gitignore, .gitattributes`);
    expect(said(ASKS.media!)).toBe(`notes/${name} cannot be read by whoever runs this. Nothing was written`);
  });

  it.each<[string, () => void]>([
    ["a link in place of a file of the engine's", () => fs.symlinkSync("notes/one.md", join(channel(), ".gitignore"))],
    ["a folder in place of one", () => fs.mkdirSync(join(channel(), ".gitignore"))],
    ["a name that is no text", () => fs.writeFileSync(Buffer.concat([Buffer.from(`${channel()}/a`), Buffer.from([0xff]), Buffer.from(".png")]), "x")],
    ["a repository kept elsewhere", () => fs.symlinkSync(outside(), join(channel(), ".git"))],
  ])("a refusal that says itself that nothing was written says it once: %s", (_, make) => {
    make();
    expect(said(ASKS.init!).match(/Nothing was written|Written before that/g)).toEqual(["Nothing was written"]);
  });

  describe("when git cannot make the repository", () => {
    /** A git that does `first` when it is asked to make one, and is git for all else. */
    const gitThat = (first: string) => {
      const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf-8" }).trim();
      fs.mkdirSync(join(root, "bin"));
      fs.writeFileSync(join(root, "bin", "git"), `#!/bin/sh\ncase " $* " in *" init "*) ${first}; exit 128;; esac\nexec '${real}' "$@"\n`, { mode: 0o755 });
      vi.stubEnv("PATH", `${join(root, "bin")}:${process.env.PATH}`);
    };
    afterEach(() => { vi.unstubAllEnvs(); });

    it("what it left of one is said as written, on a line that is not git's", () => {
      gitThat(`mkdir -p '${channel()}/.git/objects'; printf 'fatal: one\\nfatal: two\\n' >&2`);
      expect(said(ASKS.init!)).toMatch(/: fatal: one\n {2}git: fatal: two\n {2}Written before that: \.git$/);
      expect(fs.readdirSync(channel()).sort()).toEqual([".git", "notes"]);
    });

    it("nothing was written where it left nothing", () => {
      gitThat("echo 'fatal: one' >&2");
      expect(said(ASKS.init!)).toMatch(/: fatal: one\. Nothing was written$/);
      expect(fs.readdirSync(channel())).toEqual(["notes"]);
    });
  });

  describe("as local files leave git", () => {
    const untrack = () => untrackLocal(channel(), { everyoneTold: true, author });
    beforeEach(() => {
      fs.mkdirSync(join(channel(), ".locks"));
      fs.writeFileSync(join(channel(), ".locks", "a"), "x");
      const git = (...args: string[]) => execFileSync("git", ["-C", channel(), "-c", "user.name=T", "-c", "user.email=t@example.invalid", ...args]);
      git("init", "-q");
      git("add", "-A");
      git("commit", "-qm", "before");
    });

    it("a channel nobody may write in", () => {
      calls.before = (name, at, how) => { if (name === "accessSync" && String(at) === channel() && how === fs.constants.W_OK) throw Object.assign(new Error("EACCES: raw words"), { code: "EACCES" }); };
      expect(said(untrack)).toMatch(/channel cannot be written in by whoever runs this\. Nothing was written$/);
      expect(fs.existsSync(join(channel(), ".gitignore"))).toBe(false);
    });

    it.each([["none"], ["one of the channel's own"]])("a commit that fails says the rules it wrote before (%s there)", (there) => {
      if (there !== "none") fs.writeFileSync(join(channel(), ".gitignore"), "mine\n");
      calls.before = (_name, at, how) => { if (`${String(at)} ${String(how)}`.includes("index.lock") && fs.existsSync(join(channel(), ".gitignore")) && fs.readFileSync(join(channel(), ".gitignore"), "utf-8").includes(".locks")) throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" }); };
      expect(said(untrack)).toMatch(/\. Written before that: \.gitignore$/);
    });
  });
});

it("the index is locked too on a disk with no hard links", () => {
  calls.before = (name) => { if (name === "linkSync") throw Object.assign(new Error("none here"), { code: "EPERM" }); };
  const author = { name: "Test", email: "test@example.invalid" };
  const lock = join(channel(), ".git", "index.lock");
  expect(initChannelRepo(channel(), { commit: true, author }).commit).not.toBeNull();
  expect(fs.existsSync(lock)).toBe(false);
  fs.writeFileSync(lock, "");
  expect(() => initChannelRepo(channel(), { commit: true, author })).toThrow(/index\.lock is there/);
  expect(fs.existsSync(lock)).toBe(true);
});

it("a folder of .git that cannot be read ends it: only one that is gone is no matter", () => {
  execFileSync("git", ["-C", channel(), "init", "-q"]);
  calls.before = (name, at) => { if (name === "readdirSync" && String(at).endsWith("objects")) throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" }); };
  expect(() => libraryGit(channel())).toThrow(/EIO/);
});

describe("where a folder cannot be held", () => {
  beforeEach(() => { vi.spyOn(process, "platform", "get").mockReturnValue("darwin"); });

  it.each(Object.keys(SWAPS))("a file is read as itself, with a link in place of %s that stays", (what) => {
    everywhere(read("notes/one.md"), SWAPS[what]!, (gave, where) => expect(["the channel's", join(outside(), "one.md"), null], where).toContain(gave), false);
  });
});
