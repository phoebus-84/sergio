import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { initChannelRepo } from "../../src/channel-repo.js";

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
  return execFileSync("git", ["-C", cwd, "-c", "user.name=Test", "-c", "user.email=test@example.invalid", ...args], { encoding: "utf-8", env, stdio: ["ignore", "pipe", "pipe"] });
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

  it.skipIf(major < 2 || (major === 2 && minor < 54))(`a hook named in its settings (git 2.54 and later; here ${major}.${minor})`, () => {
    repository();
    config("hook.mine.command", program);
    config("hook.mine.event", "pre-commit");
    rmSync(ran, { force: true });
    git(channel(), "commit", "-qam", "by hand");
    expect(existsSync(ran), "git by itself runs it").toBe(true);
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

  it("inside the channel, is refused, and named", () => {
    repository();
    mkdirSync(join(channel(), "kits", "own"), { recursive: true });
    git(join(channel(), "kits", "own"), "init", "-q");
    refused(/^kits\/own is a repository of its own inside this channel.*Nothing was written/);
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
    expect(() => initChannelRepo(channel(), { commit: true, author: AUTHOR })).toThrow(/not a git repository/);
    expect(git(join(root, "library"), "rev-list", "--all", "--count").trim()).toBe("0");
  });
});

it("a git of another person's repository stays refused, in git's words", { skip: process.getuid?.() !== 0 }, () => {
  repository();
  execFileSync("chown", ["-R", "65534:65534", channel()]);
  expect(() => initChannelRepo(channel(), { commit: true, author: AUTHOR })).toThrow(/dubious ownership/);
});
