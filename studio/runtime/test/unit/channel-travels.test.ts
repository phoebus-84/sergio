import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LOCAL_PLACES, localPlaceOf, TRAVELLING_EXAMPLE } from "@studio/contracts/src/travels.mjs";
import { referenceLook, referenceRecordPath } from "@studio/contracts/src/research.mjs";
import { checkMedia, initChannelRepo, localTracked, readMediaLock, untrackLocal, writeMediaLock } from "../../src/channel-repo.js";

/**
 * What of a channel goes with it when it is shared by git, and what stays on
 * the machine it was made on (contracts travels.mjs), at every depth a unit
 * is: in the rules `vpr channel init` writes, in what a commit has, and in
 * what a colleague has after a pull. Real git, in folders made for the test.
 */

let root: string;
const AUTHOR = { name: "Test", email: "test@example.invalid" };
const channel = (who = "ada") => join(root, who, "sample");
const git = (who: string, ...args: string[]) => execFileSync("git", ["-C", channel(who), "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "maintenance.auto=false", "-c", "gc.auto=0", "-c", "pull.rebase=false", ...args], { encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] });
const put = (path: string, text: string | Buffer, who = "ada") => { const at = join(channel(who), path); mkdirSync(join(at, ".."), { recursive: true }); writeFileSync(at, text); };
const tracked = (who = "ada") => git(who, "ls-tree", "-r", "-z", "--name-only", "HEAD").split("\0").filter(Boolean);
const UNITS = { "the channel": "", "a series": "series/one/", "an episode": "series/one/episodes/two/", "a scene": "scenes/one/", "a shot": "scenes/one/shots/two/" };
const WORK = ["journal/events.jsonl", "journal/turns/a.json", "settings.yaml", "artifacts/cut.json", "artifacts/cut-record.json", "reviews/a.json", "attempts/a/1/b.json", ".workspace/contract.json", TRAVELLING_EXAMPLE];

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "channel-travels-")));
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

const everything = () => Object.values(UNITS).flatMap((at) => [...LOCAL_PLACES.map(({ example }) => at + example), ...WORK.map((path) => at + path)]);

describe("vpr channel init, of what stays on a machine", () => {
  it.each([["none before", null], ["one of the person's", "my-notes/\n"], ["one that leaves out the store whole", ".revisions/\n"]])("the first commit has the work of every unit and nothing else, with a .gitignore: %s", (_, ignore) => {
    for (const path of everything()) put(path, path);
    if (ignore) put(".gitignore", ignore);
    const made = initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect(tracked().sort()).toEqual([".gitattributes", ".gitignore", "channel.json", "media.lock.jsonl", ...everything().filter((path) => !localPlaceOf(path))].sort());
    expect(made.warnings).toEqual([]);
    // and so does what the person adds later
    for (const path of everything()) put(path, `${path} again`);
    git("ada", "add", "-A");
    expect(git("ada", "diff", "--cached", "--name-only").split("\n").filter((path) => path && localPlaceOf(path))).toEqual([]);
    for (const path of everything()) expect(existsSync(join(channel(), path)), path).toBe(true);
  });

  it("git reads the rules as the engine does", () => {
    initChannelRepo(channel());
    const paths = [...everything(), ".revisions/references/a.png/1", "series/one/.revisions/references/a.reference.json.txt/1", ".revisions/settings.yaml/1", ".notes.sergio-write"].flatMap((path) => [path, `deep/er/${path}`, path.replace("/a", "/b")]);
    const ignored = new Set(execFileSync("git", ["-C", channel(), "check-ignore", "-z", "--no-index", "--stdin"], { input: paths.join("\0"), encoding: "utf-8" }).split("\0"));
    for (const path of paths) expect(ignored.has(path), path).toBe(localPlaceOf(path) !== null);
  });

  it("gives a .gitignore that is there what it lacks, once, after every line of the person's, whatever its bytes", () => {
    const theirs = Buffer.concat([Buffer.from("# "), Buffer.from([0xe9]), Buffer.from("t\u00e9\r\n.locks/\nno-line-end")]);
    put(".gitignore", theirs);
    const made = initChannelRepo(channel());
    expect(made.added).toEqual(LOCAL_PLACES.map(({ place }) => place).filter((place) => place !== ".locks/"));
    const after = readFileSync(join(channel(), ".gitignore"));
    expect(after.subarray(0, theirs.length).equals(theirs)).toBe(true);
    expect(after.toString("latin1").split("\n").filter((line) => line === ".locks/")).toHaveLength(1);
    expect(initChannelRepo(channel()).added).toEqual([]);
    expect(readFileSync(join(channel(), ".gitignore")).equals(after)).toBe(true);
  });

  it("gives all the rules of a place, in their order, to a .gitignore that has only some, or has them in another order", () => {
    for (const some of [["**/.revisions/*"], ["!**/.revisions/references/*.reference.json/", "**/.revisions/*", "!**/.revisions/"]]) {
      put(".gitignore", `${some.join("\n")}\n`);
      expect(initChannelRepo(channel()).added).toContain(".revisions/");
      put(TRAVELLING_EXAMPLE, "a record");
      expect(git("ada", "status", "--porcelain", "-uall")).toContain(TRAVELLING_EXAMPLE);
    }
  });

  it("commits the rules it added, and never a person's other change of that file", () => {
    git("ada", "init", "-q");
    put(".gitignore", "a/\n");
    git("ada", "add", "-A");
    git("ada", "commit", "-qm", "before");
    put(".gitignore", "a/\nb/\n");
    const mine = initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect(git("ada", "show", "HEAD:.gitignore")).toBe("a/\n");
    expect(mine.uncommitted).toEqual([".gitignore"]);
    git("ada", "checkout", "-q", "--", ".gitignore");
    const made = initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect([made.added.length > 0, made.uncommitted]).toEqual([true, []]);
    expect(git("ada", "show", "HEAD:.gitignore")).toBe(readFileSync(join(channel(), ".gitignore"), "utf-8"));
  });

  it("says a later rule of the person's that lets one back in, or keeps the records of pictures from travelling, and leaves it", () => {
    initChannelRepo(channel());
    const with_ = readFileSync(join(channel(), ".gitignore"), "utf-8");
    put(".gitignore", `${with_}!.locks/\n.revisions/\n`);
    const { warnings, added } = initChannelRepo(channel());
    expect(added).toEqual([]);
    expect(warnings).toEqual([expect.stringMatching(/lets back in what stays on this machine: \.locks\/\. A git add takes it/), expect.stringMatching(/leaves out \.revisions\/references\/\*\.reference\.json\/, which is to travel/)]);
    expect(readFileSync(join(channel(), ".gitignore"), "utf-8")).toBe(`${with_}!.locks/\n.revisions/\n`);
  });

  const TALK = "series/one/episodes/two/journal/agent-session.jsonl";
  it.each([
    ["added with everything", () => { git("ada", "add", "-A"); }, "said"],
    ["added, and changed since", () => { git("ada", "add", TALK); put(TALK, "said later"); }, "said later"],
    ["added by force", () => { put(".gitignore", "*.jsonl\n!events.jsonl\n"); git("ada", "add", "-f", TALK, "series/one/journal/events.jsonl"); }, "said"],
    ["to be added", () => { git("ada", "add", "-N", TALK); }, "said"],
  ])("a conversation that was staged is in no commit after the first, the person's own next one included: %s", (_, stage, text) => {
    git("ada", "init", "-q", "-b", "main");
    put(TALK, "said");
    put("series/one/journal/events.jsonl", "x");
    stage();
    const made = initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect(made.warnings.join("\n")).toContain(`taken off the index, as it stays on this machine: ${TALK}. It is on the disk as it was`);
    expect(git("ada", "ls-files", "--stage", "--", TALK)).toBe("");
    put("notes.md", "work");
    git("ada", "add", "-A");
    git("ada", "commit", "-qm", "the person's own");
    expect(git("ada", "log", "--all", "--format=", "--name-only")).toContain("series/one/journal/events.jsonl");
    expect(git("ada", "log", "--all", "--format=", "--name-only")).not.toContain("agent-session");
    expect(readFileSync(join(channel(), TALK), "utf-8")).toBe(text);
  });

  const STAGED = [TALK, "series/one/.locks/a"];
  const once = (warnings: string[]) => { const said = warnings.join("\n"); expect(said.includes("taken off the index") && said.includes("The next commit you make has")).toBe(false); };
  it.each([
    ["a first commit of nothing", () => { git("ada", "commit", "-q", "--allow-empty", "-m", "init"); }],
    ["a commit that took everything out", () => {
      put("old.md", "old");
      git("ada", "add", "old.md");
      git("ada", "commit", "-qm", "one");
      git("ada", "rm", "-q", "old.md");
      git("ada", "commit", "-qm", "none");
    }],
  ])("after %s, the commit is as a first one: a plain commit after it has nothing that was staged of what stays", (_, make) => {
    git("ada", "init", "-q", "-b", "main");
    make();
    for (const path of STAGED) put(path, "x");
    put("notes.md", "work");
    git("ada", "add", "-A");
    const made = initChannelRepo(channel(), { commit: true, author: AUTHOR });
    once(made.warnings);
    expect(made.warnings).toEqual([expect.stringMatching(/^taken off the index/)]);
    expect(tracked().sort()).toEqual([".gitattributes", ".gitignore", "channel.json", "media.lock.jsonl", "notes.md"]);
    expect(git("ada", "status", "--porcelain")).toBe("");
    git("ada", "commit", "-q", "--allow-empty", "-m", "plain");
    git("ada", "add", "-A");
    git("ada", "commit", "-q", "--allow-empty", "-m", "all");
    expect(git("ada", "log", "--all", "--format=", "--name-only").split("\n").filter((path) => path && localPlaceOf(path))).toEqual([]);
  });

  it("names every file of which something else was staged than the disk has, and how to see it, however many", () => {
    git("ada", "init", "-q", "-b", "main");
    const many = Array.from({ length: 9 }, (_, i) => `series/one/.requests/${i}.json`);
    for (const path of [...many, ...STAGED]) put(path, "as staged");
    git("ada", "add", "-A");
    for (const path of many.slice(1)) put(path, "changed");
    const said = initChannelRepo(channel(), { commit: true, author: AUTHOR }).warnings.join("\n");
    expect(said).toContain("and 6 more. They are on the disk as they were");
    const id = execFileSync("git", ["-C", channel(), "hash-object", "--no-filters", "--stdin"], { input: "as staged", encoding: "utf-8" }).trim();
    const lines = said.split("\n").filter((line) => line.startsWith("  "));
    expect(lines).toEqual(many.slice(1).map((path) => `  ${path}: ${id}`));
    expect(said).toContain("to see or bring back what was staged: git cat-file blob <id> >");
  });

  it("says of no file that it is on the disk when it is not: one only to be added, and gone since", () => {
    git("ada", "init", "-q", "-b", "main");
    put(TALK, "x");
    git("ada", "add", "-N", TALK);
    rmSync(join(channel(), TALK));
    expect(initChannelRepo(channel(), { commit: true, author: AUTHOR }).warnings).toEqual([]);
    expect(git("ada", "ls-files", "--", TALK)).toBe("");
  });

  it("does not say so of one that is only written with other line ends", () => {
    git("ada", "init", "-q", "-b", "main");
    git("ada", "config", "core.autocrlf", "true");
    put(TALK, "a\r\nb\r\n");
    git("ada", "add", TALK);
    const said = initChannelRepo(channel(), { commit: true, author: AUTHOR }).warnings.join("\n");
    expect(said).toMatch(/taken off the index/);
    expect(said).not.toContain("cat-file");
  });

  describe("of a staged file that is not on the disk as it was, in the first commit", () => {
    const GENERAL = /^to see or bring back what was staged: git cat-file blob <id> > <a file you choose>, in the channel's folder, and soon.* a file that is not there/;
    const start = () => git("ada", "init", "-q", "-b", "main");
    /** The run, then the person's own commits; answers what it said. */
    const run = () => {
      const { warnings } = initChannelRepo(channel(), { commit: true, author: AUTHOR });
      git("ada", "commit", "-q", "--allow-empty", "-m", "plain");
      git("ada", "add", "-A");
      git("ada", "commit", "-q", "--allow-empty", "-m", "all");
      expect(git("ada", "log", "--all", "--format=", "--name-only", "-z").split("\0").filter((one) => localPlaceOf(one.trim()))).toEqual([]);
      return warnings;
    };
    const idOf = (content: string | Buffer) => execFileSync("git", ["-C", channel(), "hash-object", "--no-filters", "--stdin"], { input: content, encoding: "utf-8" }).trim();
    const bytesOf = (id: string) => execFileSync("git", ["-C", channel(), "cat-file", "blob", id]);

    it("is off the index too: its name and its id are said, a line each, and no command has a name in it", () => {
      start();
      const only = Buffer.from([0, 255, 10, 13, 10, 65]);
      for (const [path, content] of [[TALK, only], ["series/a b's/.locks/$x", "x"], ["series/one/.locks/empty", ""], ["series/one/.locks/run", "run"]] as const) put(path, content);
      chmodSync(join(channel(), "series/one/.locks/run"), 0o755);
      symlinkSync("elsewhere", join(channel(), "series/one/.locks/link"));
      git("ada", "add", "-A");
      rmSync(join(channel(), "series"), { recursive: true });
      const said = run();
      expect(said).toEqual([
        `taken off the index, which had the only copy, as the disk has none:\n  series/a b's/.locks/$x: ${idOf("x")}\n  series/one/.locks/empty: ${idOf("")} (an empty file)\n  series/one/.locks/link: ${idOf("elsewhere")} (a link: where it led)\n` +
          `  series/one/.locks/run: ${idOf("run")} (a program)\n  ${TALK}: ${idOf(only)}`,
        expect.stringMatching(GENERAL)]);
      expect(bytesOf(idOf(only)).equals(only)).toBe(true);
    });

    it("behind a folder that is a link, it says so, and never that it was the only copy: a newer file there is as it was", () => {
      start();
      put(TALK, "as staged");
      git("ada", "add", "-A");
      const [folder, elsewhere] = [join(channel(), TALK, ".."), join(root, "another-disk")];
      renameSync(folder, elsewhere);
      symlinkSync(elsewhere, folder);
      writeFileSync(join(elsewhere, "agent-session.jsonl"), "newer");
      const said = run();
      expect(said.join("\n")).not.toMatch(/only copy|on the disk as/);
      expect(said).toContain(`taken off the index, and not compared with the disk:\n  ${TALK}: ${idOf("as staged")} (series/one/episodes/two/journal is a link to a folder)`);
      expect(readFileSync(join(elsewhere, "agent-session.jsonl"), "utf-8")).toBe("newer");
    });

    it("behind a link that leads nowhere, or to a file, it says that", () => {
      start();
      put(TALK, "as staged");
      put("scenes/one/.locks/a", "x");
      git("ada", "add", "-A");
      rmSync(join(channel(), TALK, ".."), { recursive: true });
      symlinkSync("nowhere", join(channel(), TALK, ".."));
      rmSync(join(channel(), "scenes/one/.locks"), { recursive: true });
      symlinkSync("../../channel.json", join(channel(), "scenes/one/.locks"));
      const said = run().join("\n");
      expect(said).toContain("(series/one/episodes/two/journal is a link to nothing)");
      expect(said).toContain("(scenes/one/.locks is a link to what is no folder)");
    });

    it.each([
      ["a folder is there now", (at: string) => { mkdirSync(at); }],
      ["what is there now is no file", (at: string) => { execFileSync("mkfifo", [at]); }],
    ])("where %s, it says that", (what, make) => {
      start();
      put(TALK, "as staged");
      git("ada", "add", "-A");
      rmSync(join(channel(), TALK));
      make(join(channel(), TALK));
      expect(run()).toContain(`taken off the index, and not compared with the disk:\n  ${TALK}: ${idOf("as staged")} (${what})`);
    });

    it("a submodule there is off the index, and said to have nothing to bring back", () => {
      start();
      git("ada", "update-index", "--add", "--cacheinfo", `160000,${"1".repeat(40)},series/one/.making/y`);
      expect(run()).toEqual(["taken off the index, and not compared with the disk:\n  series/one/.making/y: a submodule's entry, of which git has nothing to bring back"]);
      expect(git("ada", "status", "--porcelain")).toBe("");
    });

    it("no byte of a name that a terminal could take for more is said as it is, and two names are told apart", () => {
      start();
      const at = (...name: number[]) => Buffer.concat([Buffer.from(join(channel(), "series/one/.locks/")), Buffer.from(name)]);
      mkdirSync(join(channel(), "series/one/.locks"), { recursive: true });
      const names = [at(0x61, 0xff), at(0x61, 0xfe), at(0x1b, 0x5b, 0x41, 0x0a, 0x62), at(0xc2, 0x9b, 0x7f), Buffer.from(join(channel(), "series/one/.locks/\\xff é"))];
      names.forEach((name, i) => writeFileSync(name, `${i}`));
      git("ada", "add", "-A");
      for (const name of names) rmSync(name);
      const [said = ""] = run();
      expect(said).not.toMatch(/[\0-\x09\x0b-\x1f\x7f-\x9f\uFFFD]/);
      expect(said.split("\n").slice(1).sort()).toEqual([
        `  series/one/.locks/\\x1b[A\\x0ab: ${idOf("2")}`, `  series/one/.locks/\\\\xff é: ${idOf("4")}`, `  series/one/.locks/\\u009b\\x7f: ${idOf("3")}`, `  series/one/.locks/a\\xfe: ${idOf("1")}`, `  series/one/.locks/a\\xff: ${idOf("0")}`].sort());
    });

    it("in a new repository whose ids are SHA-256 too", () => {
      git("ada", "init", "-q", "-b", "main", "--object-format=sha256");
      put(TALK, "x");
      git("ada", "add", "-A");
      expect(run()).toEqual([expect.stringMatching(/^taken off the index, as it stays on this machine/)]);
    });
  });

  it("no sentence has a raw byte of a name: what is staged, what a rule lets in, what a dry run lists", () => {
    const odd = "\u001b[31m\u0085.lock";
    before();
    put(`series/one/.locks/${odd}`, "x");
    put("series/one/.gitignore", `!.locks/\n`);
    put(`scenes/one/artifacts/${odd}.json`, "x");
    put("scenes/one/.gitignore", "artifacts/\n");
    const raw = /[\0-\x09\x0b-\x1f\x7f-\x9f]/;
    const let_ = initChannelRepo(channel()).warnings.join("\n");
    git("ada", "add", "-Af");
    const staged = initChannelRepo(channel()).warnings.join("\n");
    git("ada", "commit", "-qm", "all");
    const dry = untrackLocal(channel(), { author: AUTHOR });
    for (const said of [let_, staged, dry.said, dry.files.join("\n")]) expect(said).not.toMatch(raw);
    for (const said of [let_, staged, dry.files.join("\n")]) expect(said).toContain("\\x1b[31m\\u0085.lock");
  });

  it.each([[false], [true]])("a .gitignore staged before the first commit is in it with the rules (after a commit of nothing: %s)", (empty) => {
    git("ada", "init", "-q", "-b", "main");
    if (empty) git("ada", "commit", "-q", "--allow-empty", "-m", "init");
    put(".gitignore", "a/\n");
    git("ada", "add", "-A");
    expect(initChannelRepo(channel(), { commit: true, author: AUTHOR }).uncommitted).toEqual([]);
    expect(git("ada", "show", "HEAD:.gitignore")).toBe(readFileSync(join(channel(), ".gitignore"), "utf-8"));
    expect(git("ada", "status", "--porcelain")).toBe("");
  });

  it("a conversation staged on a commit that is there is said, with a way off the index that works when it changed since", () => {
    initChannelRepo(channel(), { commit: true, author: AUTHOR });
    put(TALK, "said");
    git("ada", "add", "-f", TALK);
    put(TALK, "said later");
    const { warnings } = initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect(warnings).toEqual([expect.stringMatching(/The next commit you make has it.*git reset -- <file>/)]);
    git("ada", "reset", "-q", "--", TALK);
    expect(initChannelRepo(channel()).warnings).toEqual([]);
    expect(readFileSync(join(channel(), TALK), "utf-8")).toBe("said later");
  });

  it("the first commit has none of them, staged before or let back in by a rule of a folder; and each such rule is said", () => {
    git("ada", "init", "-q", "-b", "main");
    const talk = "series/one/episodes/two/journal/agent-session.jsonl";
    for (const path of [talk, "series/one/.locks/a", "series/one/journal/events.jsonl"]) put(path, "x");
    put("series/one/.gitignore", "!.locks/\n!agent-session.jsonl\n");
    git("ada", "add", talk);
    const made = initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect(tracked().sort()).toEqual([".gitattributes", ".gitignore", "channel.json", "media.lock.jsonl", "series/one/.gitignore", "series/one/journal/events.jsonl"]);
    expect(git("ada", "diff", "--cached", "--name-status").trim()).toBe("");
    expect(made.warnings).toEqual([expect.stringMatching(/^taken off the index/), expect.stringMatching(/^a rule of yours in series\/one\/\.gitignore lets back in what stays on this machine: \.locks\/, journal\/agent-session\.jsonl\. A git add takes it/)]);
    expect(git("ada", "log", "--all", "--format=", "--name-only")).not.toContain("agent-session");
  });

  it.each([["*.jsonl", "journal/events.jsonl"], ["journal/", "journal/events.jsonl"], ["artifacts/", "artifacts/cut.json"], ["/scenes/one/artifacts/", "artifacts/cut.json"]])("says of a rule of the person's that leaves out the work: %s", (rule, path) => {
    for (const each of ["journal/events.jsonl", "artifacts/cut.json", "artifacts/edit.1a.bak.json"]) put(`scenes/one/${each}`, "x");
    put(".gitignore", `${rule}\n`);
    const { warnings } = initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect(warnings.at(-1)).toBe(`a rule of yours leaves out of git what the channel is shared for: scenes/one/${path}. Whoever pulls it does not get it`);
  });

  it("says nothing of work that is only not committed yet", () => {
    put("scenes/one/journal/events.jsonl", "x");
    expect(initChannelRepo(channel()).warnings).toEqual([]);
  });

  it("says it of the kinds a rule leaves out, before there is a file of them", () => {
    put(".gitignore", "artifacts/\n");
    expect(initChannelRepo(channel()).warnings).toEqual([expect.stringMatching(/shared for: .*artifacts\/cut\.json, artifacts\/cut-record\.json\. Whoever/)]);
  });

  it("finds the rules it has in a .gitignore with Windows' line ends", () => {
    initChannelRepo(channel());
    const crlf = readFileSync(join(channel(), ".gitignore"), "utf-8").replaceAll("\n", "\r\n");
    put(".gitignore", crlf);
    expect(initChannelRepo(channel()).added).toEqual([]);
    expect(readFileSync(join(channel(), ".gitignore"), "utf-8")).toBe(crlf);
  });

  it("asks of every folder that has rules, and says each that lets something back in, or a file one does by its own path", () => {
    put("scenes/one/.gitignore", "!.requests/\n");
    put("scenes/one/shots/two/.gitignore", "!.making/\n");
    put("series/.gitignore", "notes/\n");
    put("series/one/.gitignore", "!/episodes/two/.locks/\n");
    put("series/one/episodes/two/.locks/a", "x");
    expect(initChannelRepo(channel()).warnings).toEqual([
      expect.stringMatching(/^a rule of yours in scenes\/one\/\.gitignore lets back in what stays on this machine: \.requests\/\./),
      expect.stringMatching(/^a rule of yours in scenes\/one\/shots\/two\/\.gitignore lets back in what stays on this machine: \.making\/, \.requests\/\./),
      expect.stringMatching(/^a rule of yours lets back in files that stay on this machine: series\/one\/episodes\/two\/\.locks\/a\./),
    ]);
  });

  it("says once of a file git has already that it has it, and not that a rule lets it in", () => {
    before();
    put("series/one/.gitignore", "!/episodes/two/.locks/\n");
    expect(initChannelRepo(channel()).warnings).toEqual([expect.stringMatching(/^git has 4 files/)]);
  });

  it("the lock names no media of those places, nor asks for any that an older one names", () => {
    put("scenes/one/.cut/pieces/a.mp4", "a piece");
    put("scenes/one/output/sections/a.mp4", "a section");
    initChannelRepo(channel());
    expect([...readMediaLock(channel()).keys()]).toEqual(["scenes/one/output/sections/a.mp4"]);
    const lock = join(channel(), "media.lock.jsonl");
    writeFileSync(lock, `${readFileSync(lock, "utf-8")}${JSON.stringify({ path: "scenes/one/.cut/pieces/gone.mp4", hash: `sha256:${"0".repeat(64)}`, size: 1 })}\n`);
    expect(checkMedia(channel())).toMatchObject({ ok: true, missing: [] });
    expect(writeMediaLock(channel())).toMatchObject({ files: 1, absent: 0 });
  });
});

/** A channel whose git has what stays on a machine, of an episode and a shot, as one made before had. */
const LOCAL = ["series/one/episodes/two/.revisions/spec.json/1", "series/one/episodes/two/.locks/a.lock", "scenes/one/shots/two/.cut/history/1.json", "scenes/one/shots/two/journal/agent-session.jsonl"];
function before(): void {
  for (const path of [...LOCAL, "series/one/episodes/two/journal/events.jsonl"]) put(path, `${path}\n`);
  git("ada", "init", "-q", "-b", "main");
  git("ada", "add", "-A");
  git("ada", "commit", "-qm", "before");
}

describe("vpr channel init --untrack-local", () => {
  it("without word that everyone is told, writes nothing: it says what would leave git, and what a colleague loses", () => {
    before();
    const all = () => readdirSync(channel(), { recursive: true }).length;
    const [files, head] = [all(), git("ada", "rev-parse", "HEAD")];
    const dry = untrackLocal(channel(), { author: AUTHOR });
    expect([dry.commit, dry.files.sort(), dry.places]).toEqual([null, [...LOCAL].sort(), { ".revisions/": 1, ".locks/": 1, ".cut/": 1, "journal/agent-session.jsonl": 1 }]);
    expect(dry.said).toMatch(/Nothing was written\. Everyone who has this channel must run vpr channel init <channel> --untrack-local --everyone-told in their own copy BEFORE they pull that\. Whoever pulls first loses those files from their disk/);
    expect([all(), git("ada", "rev-parse", "HEAD"), git("ada", "status", "--porcelain")]).toEqual([files, head, ""]);
  });

  it("takes them out in one commit of that and the rules, says it before, and touches none on the disk nor what is staged", () => {
    before();
    put("draft.md", "a draft");
    git("ada", "add", "draft.md");
    put("channel.json", "changed\n");
    const told: string[] = [];
    const done = untrackLocal(channel(), { everyoneTold: true, author: AUTHOR, telling: (message) => { told.push(message); expect(git("ada", "rev-list", "--count", "HEAD").trim()).toBe("1"); } });
    expect(told).toEqual([expect.stringMatching(/BEFORE they pull/)]);
    expect(done.warnings).toEqual([]);
    expect(git("ada", "show", "--name-status", "--format=%s", "HEAD").trim().split("\n").filter(Boolean).sort()).toEqual([
      ...LOCAL.map((path) => `D\t${path}`), "A\t.gitignore", "What stays on one machine leaves git: run `vpr channel init <channel> --untrack-local --everyone-told` before pulling this"].sort());
    for (const path of LOCAL) expect(readFileSync(join(channel(), path), "utf-8")).toBe(`${path}\n`);
    expect(git("ada", "status", "--porcelain").trimEnd().split("\n").sort()).toEqual([" M channel.json", "A  draft.md"]);
    expect(untrackLocal(channel(), { everyoneTold: true, author: AUTHOR })).toMatchObject({ commit: null, files: [], said: "git has nothing of what stays on this machine" });
    // the rest of what init writes comes with it, as in any channel
    expect(initChannelRepo(channel(), { commit: true, author: AUTHOR }).uncommitted).toEqual([]);
  });

  it("refuses while one of them is staged, and names it", () => {
    before();
    put("scenes/one/.locks/b.lock", "b");
    git("ada", "add", "-A");
    const status = git("ada", "status", "--porcelain");
    expect(() => untrackLocal(channel(), { everyoneTold: true, author: AUTHOR })).toThrow(/^staged, and of what stays on one machine: scenes\/one\/\.locks\/b\.lock\. Nothing was written/);
    expect(git("ada", "status", "--porcelain")).toBe(status);
  });

  it("leaves a .gitignore the person changed to them, and says so", () => {
    before();
    put(".gitignore", "theirs\n");
    const done = untrackLocal(channel(), { everyoneTold: true, author: AUTHOR });
    expect(done.commit).not.toBeNull();
    expect(tracked()).not.toContain(".gitignore");
    expect(done.warnings).toEqual([expect.stringMatching(/^\.gitignore has changes of yours, on the disk or staged, and is not in this commit/)]);
  });

  it.each([
    ["a link in .git", () => { rmSync(join(channel(), ".git", "info"), { recursive: true, force: true }); symlinkSync(join(root, "home"), join(channel(), ".git", "info")); }, /\.git\/info is a link/],
    ["another repository in it", () => { git("ada", "init", "-q", join(channel(), "kits", "own")); }, /kits\/own is a repository of its own/],
    ["objects kept elsewhere", () => { writeFileSync(join(channel(), ".git", "objects", "info", "alternates"), `${join(root, "home")}\n`); }, /alternates says/],
    ["a .gitignore that is a link", () => { symlinkSync("channel.json", join(channel(), ".gitignore")); }, /\.gitignore is a link/],
    ["another git at work", () => { writeFileSync(join(channel(), ".git", "index.lock"), ""); }, /index\.lock is there/],
  ])("refuses where the engine runs no git: %s", (_, plant, says) => {
    before();
    plant();
    expect(() => untrackLocal(channel(), { everyoneTold: true, author: AUTHOR })).toThrow(says);
    expect(readFileSync(join(channel(), ".git", "HEAD"), "utf-8")).toContain("refs/heads/main");
    for (const path of LOCAL) expect(existsSync(join(channel(), path))).toBe(true);
  });

  it("the check of the media says it, before the next pull; and that it did not look, where git is not run", () => {
    expect(localTracked(channel())).toBeNull();
    before();
    expect(localTracked(channel())).toMatchObject({ places: { ".revisions/": 1 }, said: expect.stringMatching(/run vpr channel init <channel> --untrack-local before your next pull, which may take them from your disk/) });
    expect(initChannelRepo(channel()).warnings).toEqual([expect.stringMatching(/^git has 4 files .* of what stays on one machine/)]);
    writeFileSync(join(channel(), ".git", "objects", "info", "alternates"), `${join(root, "home")}\n`);
    expect(localTracked(channel())).toEqual({ notLooked: expect.stringMatching(/alternates says/) });
    untrack();
    expect(localTracked(channel())).toEqual({ places: {}, said: null });
  });
  const untrack = (who = "ada") => {
    rmSync(join(channel(who), ".git", "objects", "info", "alternates"), { force: true });
    return untrackLocal(channel(who), { everyoneTold: true, author: AUTHOR });
  };

  /** Ada's channel, and a colleague's copy of it with work of their own in the places that stay. */
  function shared(who: string): void {
    before();
    execFileSync("git", ["clone", "-q", "--bare", "--no-local", channel(), join(root, "hub")]);
    git("ada", "remote", "add", "origin", join(root, "hub"));
    mkdirSync(join(root, who));
    execFileSync("git", ["clone", "-q", "--no-local", join(root, "hub"), channel(who)]);
    put("series/one/episodes/two/.revisions/spec.json/2", "their own", who);
  }
  const publish = () => { untrack(); git("ada", "push", "-q", "origin", "HEAD:main"); };

  it("says, before it commits, that this disk loses them too at an older commit, and that they are to be copied first", () => {
    before();
    const says = /ON YOUR OWN DISK TOO: git deletes and overwrites these files without asking when you check out a commit or a branch from before this and come back, when you revert that commit, and when you merge or pull a branch that changed one of them.* copy them out of the channel first/;
    expect(untrackLocal(channel(), { author: AUTHOR }).said).toMatch(says);
    const told: string[] = [];
    untrackLocal(channel(), { everyoneTold: true, author: AUTHOR, telling: (message) => told.push(message) });
    expect(told.join()).toMatch(says);
  });

  it("THE LIMIT: at a commit from before and back, git takes them from this disk", () => {
    before();
    untrack();
    put(LOCAL[0] ?? "", "newer");
    git("ada", "checkout", "-q", "HEAD~1");
    git("ada", "checkout", "-q", "main");
    expect(LOCAL.filter((path) => existsSync(join(channel(), path)))).toEqual([]);
  });

  /** Two branches that changed one file each its own way: ada is on main. */
  const sides = () => {
    git("ada", "checkout", "-q", "-b", "side", "HEAD");
    put("channel.json", "side\n"); git("ada", "commit", "-qam", "side");
    git("ada", "checkout", "-q", "main");
    put("channel.json", "main\n"); git("ada", "commit", "-qam", "main");
  };
  it("clears the lock a run of the engine's own left that ended, though there is nothing more to take out; another's is said", () => {
    before();
    untrack();
    const ended = spawnSync(process.execPath, ["-e", ""]).pid;
    const [work, lock] = [join(channel(), ".git", `sergio-${ended}-aaaaaa`), join(channel(), ".git", "index.lock")];
    mkdirSync(work);
    writeFileSync(join(work, "lock"), "");
    linkSync(join(work, "lock"), lock);
    expect(untrackLocal(channel(), { author: AUTHOR }).warnings).toEqual([expect.stringMatching(/index\.lock is there/)]);
    expect(existsSync(lock)).toBe(true); // a dry run writes nothing
    expect(untrackLocal(channel(), { everyoneTold: true, author: AUTHOR }).warnings).toEqual([]);
    expect([existsSync(lock), existsSync(work)]).toEqual([false, false]);
    writeFileSync(lock, "");
    expect(untrackLocal(channel(), { everyoneTold: true, author: AUTHOR }).warnings).toEqual([expect.stringMatching(/index\.lock is there: another git is at work.*When no git is at work there, take that file away/)]);
    expect(existsSync(lock)).toBe(true);
  });

  it("the dry run says of a lock where there are files to take out, too", () => {
    before();
    writeFileSync(join(channel(), ".git", "index.lock"), "");
    const dry = untrackLocal(channel(), { author: AUTHOR });
    expect([dry.files.length, dry.warnings]).toEqual([LOCAL.length, [expect.stringMatching(/index\.lock is there/)]]);
  });

  it("THE LIMIT: a revert of that commit puts older content over newer", () => {
    before();
    untrack();
    put(LOCAL[0] ?? "", "newer");
    git("ada", "revert", "--no-edit", "HEAD");
    expect(readFileSync(join(channel(), LOCAL[0] ?? ""), "utf-8")).toBe(`${LOCAL[0]}\n`);
  });

  it("THE LIMIT: and so does a merge of a branch that changed one of them", () => {
    before();
    git("ada", "checkout", "-q", "-b", "side");
    put(LOCAL[0] ?? "", "side");
    git("ada", "commit", "-qam", "side");
    git("ada", "checkout", "-q", "main");
    untrack();
    put(LOCAL[0] ?? "", "newer");
    expect(() => git("ada", "merge", "--no-edit", "side")).toThrow();
    expect(readFileSync(join(channel(), LOCAL[0] ?? ""), "utf-8")).toBe("side");
  });

  it.each([
    ["no branch checked out", () => git("ada", "checkout", "-q", "--detach"), /^no branch is checked out.*to switch to one from before/],
    ["a rebase", () => {
      git("ada", "checkout", "-q", "-b", "side", "HEAD");
      put("channel.json", "side\n"); git("ada", "commit", "-qam", "side");
      git("ada", "checkout", "-q", "main");
      put("channel.json", "main\n"); git("ada", "commit", "-qam", "main");
      expect(() => git("ada", "rebase", "side")).toThrow();
    }, /^a rebase is under way, and to abort it/],
    ["a merge", () => {
      git("ada", "checkout", "-q", "-b", "side", "HEAD");
      put(LOCAL[0] ?? "", "side\n"); git("ada", "commit", "-qam", "side");
      git("ada", "checkout", "-q", "main");
      put(LOCAL[0] ?? "", "main\n"); git("ada", "commit", "-qam", "main");
      expect(() => git("ada", "merge", "side")).toThrow();
    }, /^a merge is under way, and to abort it/],
    ["a cherry-pick", () => { sides(); expect(() => git("ada", "cherry-pick", "side")).toThrow(); }, /^a cherry-pick is under way, and to abort it/],
    ["a revert", () => {
      put("channel.json", "one\n"); git("ada", "commit", "-qam", "one");
      put("channel.json", "two\n"); git("ada", "commit", "-qam", "two");
      expect(() => git("ada", "revert", "--no-edit", "HEAD~1")).toThrow();
    }, /^a revert is under way, and to abort it/],
    ["a bisect", () => { git("ada", "bisect", "start"); }, /^a bisect is under way, and each step of it/],
    ["mail being applied", () => {
      sides();
      const patch = join(root, "side.patch");
      writeFileSync(patch, git("ada", "format-patch", "-1", "--stdout", "side"));
      expect(() => git("ada", "am", patch)).toThrow();
    }, /^a git am is under way, and to abort it/],
  ])("refuses with %s, and nothing is written", (_, make, says) => {
    before();
    make();
    const at = () => [git("ada", "rev-parse", "HEAD"), git("ada", "status", "--porcelain"), existsSync(join(channel(), ".gitignore")), ...LOCAL.map((path) => readFileSync(join(channel(), path), "utf-8"))];
    const was = at();
    for (const everyoneTold of [true, false]) expect(() => untrackLocal(channel(), { everyoneTold, author: AUTHOR })).toThrow(says);
    expect(at()).toEqual(was);
  });

  it("a file that did not merge is named once", () => {
    before();
    put(LOCAL[0] ?? "", "stashed\n");
    git("ada", "stash", "-q");
    put(LOCAL[0] ?? "", "main\n");
    git("ada", "commit", "-qam", "main");
    expect(() => git("ada", "stash", "pop")).toThrow();
    expect(() => untrackLocal(channel(), { author: AUTHOR })).toThrow(new RegExp(`^staged, and of what stays on one machine: ${LOCAL[0]?.replaceAll(".", "\\.")}\\. Nothing`));
  });

  it("with no name git could say made it, neither it nor init --commit writes a thing", () => {
    const nobody = /tell me who you are|useConfigOnly|no email was given|empty ident/i;
    writeFileSync(join(root, "nobody"), "[user]\n\tuseConfigOnly = true\n");
    vi.stubEnv("GIT_CONFIG_GLOBAL", join(root, "nobody"));
    expect(() => initChannelRepo(channel(), { commit: true })).toThrow(nobody);
    expect(readdirSync(channel())).toEqual(["channel.json"]);
    before();
    expect(() => untrackLocal(channel(), { everyoneTold: true })).toThrow(nobody);
    expect([existsSync(join(channel(), ".gitignore")), git("ada", "rev-list", "--count", "HEAD").trim()]).toEqual([false, "1"]);
  });

  it("leaves a .gitignore the person staged as they staged it", () => {
    before();
    put(".gitignore", "a/\n");
    git("ada", "add", ".gitignore");
    git("ada", "commit", "-qm", "rules");
    put(".gitignore", "a/\nb/\n");
    git("ada", "add", ".gitignore");
    put(".gitignore", "a/\n");
    const done = untrackLocal(channel(), { everyoneTold: true, author: AUTHOR });
    expect(git("ada", "show", ":.gitignore")).toBe("a/\nb/\n");
    expect(git("ada", "show", "HEAD:.gitignore")).toBe("a/\n");
    expect(done.warnings).toEqual([expect.stringMatching(/^\.gitignore has changes of yours, on the disk or staged/)]);
    const again = initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect(again.uncommitted).toEqual([".gitignore"]);
    expect(git("ada", "show", ":.gitignore")).toBe("a/\nb/\n");
  });

  it("knows its own rules whatever the line ends git writes, and commits them in git's", () => {
    before();
    put(".gitignore", "a/\nb/\n");
    git("ada", "add", ".gitignore");
    git("ada", "commit", "-qm", "rules");
    git("ada", "config", "core.autocrlf", "true");
    rmSync(join(channel(), ".gitignore"));
    git("ada", "checkout", "-q", "--", ".gitignore");
    expect(readFileSync(join(channel(), ".gitignore"), "utf-8")).toBe("a/\r\nb/\r\n");
    const done = untrackLocal(channel(), { everyoneTold: true, author: AUTHOR });
    expect(done.warnings).toEqual([]);
    expect(readFileSync(join(channel(), ".gitignore"), "utf-8").replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
    expect(git("ada", "show", "HEAD:.gitignore")).not.toContain("\r");
    expect(git("ada", "show", "HEAD:.gitignore")).toBe(readFileSync(join(channel(), ".gitignore"), "utf-8").replaceAll("\r\n", "\n"));
    expect(git("ada", "status", "--porcelain")).toBe("");
    const again = initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect([again.added, again.uncommitted]).toEqual([[], []]);
  });

  it("THE LIMIT: two copies with a .gitignore each of their own do not merge by themselves, and lose nothing", () => {
    shared("bea");
    put(".gitignore", "ada/\n");
    git("ada", "add", ".gitignore");
    git("ada", "commit", "-qm", "ada's");
    put(".gitignore", "bea/\n", "bea");
    git("bea", "add", ".gitignore");
    git("bea", "commit", "-qm", "bea's");
    publish();
    untrack("bea");
    expect(() => git("bea", "pull", "-q", "--no-edit")).toThrow();
    expect(git("bea", "status", "--porcelain")).toBe("AA .gitignore\n");
    for (const path of LOCAL) expect(existsSync(join(channel("bea"), path)), path).toBe(true);
  });

  it("a colleague who runs it before they pull keeps every file, and the pull merges clean", () => {
    shared("bea");
    publish();
    untrack("bea");
    git("bea", "pull", "-q", "--no-edit");
    for (const path of [...LOCAL, "series/one/episodes/two/.revisions/spec.json/2"]) expect(existsSync(join(channel("bea"), path)), path).toBe(true);
    expect(git("bea", "status", "--porcelain")).toBe("");
    expect(tracked("bea").filter((path) => localPlaceOf(path))).toEqual([]);
  });

  it("THE LIMIT: from a colleague who pulls first, git takes the files that were shared", () => {
    shared("cleo");
    publish();
    git("cleo", "pull", "-q", "--no-edit");
    expect(LOCAL.filter((path) => existsSync(join(channel("cleo"), path)))).toEqual([]);
    expect(existsSync(join(channel("cleo"), "series/one/episodes/two/.revisions/spec.json/2"))).toBe(true);
    // the commit before has them: one is brought back, and stays out of git
    git("cleo", "restore", "--source=HEAD~1", "--", LOCAL[0] ?? "");
    expect(existsSync(join(channel("cleo"), LOCAL[0] ?? ""))).toBe(true);
    expect(git("cleo", "status", "--porcelain")).toBe("");
  });

  it("THE LIMIT: a colleague who changed one of them cannot pull before they run it, and can after", () => {
    shared("dora");
    publish();
    put(LOCAL[0] ?? "", "changed", "dora");
    expect(() => git("dora", "pull", "-q", "--no-edit")).toThrow(/would be overwritten/);
    untrack("dora");
    git("dora", "pull", "-q", "--no-edit");
    expect(readFileSync(join(channel("dora"), LOCAL[0] ?? ""), "utf-8")).toBe("changed");
  });
});

it.each([["a series", "series/one"], ["a shot", "scenes/one/shots/two"]])("a still a provider gave stays a reference only in a colleague's copy, though its record is gone: of %s", (_, level) => {
  const still = Buffer.from("a provider's frame");
  const record = JSON.stringify({
    apiVersion: "studio.video/v1alpha1", kind: "ReferencePicture", id: "ferry", use: "reference-only", useSetBy: "engine",
    file: { path: "references/ferry.jpg", hash: `sha256:${createHash("sha256").update(still).digest("hex")}`, bytes: still.length, mime: "image/jpeg", width: 10, height: 10 },
    from: { kind: "film", title: "A made-up film", provider: "made-up", itemId: "1", pageUrl: "https://example.org/1" }, addedAt: "2026-01-10T10:00:00Z", addedBy: "agent",
  });
  if (level.startsWith("scenes")) put("film.yaml", "title: Sample\n");
  put(`${level}/.revisions/${referenceRecordPath("ferry")}/2026-01-10T10-00-00-000Z-0123456789ab`, record);
  put(`${level}/.revisions/settings.yaml/1`, "x");
  initChannelRepo(channel(), { commit: true, author: AUTHOR });
  mkdirSync(join(root, "bea"));
  execFileSync("git", ["clone", "-q", "--no-local", channel(), channel("bea")]);
  put("assets/copy.jpg", still, "bea");
  expect(referenceLook(join(root, "bea"), "sample").refusal(join(channel("bea"), "assets/copy.jpg"))).toMatch(/a frame of «A made-up film»/);
  expect(existsSync(join(channel("bea"), level, ".revisions", "settings.yaml"))).toBe(false);
});
