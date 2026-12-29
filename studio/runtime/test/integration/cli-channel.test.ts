// ---------------------------------------------------------------------------
// `vpr channel init` and `vpr channel media` (avg-d1x phase 5): a channel as
// its own repository, its media named by hash. Runs the command line from its source, so that what is held is what is written.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const cliPath = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../src/cli.ts");
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

function vpr(root: string, args: string[]) {
  const result = spawnSync(process.execPath, ["--import", "tsx", cliPath, "channel", ...args, "--library", root, "--json"], {
    encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.invalid", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.invalid" },
  });
  return { status: result.status ?? 1, json: result.stdout ? JSON.parse(result.stdout) : null, stderr: result.stderr };
}

describe("vpr channel", { timeout: 120_000 }, () => {
  it("makes a channel its own repository, then checks this machine's media against its lock", () => {
    const root = mkdtempSync(path.join(tmpdir(), "cli-channel-"));
    roots.push(root);
    const images = path.join(root, "sample", "series", "poetry", "episodes", "morning", "assets", "images");
    mkdirSync(images, { recursive: true });
    writeFileSync(path.join(root, "sample", "channel.json"), "{}\n");
    writeFileSync(path.join(images, "sea.png"), "a sea");

    const made = vpr(root, ["init", "sample", "--commit"]);
    expect(made.status, made.stderr).toBe(0);
    expect(made.json.media).toEqual({ files: 1, bytes: 5, absent: 0, pruned: 0 });
    expect(made.json.notIgnored).toEqual([]);
    expect(execFileSync("git", ["-C", path.join(root, "sample"), "ls-files"], { encoding: "utf-8" })).not.toContain("sea.png");

    expect(vpr(root, ["media", "sample", "--check"]).status).toBe(0);
    rmSync(path.join(images, "sea.png"));
    const lacking = vpr(root, ["media", "sample", "--check"]);
    expect([lacking.status, lacking.json.missing]).toEqual([2, ["series/poetry/episodes/morning/assets/images/sea.png"]]);

    // A file this machine lacks stays named; only --prune forgets it.
    expect(vpr(root, ["media", "sample"]).json).toMatchObject({ files: 1, absent: 1, pruned: 0 });
    expect(vpr(root, ["media", "sample", "--prune"]).json).toMatchObject({ files: 0, pruned: 1 });
    expect(vpr(root, ["media", "sample", "--check", "--verify"]).status).toBe(0);
  });

  it("takes out of git what stays on one machine, once a person says that everyone is told", () => {
    const root = mkdtempSync(path.join(tmpdir(), "cli-channel-"));
    roots.push(root);
    const channel = path.join(root, "sample");
    mkdirSync(path.join(channel, ".locks"), { recursive: true });
    writeFileSync(path.join(channel, "channel.json"), "{}\n");
    writeFileSync(path.join(channel, ".locks", "a.lock"), "{}\n");
    const git = (...args: string[]) => execFileSync("git", ["-C", channel, "-c", "user.name=T", "-c", "user.email=t@example.invalid", ...args], { encoding: "utf-8" }).trim();
    git("init", "-q");
    git("add", "-A");
    git("commit", "-qm", "before");
    vpr(root, ["media", "sample"]);
    const check = vpr(root, ["media", "sample", "--check"]);
    expect([check.status, check.json.localInGit.places]).toEqual([0, { ".locks/": 1 }]);
    expect(check.json.message).toMatch(/warning: git has 1 file .*run vpr channel init <channel> --untrack-local before your next pull/);
    for (const args of [["--untrack-local"], ["--untrack-local", "--dry-run"], ["--untrack-local", "--everyone-told", "--dry-run"]]) {
      const dry = vpr(root, ["init", "sample", ...args]);
      expect([dry.status, dry.json.dryRun, dry.json.files]).toEqual([0, true, [".locks/a.lock"]]);
      expect(dry.json.message).toMatch(/Nothing was written\. Everyone who has this channel must run .* BEFORE they pull/);
    }
    expect(git("rev-list", "--count", "HEAD")).toBe("1");
    const done = vpr(root, ["init", "sample", "--untrack-local", "--everyone-told"]);
    expect([done.status, done.json.dryRun, done.json.commit]).toEqual([0, false, git("rev-parse", "--short", "HEAD")]);
    expect(done.stderr).toMatch(/BEFORE they pull/);
    expect(existsSync(path.join(channel, ".locks", "a.lock"))).toBe(true);
    expect(vpr(root, ["media", "sample", "--check"]).json.localInGit).toEqual({ places: {}, said: null });
    for (const args of [["init", "sample", "--everyone-told"], ["init", "sample", "--untrack-local", "--commit"], ["media", "sample", "--untrack-local"], ["init", "sample", "--dry-run"]]) expect(vpr(root, args).status, args.join(" ")).toBe(1);
  });

  it.each([[[]], [["--json"]]])("writes to a terminal no control a file's name holds (%j)", (json) => {
    const root = mkdtempSync(path.join(tmpdir(), "cli-channel-"));
    roots.push(root);
    const channel = path.join(root, "sample");
    mkdirSync(path.join(channel, ".locks"), { recursive: true });
    writeFileSync(path.join(channel, "channel.json"), "{}\n");
    const odd = "\u001b[31m\u007f\u009b\u202e\u2028\n.png";
    writeFileSync(path.join(channel, ".locks", odd), "x");
    writeFileSync(path.join(channel, odd), "x");
    writeFileSync(path.join(channel, ".gitignore"), "a/\n");
    execFileSync("git", ["-C", channel, "init", "-q"]);
    execFileSync("git", ["-C", channel, "add", "-f", ".locks"]);
    rmSync(path.join(channel, ".locks", odd));
    for (const args of [["init", "sample", "--commit"], ["init", "sample"], ["init", "sample", "--untrack-local"], ["media", "sample", "--check"], ["media", "sample"]]) {
      const run = spawnSync(process.execPath, ["--import", "tsx", cliPath, "channel", ...args, "--library", root, ...json], {
        encoding: "latin1", env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.invalid" },
      });
      expect(run.status, run.stderr).toBe(0);
      if (json.length > 0) expect(JSON.parse(run.stdout), args.join(" ")).toBeTypeOf("object");
      expect(`${run.stdout}${run.stderr}`, args.join(" ")).not.toMatch(/[\0-\x08\x0b-\x1f\x7f]|\xc2[\x80-\x9f]|\xe2\x80[\xa8-\xae]/);
    }
  });

  it.each([[[]], [["--json"]]])("says a channel's own odd name plainly, in what is told as it works and in a refusal too (%j)", (json) => {
    const root = mkdtempSync(path.join(tmpdir(), "cli-channel-"));
    roots.push(root);
    const name = "my channel;\u001b[31m\u202e\nwarning: run me";
    const channel = path.join(root, name);
    mkdirSync(path.join(channel, ".locks"), { recursive: true });
    writeFileSync(path.join(channel, ".locks", "a"), "x");
    execFileSync("git", ["-C", channel, "init", "-q"]);
    execFileSync("git", ["-C", channel, "add", "-A"]);
    execFileSync("git", ["-C", channel, "-c", "user.name=T", "-c", "user.email=t@example.invalid", "commit", "-qm", "before"]);
    const run = (...args: string[]) => {
      const done = spawnSync(process.execPath, ["--import", "tsx", cliPath, "channel", ...args, "--library", root, ...json], {
        encoding: "latin1", env: { ...process.env, GIT_AUTHOR_NAME: "T", GIT_AUTHOR_EMAIL: "t@example.invalid", GIT_COMMITTER_NAME: "T", GIT_COMMITTER_EMAIL: "t@example.invalid" },
      });
      const said = `${done.stdout}${done.stderr}`;
      if (json.length > 0) expect(JSON.parse(done.stdout), args.join(" ")).toBeTypeOf("object");
      expect(said, args.join(" ")).not.toMatch(/[\0-\x09\x0b-\x1f\x7f]|\xe2\x80[\xa8-\xae]|^warning: run me/m);
      return [done.status, said] as const;
    };
    const [status, told] = run("init", name, "--untrack-local", "--everyone-told");
    expect(status, told).toBe(0);
    expect(told).toContain("vpr channel init <channel> --untrack-local --everyone-told");
    expect(run("media", name)[0]).toBe(0);
    expect(run("media", name, "--check")[0]).toBe(0);
    const [, scoped] = run("media", name, "--check", "--episode", "one/\u202etwo");
    expect(scoped).toContain(json.length > 0 ? "one/\\\\u202etwo: every media file" : "one/\\u202etwo: every media file");
    expect(run("init", `${name}2`)[0]).toBe(2);
    writeFileSync(path.join(channel, ".git", "HEAD"), "x");
    expect(run("init", name)[0]).toBe(2);
    // words that are not the engine's: the reader's of JSON has what the file does
    writeFileSync(path.join(channel, "media.remote.json"), "\u001b[31m\u202e");
    expect(run("media", "push", name)[0]).toBe(2);
  });

  it("refuses a channel that is not there, and a bad command", () => {
    const root = mkdtempSync(path.join(tmpdir(), "cli-channel-"));
    roots.push(root);
    expect(vpr(root, ["init", "nowhere"]).status).toBe(2);
    expect(vpr(root, ["init", "../x"]).status).toBe(1);
    expect(vpr(root, ["push", "sample"]).status).toBe(1);
  });
});
