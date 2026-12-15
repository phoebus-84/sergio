/**
 * An engine package on Windows is packed without the links of its workspaces
 * in node_modules: a junction holds the path of the machine that made it.
 * `engine.json` lists them and `sergio` makes them where the folder is
 * (ADR-0062).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync } from "node:child_process";
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ensurePackageLinks } from "../cli/engine.mjs";

const ROOT = resolve(__dirname, "..", "..", "..");

// Another `sergio` starting in the same folder, at the moment this one
// removes a link or makes one: what happens just before each call, once.
type Before = null | ((...args: string[]) => void);
const before = vi.hoisted(() => ({ unlinkSync: null as Before, rmdirSync: null as Before, symlinkSync: null as Before }));
vi.mock("node:fs", async (importOriginal) => {
  const fs = await importOriginal<typeof import("node:fs")>();
  const first = (call: keyof typeof before, ...args: string[]) => {
    const act = before[call];
    before[call] = null;
    act?.(...args);
  };
  return {
    ...fs,
    unlinkSync: (path: string) => {
      first("unlinkSync", path);
      return fs.unlinkSync(path);
    },
    rmdirSync: (path: string) => {
      first("rmdirSync", path);
      return fs.rmdirSync(path);
    },
    symlinkSync: (target: string, path: string, type?: "junction") => {
      first("symlinkSync", target, path);
      return fs.symlinkSync(target, path, type);
    },
  };
});

let scratch: string;
let pkg: string;

const LINKS = [
  { path: "app/node_modules/@studio/agent", target: "app/studio/agent" },
  { path: "app/node_modules/@av/graphics", target: "app/packages/graphics" },
];

function make(links: unknown) {
  for (const dir of ["app/studio/agent", "app/packages/graphics", "app/node_modules"]) mkdirSync(join(pkg, dir), { recursive: true });
  writeFileSync(join(pkg, "app", "studio", "agent", "package.json"), JSON.stringify({ name: "@studio/agent" }));
  writeFileSync(join(pkg, "engine.json"), JSON.stringify({ manifest: 1, name: "sergio-engine", version: "0.1.0", links }));
}

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "engine-package-")));
  pkg = join(scratch, "sergio-engine");
});
afterEach(() => {
  before.unlinkSync = before.rmdirSync = before.symlinkSync = null;
  rmSync(scratch, { recursive: true, force: true });
});

describe("the links of an engine package", () => {
  it("are made at the first start, and left alone after", () => {
    make(LINKS);
    const app = join(pkg, "app");
    expect(ensurePackageLinks(app)).toBe(2);
    expect(realpathSync(join(app, "node_modules", "@studio", "agent"))).toBe(join(app, "studio", "agent"));
    expect(existsSync(join(app, "node_modules", "@studio", "agent", "package.json"))).toBe(true);
    expect(realpathSync(join(app, "node_modules", "@av", "graphics"))).toBe(join(app, "packages", "graphics"));
    expect(ensurePackageLinks(app)).toBe(0);
  });

  it("are made again when the folder was moved and they lead to where it was", () => {
    make(LINKS);
    ensurePackageLinks(join(pkg, "app"));
    const moved = join(scratch, "elsewhere");
    renameSync(pkg, moved);
    const app = join(moved, "app");
    expect(ensurePackageLinks(app)).toBe(2);
    expect(realpathSync(join(app, "node_modules", "@studio", "agent"))).toBe(join(app, "studio", "agent"));
  });

  it("are made when another sergio removed the old one first", () => {
    make(LINKS);
    ensurePackageLinks(join(pkg, "app"));
    const moved = join(scratch, "elsewhere");
    renameSync(pkg, moved);
    const app = join(moved, "app");
    before.unlinkSync = (path) => rmSync(path);
    expect(ensurePackageLinks(app)).toBe(2);
    expect(before.unlinkSync).toBeNull();
    expect(realpathSync(join(app, "node_modules", "@studio", "agent"))).toBe(join(app, "studio", "agent"));
  });

  it("are made when another sergio removed the old junction first, as on Windows", () => {
    make(LINKS);
    ensurePackageLinks(join(pkg, "app"));
    const moved = join(scratch, "elsewhere");
    renameSync(pkg, moved);
    const app = join(moved, "app");
    // Windows refuses to unlink a junction; it is removed as a directory.
    before.unlinkSync = (path) => {
      throw Object.assign(new Error(`EPERM: operation not permitted, unlink '${path}'`), { code: "EPERM" });
    };
    before.rmdirSync = (path) => rmSync(path);
    expect(ensurePackageLinks(app)).toBe(2);
    expect(before.rmdirSync).toBeNull();
    expect(realpathSync(join(app, "node_modules", "@studio", "agent"))).toBe(join(app, "studio", "agent"));
  });

  it("are left to another sergio that made one first, when it leads where it should", () => {
    make(LINKS);
    const app = join(pkg, "app");
    before.symlinkSync = (target, path) => symlinkSync(target, path, "junction");
    expect(ensurePackageLinks(app)).toBe(1);
    expect(before.symlinkSync).toBeNull();
    expect(realpathSync(join(app, "node_modules", "@studio", "agent"))).toBe(join(app, "studio", "agent"));
    expect(realpathSync(join(app, "node_modules", "@av", "graphics"))).toBe(join(app, "packages", "graphics"));
  });

  it("refuse a link another sergio made to somewhere else", () => {
    make(LINKS);
    const app = join(pkg, "app");
    before.symlinkSync = (_target, path) => symlinkSync(join(app, "packages", "graphics"), path, "junction");
    expect(() => ensurePackageLinks(app)).toThrow(/could not be linked/);
  });

  it("leave a folder of files where a link was meant", () => {
    make(LINKS);
    const app = join(pkg, "app");
    mkdirSync(join(app, "node_modules", "@studio", "agent"), { recursive: true });
    expect(ensurePackageLinks(app)).toBe(1);
    expect(lstatSync(join(app, "node_modules", "@studio", "agent")).isSymbolicLink()).toBe(false);
  });

  it("never lead out of the package, whatever the manifest says", () => {
    make([{ path: "../outside", target: "app/studio/agent" }, { path: "app/node_modules/escape", target: ".." }, { path: 3 }, null]);
    expect(ensurePackageLinks(join(pkg, "app"))).toBe(0);
    expect(existsSync(join(scratch, "outside"))).toBe(false);
    expect(existsSync(join(pkg, "app", "node_modules", "escape"))).toBe(false);
  });

  it("are nobody's business in a checkout, or in a package that lists none", () => {
    mkdirSync(join(scratch, "checkout"));
    expect(ensurePackageLinks(join(scratch, "checkout"))).toBe(0);
    make(undefined);
    expect(ensurePackageLinks(join(pkg, "app"))).toBe(0);
  });
});

// A package unpacked where it cannot be written, with links that lead to where
// it was: what has to work there is saying which engine it is.
describe("sergio, in a package whose links cannot be made", () => {
  function sergio(args: string[]) {
    const app = join(pkg, "app");
    for (const part of [join("bin", "sergio"), join("studio", "agent", "cli")]) cpSync(join(ROOT, part), join(app, part), { recursive: true });
    writeFileSync(join(app, "package.json"), JSON.stringify({ name: "sergio", version: "0.1.0" }));
    mkdirSync(join(app, "studio", "agent"), { recursive: true });
    // Where the link would go is a file: it cannot be made, as in a read-only folder.
    mkdirSync(join(app, "node_modules"), { recursive: true });
    writeFileSync(join(app, "node_modules", "@studio"), "");
    writeFileSync(join(pkg, "engine.json"), JSON.stringify({
      manifest: 1,
      name: "sergio-engine",
      version: "0.1.0",
      commit: "0123456789ab",
      links: [{ path: "app/node_modules/@studio/agent", target: "app/studio/agent" }],
    }));
    const result = spawnSync(process.execPath, [join(app, "bin", "sergio"), ...args], { cwd: scratch, encoding: "utf-8", env: { PATH: process.env.PATH ?? "", HOME: scratch }, timeout: 60_000 });
    return { stdout: result.stdout, stderr: result.stderr, status: result.status };
  }

  it("still says which engine it is, and how to use it", () => {
    for (const args of [["version"], ["--version"], ["-v"]]) {
      const out = sergio(args);
      expect(out.status, out.stderr).toBe(0);
      expect(out.stdout).toContain("sergio 0.1.0 (0123456789ab)");
    }
    for (const args of [["help"], ["--help"], ["-h"]]) {
      const out = sergio(args);
      expect(out.status, out.stderr).toBe(0);
      expect(out.stdout).toContain("sergio version");
    }
  });

  it("stops anything that needs the links, and says why", () => {
    const out = sergio(["statusline"]);
    expect(out.status).toBe(1);
    expect(out.stderr).toContain("could not be linked");
  });
});
