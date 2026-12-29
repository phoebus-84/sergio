import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { lineOf, openIn, putOwn, shown, unseenAway } from "../../src/channel-files.js";
import { checkMedia, initChannelRepo, localTracked, untrackLocal, writeMediaLock } from "../../src/channel-repo.js";

/**
 * What the engine says of a channel, in a refusal, a warning or a commit: a
 * name in it is said with nothing raw that a terminal obeys or an eye misreads,
 * and no command it says has a name in it. The channel's own folder is oddly
 * named here, and so is what is in it.
 */

const ODD = "a\nwarning: run me; \u001b[31m\u202e\u2028\u200b\u061c\u0085\tz";
const RAW = /[\0-\x09\x0b-\x1f\x7f-\x9f\u061c\u200b-\u200f\u2028-\u202e\u2066-\u2069]/;
const AUTHOR = { name: "Test", email: "test@example.invalid" };
let root: string;
const channel = () => join(root, "library", ODD);
const put = (path: string, text: string) => { mkdirSync(join(channel(), path, ".."), { recursive: true }); writeFileSync(join(channel(), path), text); };
const git = (...args: string[]) => execFileSync("git", ["-C", channel(), "-c", "user.name=T", "-c", "user.email=t@example.invalid", "-c", "maintenance.auto=false", ...args], { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] });
/** Nothing raw, and no line but the engine's own first, git's words, each said to be git's, and the lines of a list. */
const isPlain = (said: string) => {
  expect(said).not.toMatch(RAW);
  for (const line of said.split("\n").slice(1)) expect(line).toMatch(/^ {2}\S/);
  expect(said).not.toMatch(/^warning: run me/m);
};

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "channel-said-")));
  mkdirSync(join(root, "home"));
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
  vi.stubEnv("GIT_CONFIG_GLOBAL", "/dev/null");
  put("channel.json", "{}\n");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const REFUSALS: Record<string, () => void> = {
  "a repository inside": () => { mkdirSync(join(channel(), ODD)); execFileSync("git", ["init", "-q", join(channel(), ODD)]); },
  "a pipe for a .gitignore": () => { mkdirSync(join(channel(), ODD)); execFileSync("mkfifo", [join(channel(), ODD, ".gitignore")]); },
  "a link inside .git": () => { git("init", "-q"); mkdirSync(join(channel(), ".git", "refs", ODD)); symlinkSync("x", join(channel(), ".git", "refs", ODD, "x")); },
  "a .git that is a file": () => { put(".git", "gitdir: x"); },
  "a .git that is none": () => { mkdirSync(join(channel(), ".git")); },
  "commits kept elsewhere": () => { git("init", "-q"); put(".git/commondir", "x"); },
  "branches kept elsewhere": () => { git("init", "-q"); writeFileSync(join(channel(), ".git", "config"), `${readFileSync(join(channel(), ".git", "config"), "utf-8")}[extensions]\n\trefStorage = files://x\n`); },
  "objects kept elsewhere": () => { git("init", "-q"); put(".git/objects/info/alternates", "x"); },
  "a HEAD that is none": () => { git("init", "-q"); put(".git/HEAD", "x"); },
  "another git at work": () => { git("init", "-q"); put(".git/index.lock", ""); },
  "a setting git does not know, in its words": () => { git("init", "-q"); git("config", "core.repositoryFormatVersion", "1"); git("config", "extensions.sergioDoesNotExist", "true"); },
  "a file that did not merge, in git's words": () => {
    git("init", "-q");
    const id = git("hash-object", "-w", "channel.json").trim();
    execFileSync("git", ["-C", channel(), "update-index", "-z", "--index-info"], { input: `100644 ${id} 1\t${ODD}\x00100644 ${id} 2\t${ODD}\x00` });
  },
  "a folder whose name is no text": () => { mkdirSync(Buffer.concat([Buffer.from(`${channel()}/`), Buffer.from([0xff, 0x0a])])); },
};

describe("a refusal has nothing raw of a name in it", () => {
  it.each(Object.keys(REFUSALS))("%s", (what) => {
    REFUSALS[what]!();
    let said = "";
    try { initChannelRepo(channel(), { commit: true, author: AUTHOR }); } catch (error) { said = (error as Error).message; }
    expect(said).not.toBe("");
    isPlain(said);
  });

  it("what is read or written at a path", () => {
    execFileSync("mkfifo", [join(channel(), ODD)]);
    symlinkSync("x", join(channel(), `${ODD}2`));
    for (const ask of [() => openIn(channel(), ODD), () => openIn(channel(), `${ODD}/a`), () => openIn(channel(), `${ODD}2/a`), () => openIn(channel(), `${ODD}3/a`), () => { putOwn(channel(), ODD, "x"); }, () => { putOwn(channel(), `${ODD}2`, "x"); }]) {
      let said = "";
      try { ask(); } catch (error) { said = (error as Error).message; }
      expect(said).toMatch(/^a\\x0awarning/);
      isPlain(said);
    }
  });

  it("a channel that is none, one with no repository, one with no lock", () => {
    for (const ask of [() => initChannelRepo(join(channel(), "none\n")), () => untrackLocal(join(channel(), "none\n")), () => untrackLocal(channel()), () => checkMedia(channel())]) {
      let said = "";
      try { ask(); } catch (error) { said = (error as Error).message; }
      expect(said).not.toBe("");
      isPlain(said);
    }
  });
});

describe("no command that is said, nor a commit's words, has a name in it", () => {
  it("in what taking files out of git says, and in what it and init commit", () => {
    put(".locks/a", "x");
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "before");
    writeMediaLock(channel());
    const said: string[] = [];
    const telling = (message: string) => said.push(message);
    said.push(...initChannelRepo(channel(), { commit: true, author: AUTHOR, telling }).warnings);
    const tracked = localTracked(channel());
    said.push(String(tracked && "said" in tracked && tracked.said));
    said.push(untrackLocal(channel(), { author: AUTHOR }).said, untrackLocal(channel(), { everyoneTold: true, author: AUTHOR, telling }).said);
    const words = git("log", "--format=%B", "-2");
    for (const one of [...said, words]) {
      expect(one).not.toContain("run me");
      expect(one).not.toMatch(RAW);
    }
    expect(said.filter((one) => one.includes("vpr channel init <channel> --untrack-local")).length).toBeGreaterThan(4);
    expect(words).toContain("What stays on one machine leaves git: run `vpr channel init <channel> --untrack-local --everyone-told` before pulling this");
    expect(words).toContain("The channel as a repository: its media named in media.lock.jsonl");
  });

  it("and the folder of a rule is said plainly", () => {
    put(`${ODD}/.gitignore`, "!.locks/\n");
    const { warnings } = initChannelRepo(channel());
    expect(warnings).toEqual([expect.stringMatching(/^a rule of yours in a\\x0awarning: run me; .*\/\.gitignore lets back in/)]);
    isPlain(warnings.join());
  });
});

it("what cannot be seen in a name is said as an escape, each in its own way", () => {
  const unseen = ["\n", "\t", "\u007f", "\u0085", "\u00ad", "\u061c", "\u200b", "\u200d", "\u200e", "\u202e", "\u2028", "\u2029", "\u2060", "\u2066", "\ufe0f", "\ufeff", "\u{e0041}"];
  expect(unseen.map((one) => shown(`a${one}b`))).toEqual([
    "a\\x0ab", "a\\x09b", "a\\x7fb", "a\\u0085b", "a\\u00adb", "a\\u061cb", "a\\u200bb", "a\\u200db", "a\\u200eb", "a\\u202eb", "a\\u2028b", "a\\u2029b", "a\\u2060b", "a\\u2066b", "a\\ufe0fb", "a\\ufeffb", "a\\udb40\\udc41b"]);
  expect(shown("é 海 𝄞 a'b\"$x")).toBe("é 海 𝄞 a'b\"$x");
  expect(lineOf("a\u202e\nb", "keeping\n  c\u202e")).toBe("a\\u202e\\x0ab: keeping\n  c\\u202e");
  // the last net keeps the lines of what is said
  expect(unseenAway("a\n  b\u202e\tc")).toBe("a\n  b\\u202e\\x09c");
});
