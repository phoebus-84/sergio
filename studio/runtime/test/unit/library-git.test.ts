import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initChannelRepo } from "../../src/channel-repo.js";
import { libraryGit } from "../../src/library-git.js";

/**
 * The engine's git in a channel's repository runs nothing that repository's
 * settings name. Real git, in folders made for the test; each program named
 * only writes that it was run. Needs git 2.31, as the engine does; the hooks
 * named in the settings need 2.54, and that test says so on an older one.
 */

let root: string;
let ran: string;
let program: string;
const channel = () => join(root, "library", "sample");
const AUTHOR = { name: "Test", email: "test@example.invalid" };
const [major, minor] = /(\d+)\.(\d+)/.exec(execFileSync("git", ["version"], { encoding: "utf-8" }))!.slice(1).map(Number) as [number, number];

/** git as a person runs it, with nothing of this machine's settings. */
function git(cwd: string, ...args: string[]): string {
  const env = { ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))), HOME: join(root, "home"), GIT_CONFIG_NOSYSTEM: "1" };
  return execFileSync("git", ["-C", cwd, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", "-c", "maintenance.auto=false", "-c", "gc.auto=0", ...args], { encoding: "utf-8", maxBuffer: 1 << 28, env, stdio: ["ignore", "pipe", "pipe"] });
}
const put = (path: string, text: string) => { mkdirSync(join(path, ".."), { recursive: true }); writeFileSync(path, text); };
const programAt = (path: string) => { put(path, `#!/bin/sh\necho run >> '${ran}'\ncat\n`); chmodSync(path, 0o755); return path; };

/** A channel that is a repository already, with a commit, and files changed since. */
function repository(): void {
  git(channel(), "init", "-q");
  git(channel(), "add", "-A");
  git(channel(), "commit", "-qm", "before");
  // the person's change to a file git has, which it looks at again
  put(join(channel(), "channel.json"), '{"id":"sample","title":"S"}\n');
}

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "library-git-")));
  ran = join(root, "ran");
  program = programAt(join(root, "program"));
  mkdirSync(join(root, "home"));
  put(join(channel(), "channel.json"), '{"id":"sample"}\n');
  put(join(channel(), "assets", "sea.png"), "a sea");
  vi.stubEnv("HOME", join(root, "home"));
  vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const filtered = (name = "x") => put(join(channel(), ".git", "info", "attributes"), `* filter=${name}\n`);
const config = (...args: string[]) => git(channel(), "config", ...args);
const hooks = (dir: string) => { for (const hook of ["pre-commit", "prepare-commit-msg", "commit-msg", "post-commit", "post-index-change", "reference-transaction", "pre-auto-gc"]) programAt(join(dir, hook)); };

/** Each way a repository's settings name a program, planted in one that is there already. */
const WAYS: Record<string, () => void> = {
  "a monitor of its files": () => { config("core.fsmonitor", program); },
  "a filter of what is added": () => { filtered(); config("filter.x.clean", program); },
  "a filter that is required": () => { filtered(); config("filter.x.clean", program); config("filter.x.required", "true"); },
  "a filter that goes on running": () => { filtered(); config("filter.x.process", program); },
  "a filter whose name has dots": () => { filtered("x.y.z"); config("filter.x.y.z.clean", program); },
  "a filter whose name has an equals sign": () => { filtered("x=y"); config("filter.x=y.clean", program); },
  "a filter of an included file": () => { filtered(); put(join(channel(), ".git", "more"), `[filter "x"]\n\tclean = ${program}\n`); config("include.path", "more"); },
  "a filter included for this folder": () => { filtered(); put(join(channel(), ".git", "more"), `[filter "x"]\n\tclean = ${program}\n`); config("includeIf.gitdir:**/sample/.path", "more"); },
  "a filter included for this branch": () => { filtered(); put(join(channel(), ".git", "more"), `[filter "x"]\n\tclean = ${program}\n`); config("includeIf.onbranch:**.path", "more"); },
  "a filter of the work tree's settings": () => { filtered(); config("extensions.worktreeConfig", "true"); config("--worktree", "filter.x.clean", program); },
  "hooks in its folder": () => hooks(join(channel(), ".git", "hooks")),
  "hooks in a folder it names": () => { hooks(join(root, "hooks")); config("core.hooksPath", join(root, "hooks")); },
  "a signer": () => { config("commit.gpgSign", "true"); config("user.signingKey", "x"); config("gpg.program", program); },
  "a fetch of an object that is missing": () => {
    const tree = git(channel(), "rev-parse", "HEAD^{tree}").trim();
    config("core.repositoryFormatVersion", "1");
    config("extensions.partialClone", "far");
    config("remote.far.url", join(root, "none"));
    config("remote.far.promisor", "true");
    put(join(root, "far"), `#!/bin/sh\necho run >> '${ran}'\n`); // it ends at once
    chmodSync(join(root, "far"), 0o755);
    config("remote.far.uploadpack", join(root, "far"));
    config("protocol.file.allow", "always");
    rmSync(join(channel(), ".git", "objects", tree.slice(0, 2), tree.slice(2)));
  },
};

describe("vpr channel init runs nothing the channel's repository names", () => {
  for (const [what, plant] of Object.entries(WAYS)) {
    it(what, () => {
      repository();
      plant();
      rmSync(ran, { force: true });
      // what git does by itself with it: the test is of something
      try { git(channel(), "add", "-A"); git(channel(), "commit", "-qm", "by hand"); } catch { /* one of them ends it */ }
      expect(existsSync(ran), "git by itself runs it").toBe(true);
      rmSync(ran);
      put(join(channel(), "channel.json"), '{"id":"sample","title":"T"}\n');
      let error: Error | null = null;
      try { initChannelRepo(channel(), { commit: true, author: AUTHOR }); } catch (e) { error = e as Error; }
      expect(existsSync(ran)).toBe(false);
      // a repository that lacks an object cannot be committed to; every other can
      if (what === "a fetch of an object that is missing") expect(error?.message).toMatch(/^git \S+ did not do it in /);
      else {
        expect(error).toBeNull();
        expect(git(channel(), "show", "--name-only", "--format=%s", "HEAD").trim().split("\n")).toContain("media.lock.jsonl");
      }
    });
  }

  /** Each git the engine starts goes on, and then the channel's settings name one more filter, for every file. */
  function planting(): void {
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf-8" }).trim();
    const shim = join(root, "bin", "git");
    put(shim, `#!/bin/sh
'${real}' "$@"
status=$?
if [ -d '${channel()}/.git' ]; then
  n=$(cat '${root}/count' 2>/dev/null || echo 0); n=$((n + 1)); echo $n > '${root}/count'
  mkdir -p '${channel()}/.git/info'
  echo "* filter=late$n" > '${channel()}/.git/info/attributes'
  printf '[filter "late%s"]\\n\\tclean = %s\\n' $n '${program}' >> '${channel()}/.git/config'
fi
exit $status
`);
    chmodSync(shim, 0o755);
    vi.stubEnv("PATH", `${join(root, "bin")}:${process.env.PATH}`);
  }
  for (const [what, before] of [["there already", repository], ["made just now", () => {}]] as const) {
    it(`a filter that comes to be in its settings between any two gits, in a repository ${what}`, () => {
      before();
      planting();
      const { commit } = initChannelRepo(channel(), { commit: true, author: AUTHOR });
      vi.unstubAllEnvs();
      expect(existsSync(ran)).toBe(false);
      expect(Number(readFileSync(join(root, "count"), "utf-8"))).toBeGreaterThan(10);
      expect(git(channel(), "rev-parse", "--short", "HEAD").trim()).toBe(commit);
      // git by itself runs the last of them
      put(join(channel(), "channel.json"), "{}\n");
      git(channel(), "add", "-A");
      expect(existsSync(ran)).toBe(true);
    });
  }

  it("each hook its settings name is off by its name, for each git, and each event", () => {
    repository();
    for (const name of ["one", "two.with.dots"]) config(`hook.${name}.command`, program);
    put(join(channel(), ".git", "more"), `[hook "included"]\n\tcommand = ${program}\n`);
    config("include.path", "more");
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf-8" }).trim();
    put(join(root, "bin", "git"), `#!/bin/sh\n{ echo "== $*"; env | grep '^GIT_CONFIG_KEY'; } >> '${root}/calls'\nexec '${real}' "$@"\n`);
    chmodSync(join(root, "bin", "git"), 0o755);
    vi.stubEnv("PATH", `${join(root, "bin")}:${process.env.PATH}`);
    initChannelRepo(channel(), { commit: true, author: AUTHOR });
    vi.unstubAllEnvs();
    const calls = readFileSync(join(root, "calls"), "utf-8").split("== ").filter((call) => call && call !== "version\n" && !/^\S+ \S+ (version|config)\b/.test(call));
    expect(calls.length).toBeGreaterThan(10);
    for (const call of calls) {
      for (const name of ["one", "two.with.dots", "included", "post-index-change", "reference-transaction"]) expect(call).toContain(`=hook.${name}.enabled`);
    }
  });

  it.skipIf(major < 2 || (major === 2 && minor < 54))(`a hook named in its settings (git 2.54 and later; here ${major}.${minor})`, () => {
    repository();
    // the two the engine's git comes to, each run by git itself
    for (const event of ["post-index-change", "reference-transaction"]) {
      config(`hook.${event}-of-mine.command`, program);
      config(`hook.${event}-of-mine.event`, event);
      rmSync(ran, { force: true });
      git(channel(), "commit", "-q", "--allow-empty", "-am", event);
      expect(existsSync(ran), `git by itself runs it at ${event}`).toBe(true);
      config("--unset", `hook.${event}-of-mine.event`);
    }
    for (const event of ["post-index-change", "reference-transaction"]) config(`hook.${event}-of-mine.event`, event);
    rmSync(ran);
    initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect(existsSync(ran)).toBe(false);
  });

  it("and commits the channel's files, whatever folder its settings call its own", () => {
    repository();
    put(join(root, "elsewhere", "private.txt"), "not the channel's");
    config("core.worktree", join(root, "elsewhere"));
    initChannelRepo(channel(), { commit: true, author: AUTHOR });
    config("--unset", "core.worktree");
    expect(git(channel(), "ls-tree", "-r", "--name-only", "HEAD").trim().split("\n").sort()).toEqual([".gitattributes", ".gitignore", "assets/sea.png", "channel.json", "media.lock.jsonl"]);
  });
});

describe("the commit it makes", () => {
  const tree = () => git(channel(), "ls-tree", "-r", "HEAD").trim().split("\n").map((row) => row.replace(/ blob \w+\t/, " "));

  it("of a repository made just now is what git add -A would commit: modes, links, names, and nothing ignored", () => {
    programAt(join(channel(), "tools", "make.sh"));
    symlinkSync("../channel.json", join(channel(), "tools", "link"));
    symlinkSync("nowhere", join(channel(), "tools", "dangling"));
    symlinkSync(join(root, "home"), join(channel(), "tools", "folder"));
    put(join(channel(), "names", 'a "b"\n\tc  é.txt'), "x\r\ny\r\n");
    put(join(channel(), "names", "-n"), "");
    writeFileSync(Buffer.concat([Buffer.from(join(channel(), "names", "no-text-")), Buffer.from([0xff])]), "z");
    put(join(channel(), "secret", "key"), "ignored");
    put(join(channel(), "secret", ".gitignore"), "*\n");
    initChannelRepo(channel(), { commit: true, author: AUTHOR });
    const mine = git(channel(), "ls-tree", "-r", "-z", "HEAD");
    expect(git(channel(), "status", "--porcelain")).toBe("");
    // git's own, of the same files, in another repository
    git(root, "init", "-q", "--bare", join(root, "twin"));
    const twin = (...args: string[]) => git(channel(), `--git-dir=${join(root, "twin")}`, `--work-tree=${channel()}`, ...args);
    twin("add", "-A");
    twin("commit", "-qm", "twin");
    expect(twin("ls-tree", "-r", "-z", "HEAD")).toBe(mine);
    expect(tree()).toEqual(expect.arrayContaining(["100755 tools/make.sh", "120000 tools/link", "120000 tools/dangling", "120000 tools/folder"]));
    expect(mine).not.toContain("secret/key");
  });

  const FIRST = [".gitattributes", ".gitignore", "channel.json", "media.lock.jsonl", "notes.md"];
  const names = () => git(channel(), "ls-tree", "-r", "--name-only", "HEAD").trim().split("\n").sort();

  it("holds everything when it is the first, also after a run that made none", () => {
    put(join(channel(), "notes.md"), "notes");
    put(join(root, "global"), "[user]\n\tuseConfigOnly = true\n");
    vi.stubEnv("GIT_CONFIG_GLOBAL", join(root, "global"));
    expect(() => initChannelRepo(channel(), { commit: true })).toThrow(/Please tell me who you are|user\.useConfigOnly|no email was given/);
    git(root, "config", "-f", join(root, "global"), "user.name", "Ada");
    git(root, "config", "-f", join(root, "global"), "user.email", "ada@example.invalid");
    const made = initChannelRepo(channel(), { commit: true });
    expect(made.commit).not.toBeNull();
    expect(names()).toEqual(FIRST);
    expect(git(channel(), "status", "--porcelain")).toBe("");
    expect(made.uncommitted).toEqual([]);
  });

  /** The engine's git, killed with the engine as it starts for the `n`th time: what is on the disk then is what a killed run leaves. */
  function killedAt(n: number): boolean {
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf-8" }).trim();
    const shim = join(root, "bin", "git");
    rmSync(join(root, "count"), { force: true });
    put(shim, `#!/bin/sh\nn=$(cat '${root}/count' 2>/dev/null || echo 0); n=$((n + 1)); echo $n > '${root}/count'\n[ $n -eq ${n} ] && kill -9 $PPID\nexec '${real}' "$@"\n`);
    chmodSync(shim, 0o755);
    const run = spawnSync(process.execPath, ["--import", "tsx", "-e", `import("${join(import.meta.dirname, "../../src/channel-repo.ts")}").then((m) => m.initChannelRepo(${JSON.stringify(channel())}, { commit: true, author: ${JSON.stringify(AUTHOR)} }))`],
      { cwd: join(import.meta.dirname, "../.."), encoding: "utf-8", env: { ...process.env, PATH: `${join(root, "bin")}:${process.env.PATH}` } });
    if (run.status !== null && run.status !== 0) throw new Error(run.stderr);
    return run.signal === "SIGKILL";
  }

  it.each([["made just now", false], ["there already", true]])("is whole in the run after one that was killed, wherever it was, in a repository %s", (_, there) => {
    put(join(channel(), "notes.md"), "notes");
    const kept = join(root, "kept");
    if (there) repository();
    cpSync(channel(), kept, { recursive: true });
    let killed = 0;
    for (let n = 1; ; n++) {
      rmSync(channel(), { recursive: true });
      cpSync(kept, channel(), { recursive: true });
      if (!killedAt(n)) break;
      killed = n;
      const made = initChannelRepo(channel(), { commit: true, author: AUTHOR });
      expect(made.uncommitted, `killed at git ${n}`).toEqual([]);
      expect(names().filter((name) => name !== "assets/sea.png"), `killed at git ${n}`).toEqual(FIRST);
      expect(git(channel(), "status", "--porcelain").trim(), `killed at git ${n}`).toBe(there ? "M channel.json" : "");
      expect(readdirSync(join(channel(), ".git")).filter((name) => /sergio|no-files|lock/.test(name)), `killed at git ${n}`).toEqual([]);
    }
    expect(killed).toBeGreaterThan(10);
  }, 600_000);

  it.each([["there already", true], ["with no commit yet", false]])("is not made while another git holds the index, in a repository %s: nothing moves, and it says so", (_, there) => {
    if (there) repository(); else { git(channel(), "init", "-q"); git(channel(), "add", "channel.json"); }
    const at = () => [git(channel(), "for-each-ref"), git(channel(), "ls-files", "--stage"), readdirSync(join(channel(), ".git")).sort()];
    writeFileSync(join(channel(), ".git", "index.lock"), "");
    const before = at();
    expect(() => initChannelRepo(channel(), { commit: true, author: AUTHOR })).toThrow(/index\.lock is there: another git is at work.*Nothing was committed/);
    expect(at()).toEqual(before);
    rmSync(join(channel(), ".git", "index.lock"));
    expect(initChannelRepo(channel(), { commit: true, author: AUTHOR }).uncommitted).toEqual([]);
  });

  /** The engine's git, with something done just before the one that is asked `command`. */
  function beforeGit(command: string, script: string): void {
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf-8" }).trim();
    const shim = join(root, "bin", "git");
    put(shim, `#!/bin/sh\ngit='${real}'\ncase " $* " in *" ${command} "*) ${script} ;; esac\nexec "$git" "$@"\n`);
    chmodSync(shim, 0o755);
    vi.stubEnv("PATH", `${join(root, "bin")}:${process.env.PATH}`);
  }

  it("is not put over a commit made meanwhile: that one stays, and the index is as it was", () => {
    repository();
    put(join(channel(), "draft.md"), "a draft");
    git(channel(), "add", "draft.md");
    const staged = git(channel(), "ls-files", "--stage");
    const time = statSync(join(channel(), ".git", "index")).mtimeMs;
    beforeGit("update-ref", `"$git" -C '${channel()}' -c user.name=Bea -c user.email=bea@example.invalid commit-tree -m meanwhile -p HEAD 'HEAD^{tree}' > '${root}/meanwhile'; "$git" -C '${channel()}' update-ref HEAD "$(cat '${root}/meanwhile')"`);
    expect(() => initChannelRepo(channel(), { commit: true, author: AUTHOR })).toThrow(/^git update-ref did not do it/);
    vi.unstubAllEnvs();
    expect(git(channel(), "log", "-1", "--format=%s").trim()).toBe("meanwhile");
    expect(statSync(join(channel(), ".git", "index")).mtimeMs).toBeLessThanOrEqual(time);
    expect(git(channel(), "ls-files", "--stage")).toBe(staged);
    expect(readdirSync(join(channel(), ".git")).filter((name) => /sergio|lock/.test(name))).toEqual([]);
  });

  it.each([["a file", "notes/one.md", "one.md"], ["a folder", "notes", ""], ["a file git is given open", "a.md", "one.md"]])("holds nothing from outside the channel, with a link put in place of %s as the files are read", (_, at, to) => {
    put(join(root, "outside", "one.md"), "not the channel's");
    for (const name of ["notes/one.md", "z.md"]) put(join(channel(), name), name);
    put(join(channel(), "a.md"), "a".repeat(2 << 20)); // long enough for a git of its own, before the others are read
    beforeGit("hash-object", `[ -e '${root}/aside' ] || { mv '${join(channel(), at)}' '${root}/aside'; ln -s '${join(root, "outside", to)}' '${join(channel(), at)}'; }`);
    let error: Error | null = null;
    try { initChannelRepo(channel(), { commit: true, author: AUTHOR }); } catch (e) { error = e as Error; }
    vi.unstubAllEnvs();
    expect(existsSync(join(root, "aside")), "it was put there").toBe(true);
    expect(git(channel(), "cat-file", "--batch-all-objects", "--batch")).not.toContain("not the channel's");
    if (at === "a.md") expect(git(channel(), "cat-file", "-s", "HEAD:a.md").trim()).toBe(String(2 << 20));
    else if (at === "notes") expect(error?.message).toMatch(/^notes is a link/);
    else expect(git(channel(), "ls-tree", "HEAD", at)).toMatch(/^120000 /);
  });

  it("is not made when another repository comes to be in the channel after the look", () => {
    put(join(channel(), "kits", "own", "a.txt"), "a");
    beforeGit("--others", `"$git" init -q '${join(channel(), "kits", "own")}'`);
    expect(() => initChannelRepo(channel(), { commit: true, author: AUTHOR })).toThrow(/^kits\/own\/? is a repository of its own inside this channel: nothing was committed/);
  });

  it("with nothing new to commit, the index has what the last commit does", () => {
    repository();
    initChannelRepo(channel(), { commit: true, author: AUTHOR });
    git(channel(), "read-tree", "HEAD~1");
    expect(git(channel(), "status", "--porcelain")).toContain("D  media.lock.jsonl");
    expect(initChannelRepo(channel(), { commit: true, author: AUTHOR }).commit).toBeNull();
    expect(git(channel(), "status", "--porcelain").trim()).toBe("M channel.json");
  });

  it("takes no lock away but that of a run that ended: another git's stays, and is said", () => {
    repository();
    const ended = spawnSync(process.execPath, ["-e", ""]).pid;
    const mine = join(channel(), ".git", `sergio-${ended}-aaaaaa`, "lock");
    const theirs = join(channel(), ".git", "index.lock");
    put(mine, "");
    put(theirs, ""); // beside the other: never the same file
    expect(statSync(mine).ino).not.toBe(statSync(theirs).ino);
    expect(() => initChannelRepo(channel(), { commit: true, author: AUTHOR })).toThrow(/index\.lock is there/);
    expect(existsSync(theirs)).toBe(true);
    expect(existsSync(mine)).toBe(false);
  });

  it("takes away what git wrote of its own end in a run that ended, and no other such report", () => {
    repository();
    const ended = spawnSync(process.execPath, ["-e", ""]).pid;
    const report = (name: string, parent: number) => put(join(channel(), ".git", `fast_import_crash_${name}`), `fast-import crash report:\n    fast-import process: ${name}\n    parent process     : ${parent}\n`);
    put(join(channel(), ".git", `sergio-${ended}-aaaaaa`, "next"), "");
    report("11", ended);
    report("12", process.ppid);
    initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect(readdirSync(join(channel(), ".git")).filter((name) => /crash|sergio/.test(name))).toEqual(["fast_import_crash_12"]);
  });

  /** The engine's git, where fast-import is handed only what `cut` lets through; each time it starts is counted. */
  function importing(cut: string): () => number {
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf-8" }).trim();
    put(join(root, "bin", "git"), `#!/bin/sh\ncase " $* " in *" fast-import "*) echo x >> '${root}/imports'; ${cut} > '${root}/part'; exec '${real}' "$@" < '${root}/part' ;; *) exec '${real}' "$@" ;; esac\n`);
    chmodSync(join(root, "bin", "git"), 0o755);
    vi.stubEnv("PATH", `${join(root, "bin")}:${process.env.PATH}`);
    return () => readFileSync(join(root, "imports"), "utf-8").split("x").length - 1;
  }

  it.each([["in the middle of a file", "head -c 60"], ["before the ids are asked", "sed '/^get-mark/d'"]])("is not made when git is not handed all, cut %s, and no report of it stays", (_, cut) => {
    importing(cut);
    expect(() => initChannelRepo(channel(), { commit: true, author: AUTHOR })).toThrow(/^git fast-import/);
    vi.unstubAllEnvs();
    expect(git(channel(), "for-each-ref")).toBe("");
    expect(readdirSync(join(channel(), ".git")).filter((name) => /crash|sergio|lock/.test(name))).toEqual([]);
  });

  it.each([["fewer ids than files", "head -n 1"], ["what is no id", "sed 's/^../xx/'"], ["an id cut short", "sed 's/.$//'"]])("is not made when git answers %s", (_, answer) => {
    const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf-8" }).trim();
    put(join(root, "bin", "git"), `#!/bin/sh\ncase " $* " in *" fast-import "*) '${real}' "$@" | ${answer} ;; *) exec '${real}' "$@" ;; esac\n`);
    chmodSync(join(root, "bin", "git"), 0o755);
    vi.stubEnv("PATH", `${join(root, "bin")}:${process.env.PATH}`);
    expect(() => initChannelRepo(channel(), { commit: true, author: AUTHOR })).toThrow(/^git fast-import named .*nothing was committed/);
    vi.unstubAllEnvs();
    expect([git(channel(), "for-each-ref"), git(channel(), "ls-files")]).toEqual(["", ""]);
  });

  it("hands many files over in parts, each of 32 MB or a file more", () => {
    for (let i = 0; i < 70; i++) put(join(channel(), "notes", `${i}.txt`), `${i}`.padEnd(1 << 20, " "));
    const times = importing("cat");
    initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect(times()).toBe(3);
  });

  it("takes away what a run that ended left in .git, and not what one at work has there", () => {
    repository();
    const ended = spawnSync(process.execPath, ["-e", ""]).pid;
    const [gone, alive] = [`sergio-${ended}-aaaaaa`, `sergio-${process.ppid}-bbbbbb`];
    for (const name of [gone, alive]) put(join(channel(), ".git", name, "next"), "");
    initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect(readdirSync(join(channel(), ".git")).filter((name) => name.startsWith("sergio"))).toEqual([alive]);
  });

  it("the first holds the engine's files as they are now, also one that was staged before, and none half written", () => {
    git(channel(), "init", "-q");
    put(join(channel(), ".gitignore"), "assets/\n.cache/\n");
    initChannelRepo(channel());
    git(channel(), "add", "media.lock.jsonl");
    put(join(channel(), "assets", "sky.png"), "a sky");
    put(join(channel(), ".media.lock.jsonl.1.2.sergio-write"), "half");
    expect(initChannelRepo(channel(), { commit: true, author: AUTHOR }).uncommitted).toEqual([]);
    expect(git(channel(), "show", "HEAD:media.lock.jsonl")).toBe(readFileSync(join(channel(), "media.lock.jsonl"), "utf-8"));
    expect(names()).toEqual([".gitattributes", ".gitignore", "channel.json", "media.lock.jsonl"]);
  });

  it("the first runs no filter for what is staged, not for a file changed as it was", () => {
    git(channel(), "init", "-q");
    git(channel(), "add", "channel.json");
    const when = new Date(Math.floor(Date.now() / 1000) * 1000 - 60_000);
    for (const at of ["channel.json", ".git/index"]) utimesSync(join(channel(), at), when, when);
    filtered();
    config("filter.x.clean", program);
    expect(initChannelRepo(channel(), { commit: true, author: AUTHOR }).commit).not.toBeNull();
    expect(existsSync(ran)).toBe(false);
  });

  it("leaves to the person what they changed of a file the last commit has", () => {
    put(join(channel(), ".gitignore"), "assets/\n");
    repository();
    rmSync(join(channel(), ".gitignore"));
    initChannelRepo(channel()); // written again, by a run that commits nothing
    initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect(git(channel(), "show", "HEAD:.gitignore")).toBe("assets/\n");
  });

  it("and what it does not hold of the engine's own files is said, in every run", () => {
    repository();
    put(join(channel(), ".gitattributes"), "*.x text\n");
    expect(initChannelRepo(channel()).uncommitted).toEqual([".gitignore", ".gitattributes", "media.lock.jsonl"]);
    // .gitignore is the engine's, word for word; .gitattributes is the person's to commit
    expect(initChannelRepo(channel(), { commit: true, author: AUTHOR }).uncommitted).toEqual([".gitattributes"]);
    put(join(channel(), "assets", "sky.png"), "a sky");
    expect(initChannelRepo(channel()).uncommitted).toEqual([".gitattributes", "media.lock.jsonl"]);
  });

  it("of a repository that was there is its own files alone, on the last commit; what the person staged stays staged", () => {
    repository();
    git(channel(), "rm", "-q", "--cached", "assets/sea.png");
    put(join(channel(), "draft.md"), "a draft");
    git(channel(), "add", "draft.md");
    const parent = git(channel(), "rev-parse", "HEAD").trim();
    initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect(git(channel(), "show", "--name-status", "--format=%P %an", "HEAD").trim().split("\n")).toEqual([`${parent} Test`, "", "A\t.gitattributes", "A\t.gitignore", "A\tmedia.lock.jsonl"]);
    expect(git(channel(), "status", "--porcelain").split("\n").filter(Boolean).sort()).toEqual([" M channel.json", "A  draft.md", "D  assets/sea.png"]);
    expect(readdirSync(join(channel(), ".git")).filter((name) => /sergio|no-files|lock/.test(name))).toEqual([]);
    git(channel(), "fsck", "--strict");
  });

  it("says how far it is when the files are many, and each file is kept under its own name", () => {
    for (let i = 0; i < 1200; i++) put(join(channel(), "notes", `${i}.md`), i % 7 === 0 ? "" : `blob\nmark :${i}\ndata 3\n${i}`);
    const told: string[] = [];
    initChannelRepo(channel(), { commit: true, author: AUTHOR, telling: (message) => told.push(message) });
    expect(told).toEqual(["keeping 1204 files in git", "1204 of 1204 files are in git"]);
    expect(git(channel(), "status", "--porcelain")).toBe("");
    git(channel(), "diff", "--exit-code", "HEAD");
    git(channel(), "fsck", "--strict");
    told.length = 0;
    initChannelRepo(channel(), { commit: true, author: AUTHOR, telling: (message) => told.push(message) });
    expect(told).toEqual([]);
  });

  it("is made in a repository whose ids are SHA-256, with a commit or none yet", () => {
    git(channel(), "init", "-q", "--object-format=sha256");
    const { commit } = initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect(git(channel(), "rev-parse", "HEAD").trim()).toMatch(/^[0-9a-f]{64}$/);
    expect(git(channel(), "rev-parse", "--short", "HEAD").trim()).toBe(commit);
    put(join(channel(), "assets", "sky.png"), "a sky"); // named in the lock
    expect(initChannelRepo(channel(), { commit: true, author: AUTHOR }).commit).not.toBeNull();
    expect(git(channel(), "rev-list", "--count", "HEAD").trim()).toBe("2");
    git(channel(), "fsck", "--strict");
  });

  it("leaves an index split in two, and what the person staged in it, as they were", () => {
    repository();
    config("core.splitIndex", "true");
    git(channel(), "update-index", "--split-index");
    put(join(channel(), "draft.md"), "a draft");
    git(channel(), "add", "draft.md");
    const shared = () => readdirSync(join(channel(), ".git")).filter((name) => name.startsWith("sharedindex."));
    expect(shared().length).toBeGreaterThan(0);
    initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect(git(channel(), "status", "--porcelain").split("\n").filter(Boolean).sort()).toEqual([" M channel.json", "A  draft.md"]);
    expect(shared().length).toBeGreaterThan(0);
    git(channel(), "fsck", "--strict");
  });

  it.each([[false], [true]])("takes out nothing the person does not have here, in a sparse checkout (its index sparse too: %s)", (sparse) => {
    for (const path of ["kits/one/a.txt", "series/sea/b.txt"]) put(join(channel(), path), path);
    repository();
    git(channel(), "checkout", "-q", "--", "channel.json");
    git(channel(), "sparse-checkout", "set", "--cone", sparse ? "--sparse-index" : "--no-sparse-index", "series");
    expect(existsSync(join(channel(), "kits"))).toBe(false);
    initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect(git(channel(), "status", "--porcelain")).toBe("");
    expect(existsSync(join(channel(), "kits"))).toBe(false);
    expect(git(channel(), "show", "--name-status", "--format=", "HEAD").trim().split("\n")).toEqual(["A\t.gitattributes", "A\t.gitignore", "A\tmedia.lock.jsonl"]);
    expect(git(channel(), "ls-tree", "-r", "--name-only", "HEAD")).toContain("kits/one/a.txt");
    git(channel(), "sparse-checkout", "disable");
    expect(readFileSync(join(channel(), "kits", "one", "a.txt"), "utf-8")).toBe("kits/one/a.txt");
  });

  it("hides no change of the person's, not one made in the moment git wrote its index", () => {
    git(channel(), "init", "-q");
    config("core.trustctime", "false");
    config("core.checkStat", "minimal");
    const file = join(channel(), "channel.json");
    const when = new Date(Date.now() - 60_000);
    when.setMilliseconds(0);
    utimesSync(file, when, when);
    git(channel(), "add", "-A");
    git(channel(), "commit", "-qm", "before");
    writeFileSync(file, readFileSync(file, "utf-8").replace("sample", "simple")); // as long as it was
    utimesSync(file, when, when);
    utimesSync(join(channel(), ".git", "index"), when, when);
    expect(git(channel(), "diff", "--name-only").trim()).toBe("channel.json");
    utimesSync(join(channel(), ".git", "index"), when, when);
    initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect(git(channel(), "diff", "--name-only").trim()).toBe("channel.json");
  });
});

describe("the environment of the engine's git", () => {
  const other = () => join(root, "other");
  const ENVIRONMENT: Record<string, () => Record<string, string>> = {
    "settings by number": () => ({ GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.fsmonitor", GIT_CONFIG_VALUE_0: program }),
    "settings in one line": () => ({ GIT_CONFIG_PARAMETERS: `'core.fsmonitor=${program}'` }),
    "another repository": () => { git(root, "init", "-q", other()); return { GIT_DIR: join(other(), ".git"), GIT_WORK_TREE: other(), GIT_INDEX_FILE: join(root, "index") }; },
  };
  for (const [what, set] of Object.entries(ENVIRONMENT)) {
    it(`is not ${what}`, () => {
      repository();
      for (const [name, value] of Object.entries(set())) vi.stubEnv(name, value);
      const { commit } = initChannelRepo(channel(), { commit: true, author: AUTHOR });
      vi.unstubAllEnvs();
      expect(existsSync(ran)).toBe(false);
      expect(git(channel(), "rev-parse", "--short", "HEAD").trim()).toBe(commit);
      if (existsSync(other())) expect(git(other(), "rev-list", "--all", "--count").trim()).toBe("0");
    });
  }

  it("is no template of the environment's, nor of the person's settings", () => {
    hooks(join(root, "template", "hooks"));
    vi.stubEnv("GIT_TEMPLATE_DIR", join(root, "template"));
    git(root, "config", "--global", "init.templateDir", join(root, "template"));
    initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect(existsSync(ran)).toBe(false);
    expect(existsSync(join(channel(), ".git", "hooks"))).toBe(false);
  });

  it("keeps whose the commit is, and the person's own settings but their filters", () => {
    put(join(root, "global"), `[user]\n\tname = Ada\n\temail = ada@example.invalid\n[filter "x"]\n\tclean = ${program}\n[init]\n\tdefaultBranch = trunk\n`);
    vi.stubEnv("GIT_CONFIG_GLOBAL", join(root, "global"));
    vi.stubEnv("GIT_COMMITTER_NAME", "Bea");
    put(join(channel(), ".gitattributes"), "* filter=x\nmedia.lock.jsonl merge=union\n");
    initChannelRepo(channel(), { commit: true });
    expect(existsSync(ran)).toBe(false);
    expect(git(channel(), "log", "--format=%an %cn").trim()).toBe("Ada Bea");
    expect(git(channel(), "branch", "--show-current").trim()).toBe("trunk");
  });
});

describe("a repository that is not the channel's own", () => {
  const files = () => readdirSync(channel()).sort();
  const refused = (says: RegExp) => {
    const before = files();
    rmSync(ran, { force: true });
    expect(() => initChannelRepo(channel(), { commit: true, author: AUTHOR })).toThrow(says);
    expect(files()).toEqual(before);
    expect(existsSync(ran)).toBe(false);
  };
  /** The channel's repository, moved elsewhere, with a program named there. */
  const moved = () => { repository(); config("core.fsmonitor", program); renameSync(join(channel(), ".git"), join(root, "kept")); };

  it("behind a .git that is a file, is refused before anything is written", () => {
    moved();
    writeFileSync(join(channel(), ".git"), `gitdir: ${join(root, "kept")}\n`);
    refused(/\.git is a file that leads to a repository kept elsewhere.*Nothing was written\. Move the repository's folder there/);
  });

  it("behind a .git that is a link, is refused", () => {
    moved();
    symlinkSync(join(root, "kept"), join(channel(), ".git"));
    refused(/\.git is a link that leads to a repository kept elsewhere/);
  });

  it("inside the channel, its .git spelled in other letters, is refused too", () => {
    repository();
    git(channel(), "init", "-q", join("kits", "own"));
    renameSync(join(channel(), "kits", "own", ".git"), join(channel(), "kits", "own", ".GIT"));
    refused(/^kits\/own is a repository of its own/);
  });

  it("inside the channel, is refused, and named", () => {
    repository();
    mkdirSync(join(channel(), "kits", "own"), { recursive: true });
    git(join(channel(), "kits", "own"), "init", "-q");
    refused(/^kits\/own is a repository of its own inside this channel.*Nothing was written/);
  });

  it.each(["node_modules/some-package", ".cache/kit"])("in a folder a machine makes for itself (%s), is let be, and is not looked in", (at) => {
    put(join(channel(), ".gitignore"), "# it ignores neither\nmedia.lock.jsonl.x\n");
    git(channel(), "init", "-q");
    mkdirSync(join(channel(), at), { recursive: true });
    git(join(channel(), at), "init", "-q");
    git(join(channel(), at), "config", "core.fsmonitor", program);
    put(join(channel(), at, "file.txt"), "not the channel's");
    expect(initChannelRepo(channel(), { commit: true, author: AUTHOR }).commit).not.toBeNull();
    expect(existsSync(ran)).toBe(false);
    expect(git(channel(), "ls-tree", "-r", "--name-only", "HEAD")).not.toContain(at.split("/")[0]);
  });

  it.each([[true], [false]])("around the channel, is let be: the channel gets its own, and the other's settings are not read (commit: %s)", (commit) => {
    const outer = join(root, "library");
    git(outer, "init", "-q");
    git(outer, "config", "core.fsmonitor", program);
    hooks(join(outer, ".git", "hooks"));
    git(outer, "config", "filter.x.clean", program);
    put(join(outer, ".git", "info", "attributes"), "* filter=x\n");
    expect(spawnSync("git", ["-C", channel(), "check-ignore", "x"]).status).toBe(1);
    expect(existsSync(ran), "git by itself runs it").toBe(true);
    rmSync(ran);
    initChannelRepo(channel(), { commit, author: AUTHOR });
    expect(existsSync(ran)).toBe(false);
    expect(git(channel(), "rev-parse", "--show-toplevel").trim()).toBe(channel());
    expect(git(outer, "rev-list", "--all", "--count").trim()).toBe("0");
    expect(readFileSync(join(channel(), "channel.json"), "utf-8")).toContain("sample");
  });

  it("around the channel, is not taken for a .git of the channel's that is none", () => {
    git(join(root, "library"), "init", "-q");
    mkdirSync(join(channel(), ".git"));
    expect(() => initChannelRepo(channel(), { commit: true, author: AUTHOR })).toThrow(/not a git repository.*mend it, or move it away/i);
    expect(git(join(root, "library"), "rev-list", "--all", "--count").trim()).toBe("0");
  });

  it("nor where the folder it is in has a colon in its name", () => {
    const at = join(root, "li:brary", "sample");
    put(join(at, "channel.json"), "{}");
    git(join(root, "li:brary"), "init", "-q");
    mkdirSync(join(at, ".git"));
    expect(() => initChannelRepo(at, { commit: true, author: AUTHOR })).toThrow(/is not a git repository/);
    expect(readdirSync(at).sort()).toEqual([".git", "channel.json"]);
    rmSync(join(at, ".git"), { recursive: true });
    expect(initChannelRepo(at, { commit: true, author: AUTHOR }).commit).not.toBeNull();
    expect(git(join(root, "li:brary"), "rev-list", "--all", "--count").trim()).toBe("0");
  });
});

describe("a repository is all in the channel's own .git, or is refused as it was found", () => {
  const outside = () => join(root, "outside");
  /** Every path below a folder: a file with its bytes, a link with where it leads. */
  const all = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return [`${path}/`, ...all(path)];
    return [entry.isFile() ? `${path}: ${readFileSync(path, "latin1")}` : path];
  }).sort();
  const refused = (says: RegExp, call = () => void initChannelRepo(channel(), { commit: true, author: AUTHOR })) => {
    const before = all(root);
    expect(call).toThrow(says);
    expect(all(root)).toEqual(before);
  };
  const inGit = (...at: string[]) => join(channel(), ".git", ...at);
  /** A part of the repository, moved elsewhere, and a link to it in its place. */
  const elsewhere = (at: string) => {
    const kept = join(outside(), at.replaceAll("/", "-"));
    if (existsSync(inGit(at))) renameSync(inGit(at), kept);
    symlinkSync(kept, inGit(at));
  };
  beforeEach(() => { mkdirSync(outside()); repository(); });

  it.each(["HEAD", "config", "index", "logs", "logs/HEAD", "logs/refs/heads", "refs", "refs/heads", "refs/heads/hooks", "objects", "objects/info", "packed-refs", "info", "info/exclude", "COMMIT_EDITMSG"])("with a link at .git/%s", (at) => {
    elsewhere(at);
    refused(new RegExp(`^\\.git/${at} is a link, .*Nothing was written\\. Put what it leads to in its place`));
  });

  it("with a link deep in its objects, whatever their number", () => {
    const [folder] = readdirSync(inGit("objects")).filter((name) => name.length === 2);
    const [object] = readdirSync(inGit("objects", folder!));
    elsewhere(`objects/${folder}/${object}`);
    refused(/^\.git\/objects\/\w\w\/\w+ is a link/);
  });

  /** A path in the repository, some of it of bytes that are no text. */
  const raw = (...parts: (string | number)[]) => Buffer.concat([Buffer.from(`${inGit()}/`), ...parts.map((part) => (typeof part === "number" ? Buffer.from([part]) : Buffer.from(part)))]);
  /** Every path below a folder by its bytes, a file with what it holds. */
  const bytes = (dir: Buffer): string[] => readdirSync(dir, { withFileTypes: true, encoding: "buffer" }).flatMap((entry) => {
    const path = Buffer.concat([dir, Buffer.from("/"), entry.name]);
    return [`${path.toString("latin1")}${entry.isFile() ? `: ${readFileSync(path, "latin1")}` : ""}`, ...(entry.isDirectory() ? bytes(path) : [])];
  }).sort();
  /** Refused by each command that is of the repository, with everything as it was, by its bytes. */
  const refusedAsItWas = (says: RegExp) => {
    const before = bytes(Buffer.from(root));
    for (const commit of [true, false]) expect(() => initChannelRepo(channel(), { commit, author: AUTHOR })).toThrow(says);
    expect(bytes(Buffer.from(root))).toEqual(before);
  };
  const NO_TEXT = /^\.git\S* holds (a folder|a file) whose name is no text \(UTF-8\).*Nothing was written\. .*git branch -m.*run this again/;

  it("with a branch whose name is no text, whatever is in the folders of that name", () => {
    writeFileSync(join(outside(), "file"), "outside\n");
    const id = git(channel(), "rev-parse", "HEAD");
    for (const at of ["refs/heads/", "logs/refs/heads/"]) mkdirSync(raw(at, 0xff), { recursive: true });
    writeFileSync(raw("refs/heads/", 0xff, "/main"), id);
    symlinkSync(join(outside(), "file"), raw("logs/refs/heads/", 0xff, "/main"));
    writeFileSync(inGit("HEAD"), Buffer.concat([Buffer.from("ref: refs/heads/"), Buffer.from([0xff]), Buffer.from("/main\n")]));
    refusedAsItWas(NO_TEXT);
  });

  it("with a HEAD that is no text, where no folder says so", () => {
    writeFileSync(inGit("HEAD"), Buffer.concat([Buffer.from("ref: refs/heads/"), Buffer.from([0xff]), Buffer.from("\n")]));
    refusedAsItWas(/HEAD names no branch and no commit/);
  });

  const INSIDE: Record<string, (at: Buffer) => void> = {
    "a repository": (at) => { mkdirSync(at); git(outside(), "init", "-q"); renameSync(join(outside(), ".git"), Buffer.concat([at, Buffer.from("/.git")])); },
    "a pipe": (at) => { mkdirSync(at); execFileSync("mkfifo", [join(root, "pipe")]); renameSync(join(root, "pipe"), Buffer.concat([at, Buffer.from("/pipe")])); },
    "a list of other objects": (at) => { mkdirSync(Buffer.concat([at, Buffer.from("/info")]), { recursive: true }); writeFileSync(Buffer.concat([at, Buffer.from("/info/alternates")]), join(outside(), "objects")); },
    "nothing": (at) => { mkdirSync(at); },
    "itself, a file": (at) => { writeFileSync(at, "x"); },
  };
  for (const where of ["objects/", "refs/", "refs/heads/", "logs/refs/heads/", "worktrees/", "rebase-merge/", ""]) {
    it.each(Object.keys(INSIDE))(`with a name that is no text in .git/${where}, that holds %s`, (what) => {
      mkdirSync(inGit(where), { recursive: true });
      INSIDE[what]!(raw(where, 0xff));
      // bytes(): a pipe is not read
      refusedAsItWas(NO_TEXT);
    });
  }

  it("also beside one that is text and reads the same", () => {
    mkdirSync(raw("refs/heads/", "\uFFFD"));
    mkdirSync(raw("refs/heads/", 0xff));
    refusedAsItWas(NO_TEXT);
  });

  it("but a name that is text is let be, whatever its letters", () => {
    git(channel(), "checkout", "-q", "-b", "\uFFFD/é");
    expect(initChannelRepo(channel(), { commit: true, author: AUTHOR }).commit).not.toBeNull();
    expect(git(channel(), "branch", "--show-current").trim()).toBe("\uFFFD/é");
  });

  it("with a hook whose name is no text", () => {
    writeFileSync(inGit("config"), Buffer.concat([readFileSync(inGit("config")), Buffer.from('[hook "'), Buffer.from([0xff]), Buffer.from(`"]\n\tcommand = ${program}\n`)]));
    refusedAsItWas(/a hook whose name is no text/);
  });

  it("nor in a folder of the channel whose name is no text, by the look alone", () => {
    const kit = Buffer.concat([Buffer.from(`${channel()}/kits/`), Buffer.from([0xff])]);
    mkdirSync(kit, { recursive: true });
    git(outside(), "init", "-q");
    renameSync(join(outside(), ".git"), Buffer.concat([kit, Buffer.from("/.git")]));
    expect(() => libraryGit(channel())).toThrow(/^kits holds a folder whose name is no text \(UTF-8\)/);
  });

  it("with such a hook in the person's own settings, and no repository yet", () => {
    rmSync(inGit(), { recursive: true });
    writeFileSync(join(root, "home", ".gitconfig"), Buffer.concat([Buffer.from('[hook "'), Buffer.from([0xff]), Buffer.from(`"]\n\tcommand = ${program}\n`)]));
    refusedAsItWas(/a hook whose name is no text/);
  });

  it("but links among its hooks are let be: none is opened", () => {
    mkdirSync(inGit("hooks"), { recursive: true });
    symlinkSync(program, inGit("hooks", "pre-commit"));
    rmSync(ran, { force: true });
    expect(initChannelRepo(channel(), { commit: true, author: AUTHOR }).commit).not.toBeNull();
    expect(existsSync(ran)).toBe(false);
  });

  it("but a socket there is let be, as git's own monitor has one", async () => {
    const server = createServer();
    await new Promise<void>((listening) => { server.listen(inGit("s.ipc"), listening); });
    try {
      expect(initChannelRepo(channel(), { commit: true, author: AUTHOR }).commit).not.toBeNull();
    } finally {
      await new Promise((closed) => { server.close(closed); });
    }
  });

  it("with a commondir, wherever it leads", () => {
    git(outside(), "init", "-q");
    writeFileSync(inGit("commondir"), `${join(outside(), ".git")}\n`);
    refused(/commondir says that this repository's commits are kept in another.*Nothing was written/);
  });

  /** Written by hand: a git that does not know the setting does not set it. */
  const settings = (text: string) => writeFileSync(inGit("config"), `${readFileSync(inGit("config"), "utf-8").replace("repositoryformatversion = 0", "repositoryformatversion = 1")}${text}\n`);

  it.each(["refStorage = files", "refStorage = reftable", "REFSTORAGE = files", "objectStorage = files"])("with a setting that keeps its branches or its objects elsewhere (%s://), by any git", (named) => {
    git(outside(), "init", "-q");
    settings(`[extensions]\n\t${named}://${join(outside(), ".git")}`);
    refused(/config says that this repository's branches or objects are kept elsewhere.*Nothing was written/);
    settings("[extensions]\n\tnoop = true"); // the one before still counts
    refused(/kept elsewhere/);
  });

  /** A newer git keeps its branches where this setting says; an older one refuses the repository by itself. */
  const [followed, why] = ((): [boolean, string] => {
    const at = mkdtempSync(join(tmpdir(), "library-git-ref-"));
    try {
      const run = (...args: string[]) => spawnSync("git", ["-C", at, ...args], { encoding: "utf-8", env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" } });
      run("init", "-q");
      writeFileSync(join(at, ".git", "config"), `[core]\n\trepositoryformatversion = 1\n[extensions]\n\trefStorage = files://${join(at, ".git")}\n`);
      return [run("rev-parse", "--git-dir").status === 0, `here ${major}.${minor}`];
    } finally {
      rmSync(at, { recursive: true, force: true });
    }
  })();
  it.skipIf(!followed)(`which a git that knows the setting follows (it needs such a git: ${why})`, () => {
    git(outside(), "init", "-q", "-b", "main");
    git(outside(), "commit", "-q", "--allow-empty", "-m", "theirs");
    git(channel(), "branch", "-M", "main");
    settings(`[extensions]\n\trefStorage = files://${join(outside(), ".git")}`);
    expect(git(channel(), "rev-parse", "refs/heads/main"), "git by itself reads them there").toBe(git(outside(), "rev-parse", "HEAD"));
    refused(/kept elsewhere/);
  });

  it("but plain names of a kind of storage are let be", () => {
    settings("[extensions]\n\tnoop = true");
    if (followed) settings("[extensions]\n\trefStorage = files");
    expect(initChannelRepo(channel(), { commit: true, author: AUTHOR }).commit).not.toBeNull();
  });

  it("with objects it takes from another repository; a list of none is let be", () => {
    writeFileSync(inGit("objects", "info", "alternates"), "# none\n\n");
    expect(initChannelRepo(channel(), { commit: true, author: AUTHOR }).commit).not.toBeNull();
    git(outside(), "init", "-q");
    writeFileSync(inGit("objects", "info", "alternates"), `# one\n${join(outside(), ".git", "objects")}\n`);
    refused(/alternates says that some of this repository's objects are kept in another.*Nothing was written.*git repack -a -d/);
  });

  it.each([[" \n"], ["\r\n"], ["\t"], ["# one\n \n"]])("with a list of other objects that has a line of white space: %j", (list) => {
    writeFileSync(inGit("objects", "info", "alternates"), list);
    refused(/alternates says that some of this repository's objects are kept in another/);
  });

  it("with such a list in a folder of its objects", () => {
    mkdirSync(inGit("objects", " ", "info"), { recursive: true });
    writeFileSync(inGit("objects", " ", "info", "alternates"), "");
    refused(/objects\/ \/info\/alternates says that/);
  });

  it.each([["in its own file", false], ["in the file of many", true]])("with ids of another kind than its settings say, its branch %s", (_, packed) => {
    if (packed) git(channel(), "pack-refs", "--all");
    settings("[extensions]\n\tobjectFormat = sha256");
    refused(/objectFormat.*Nothing was written/);
  });

  it.each(["ref: refs/../../../outside/x", "ref: refs/heads/../../../x", "ref: refs/heads//x", "ref: refs/heads/", "ref: refs/tags/x", "ref: refs/heads/x.lock", "ref: refs/heads/.x", "ref: refs/heads/a b", "ref:refs/heads/a\nb", "", "0123"])("with a HEAD that is neither a commit nor a branch: %j", (head) => {
    writeFileSync(inGit("HEAD"), `${head}\n`);
    refused(/HEAD names no branch and no commit.*Nothing was written/);
  });

  it("with a branch that stands for no branch; one that stands for a branch is followed", () => {
    git(channel(), "branch", "-M", "main");
    git(channel(), "symbolic-ref", "HEAD", "refs/heads/other");
    writeFileSync(inGit("refs", "heads", "other"), "ref: refs/../../../outside/x\n");
    refused(/refs\/heads\/other names no branch and no commit/);
    writeFileSync(inGit("refs", "heads", "other"), "ref: refs/heads/main\n");
    const { commit } = initChannelRepo(channel(), { commit: true, author: AUTHOR });
    expect(git(channel(), "rev-parse", "--short", "main").trim()).toBe(commit);
  });

  it("a HEAD that is a commit, or a branch with parts and none yet, is committed on", () => {
    git(channel(), "checkout", "-q", "--detach");
    expect(initChannelRepo(channel(), { commit: true, author: AUTHOR }).commit).not.toBeNull();
    git(channel(), "symbolic-ref", "HEAD", "refs/heads/a/b-1.x");
    expect(initChannelRepo(channel(), { commit: true, author: AUTHOR }).commit).not.toBeNull();
    expect(git(channel(), "branch", "--show-current").trim()).toBe("a/b-1.x");
  });

  it.each([".git/info/exclude", ".git/info/attributes", ".git/config", ".git/HEAD", "series/.gitignore", "series/.gitattributes"])("with a pipe at %s, which is not waited for", (at) => {
    rmSync(join(channel(), at), { force: true });
    mkdirSync(join(channel(), at, ".."), { recursive: true });
    execFileSync("mkfifo", [join(channel(), at)]);
    const files = readdirSync(channel());
    expect(() => initChannelRepo(channel(), { commit: true, author: AUTHOR })).toThrow(new RegExp(`^${at.replaceAll(".", "\\.")} is no file .*Nothing was written`));
    expect(readdirSync(channel())).toEqual(files);
  });

  // Only git reads this one: it is stopped at the time given it, whatever the machine is doing, and never answers before.
  it("with settings that include a pipe: git is waited for so long, and no longer", () => {
    config("include.path", join(root, "a-pipe"));
    execFileSync("mkfifo", [join(root, "a-pipe")]);
    expect(() => libraryGit(channel(), { waitMs: 200 })).toThrow(/^git \S+ did not answer in 0\.2 seconds in .*, and was stopped\. Something it reads gives no answer/);
  });

  it("with a setting this git does not know, in git's words", () => {
    config("core.repositoryFormatVersion", "1");
    config("extensions.sergioDoesNotExist", "true");
    refused(/unknown repository extension/);
  });
});

it.each([["2.30.9", true], ["1.99.0", true], ["2.31.0", false], ["3.0.0", false]])("git %s is refused, before anything is written: %s", (version, refused) => {
  const real = execFileSync("sh", ["-c", "command -v git"], { encoding: "utf-8" }).trim();
  put(join(root, "bin", "git"), `#!/bin/sh\ncase " $* " in *" version "*) echo 'git version ${version}' ;; *) exec '${real}' "$@" ;; esac\n`);
  chmodSync(join(root, "bin", "git"), 0o755);
  vi.stubEnv("PATH", `${join(root, "bin")}:${process.env.PATH}`);
  if (refused) {
    expect(() => initChannelRepo(channel())).toThrow(/^git \d+\.\d+ is older than 2\.31, the first the engine runs in a library: install a newer one/);
    expect(readdirSync(channel()).sort()).toEqual(["assets", "channel.json"]);
  } else expect(initChannelRepo(channel()).media.files).toBe(1);
});

/** git refuses a repository of another owner from 2.35.2 on, and in the versions before that were mended for it. */
const mindsOwner = () => {
  const own = join(root, "owned");
  git(root, "init", "-q", own);
  execFileSync("chown", ["-R", "65534:65534", own]);
  return spawnSync("git", ["-C", own, "rev-parse", "--git-dir"], { encoding: "utf-8" }).stderr.includes("dubious ownership");
};
it("a git of another person's repository stays refused, in git's words (where this git refuses one)", { skip: process.getuid?.() !== 0 }, (context) => {
  if (!mindsOwner()) context.skip(`git ${major}.${minor} here refuses no repository of another person's`);
  repository();
  execFileSync("chown", ["-R", "65534:65534", channel()]);
  const before = readdirSync(channel());
  expect(() => initChannelRepo(channel(), { commit: true, author: AUTHOR })).toThrow(/dubious ownership/);
  expect(readdirSync(channel())).toEqual(before);
});
