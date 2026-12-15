/**
 * `sergio update`: a checkout installed for a person follows releases, not a
 * branch. It moves to the newest release tag, reinstalls, and says what the
 * releases in between changed. A developer's checkout, on a branch, is left
 * to git.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { update } from "../cli/update.mjs";

let dir: string;
let remote: string;
let checkout: string;

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-C", cwd, "-c", "user.name=t", "-c", "user.email=t@example.org", "-c", "commit.gpgsign=false", ...args], { encoding: "utf-8" }).trim();

function release(version: string, notes: string, previous: string) {
  writeFileSync(join(remote, "package.json"), JSON.stringify({ name: "sergio", version }));
  writeFileSync(join(remote, "CHANGELOG.md"), `# Changelog\n\nIntro.\n\n## ${version} — 2026-12-0${version.at(-1)}\n\n${notes}\n\n${previous}`);
  git(remote, "add", "-A");
  git(remote, "commit", "-q", "-m", `chore(release): v${version}`);
  git(remote, "tag", `v${version}`);
}

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sergio-update-")));
  remote = join(dir, "remote");
  execFileSync("git", ["init", "-q", "-b", "main", remote]);
  release("0.1.0", "- First.", "");
  release("0.2.0", "- Second.", "## 0.1.0 — 2026-12-01\n\n- First.\n");
  release("0.3.0", "- Third.", "## 0.2.0 — 2026-12-02\n\n- Second.\n\n## 0.1.0 — 2026-12-01\n\n- First.\n");
  checkout = join(dir, "sergio");
  execFileSync("git", ["clone", "-q", remote, checkout]);
  git(checkout, "-c", "advice.detachedHead=false", "checkout", "-q", "v0.1.0");
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function run(args: string[] = []) {
  const lines: string[] = [];
  const installs: string[] = [];
  const result = update(args, { write: (text: string) => void lines.push(text) }, { root: checkout, install: (root: string) => void installs.push(root) });
  return { result, out: lines.join(""), installs };
}

describe("sergio update", () => {
  it("leaves an engine package to what installed it, even inside a repository", () => {
    writeFileSync(join(dir, "engine.json"), JSON.stringify({ name: "sergio-engine", version: "0.1.0" }));
    const { result, out, installs } = run();
    expect(result).toBe(1);
    expect(out).toContain("is an engine package");
    expect(installs).toEqual([]);
    expect(git(checkout, "describe", "--tags", "--exact-match", "HEAD")).toBe("v0.1.0");
  });

  it("moves a release checkout to the newest release, reinstalls, and says what changed", () => {
    const { result, out, installs } = run();
    expect(result).toBe(0);
    expect(git(checkout, "describe", "--tags", "--exact-match", "HEAD")).toBe("v0.3.0");
    expect(installs).toEqual([checkout]);
    expect(out).toContain("v0.1.0 → v0.3.0");
    expect(out).toContain("- Third.");
    expect(out).toContain("- Second.");
    expect(out).not.toContain("- First.");
  });

  it("says so when the checkout is already the newest release, and installs nothing", () => {
    git(checkout, "-c", "advice.detachedHead=false", "checkout", "-q", "v0.3.0");
    const { result, out, installs } = run();
    expect(result).toBe(0);
    expect(out).toContain("already v0.3.0");
    expect(installs).toEqual([]);
  });

  it("moves to the release it is asked for", () => {
    const { result } = run(["--to=v0.2.0"]);
    expect(result).toBe(0);
    expect(git(checkout, "describe", "--tags", "--exact-match", "HEAD")).toBe("v0.2.0");
  });

  it("goes back to an older release when asked, without calling the newer ones' changes new", () => {
    git(checkout, "-c", "advice.detachedHead=false", "checkout", "-q", "v0.3.0");
    const { result, out } = run(["--to=v0.1.0"]);
    expect(result).toBe(0);
    expect(git(checkout, "describe", "--tags", "--exact-match", "HEAD")).toBe("v0.1.0");
    expect(out).toContain("v0.3.0 → v0.1.0");
    expect(out).toContain("an older release");
    expect(out).not.toContain("What changed");
  });

  it("leaves a developer's checkout, on a branch, to git", () => {
    git(checkout, "checkout", "-q", "main");
    const { result, out, installs } = run();
    expect(result).toBe(1);
    expect(out).toContain("follows the branch main");
    expect(git(checkout, "rev-parse", "--abbrev-ref", "HEAD")).toBe("main");
    expect(installs).toEqual([]);
  });

  it("refuses a checkout with changes of its own", () => {
    writeFileSync(join(checkout, "package.json"), "{}");
    const { result, out } = run();
    expect(result).toBe(1);
    expect(out).toContain("changes of its own");
    expect(git(checkout, "describe", "--tags", "--exact-match", "HEAD")).toBe("v0.1.0");
  });
});
