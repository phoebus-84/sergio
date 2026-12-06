/**
 * An engine package on Windows is packed without the links of its workspaces
 * in node_modules: a junction holds the path of the machine that made it.
 * `engine.json` lists them and `sergio` makes them where the folder is
 * (ADR-0062).
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ensurePackageLinks } from "../cli/engine.mjs";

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
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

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
