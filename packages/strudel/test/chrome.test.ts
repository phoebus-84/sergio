import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { findChrome } from "../src/index.js";

const TSX = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
/** What findChrome says, asked by a process started in a folder of the test's. */
const ASKS = `const { findChrome } = await import(${JSON.stringify(new URL("../src/chrome.ts", import.meta.url).href)});
  let said; try { said = { found: findChrome() }; } catch (error) { said = { none: error.message }; } console.log(JSON.stringify(said));`;
const NAMES = ["STRUDEL_CHROME_PATH", "CHROME_PATH", "PUPPETEER_EXECUTABLE_PATH"];
const saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));

afterEach(() => {
  for (const name of NAMES) {
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  }
});

function fakeBrowser(dir: string, name: string): string {
  mkdirSync(dir, { recursive: true });
  const path = join(dir, name);
  writeFileSync(path, "#!/bin/sh\n");
  chmodSync(path, 0o755);
  return path;
}

describe("findChrome", () => {
  it("takes the browser it is given, and says so when there is none there", () => {
    const dir = mkdtempSync(join(tmpdir(), "strudel-chrome-"));
    const path = fakeBrowser(dir, "chrome");
    expect(findChrome({ chromePath: path })).toBe(path);
    expect(() => findChrome({ chromePath: join(dir, "nothing") })).toThrow(/no browser at/);
  });

  it("reads the environment before looking anywhere", () => {
    const dir = mkdtempSync(join(tmpdir(), "strudel-chrome-"));
    const path = fakeBrowser(dir, "my-chrome");
    for (const name of NAMES) delete process.env[name];
    process.env.STRUDEL_CHROME_PATH = path;
    expect(findChrome()).toBe(path);
    process.env.STRUDEL_CHROME_PATH = join(dir, "gone");
    expect(() => findChrome()).toThrow(/STRUDEL_CHROME_PATH is .*gone, and there is no browser there/);
  });

  it("finds a downloaded headless shell under the directories it is told to search", () => {
    for (const name of NAMES) delete process.env[name];
    const dir = mkdtempSync(join(tmpdir(), "strudel-chrome-"));
    const shell = fakeBrowser(join(dir, ".remotion", "chrome-headless-shell", "linux64", "chrome-headless-shell-linux64"), "chrome-headless-shell");
    fakeBrowser(join(dir, ".remotion", "chrome-for-testing"), "chrome");
    expect(findChrome({ searchDirs: [join(dir, ".remotion")] })).toBe(shell);
  });

  // A browser of the folder the process starts in, or of one above it, is none of the engine's.
  const shell = ["chrome-headless-shell", "linux64", "chrome-headless-shell-linux64"];
  const places: [string, string[], Record<string, string>][] = [
    ["Remotion's place", ["node_modules", ".remotion", ...shell], {}],
    ["Remotion's place without a package.json", [".remotion", ...shell], {}],
    ["a relative folder of PATH", ["bin"], { PATH: "bin" }],
    ["the current folder of PATH", [], { PATH: "." }],
    ["a relative folder of Playwright's", ["0", "chromium-9", "chrome-linux"], { PLAYWRIGHT_BROWSERS_PATH: "0" }],
  ];
  for (const [what, place, environment] of places) {
    for (const [where, below] of [["the folder it starts in", ""], ["a folder above", "library/channel"]] as const) {
      it(`takes no browser from ${where}: ${what}`, () => {
        const dir = realpathSync(mkdtempSync(join(tmpdir(), "strudel-chrome-")));
        const start = join(dir, below);
        mkdirSync(start, { recursive: true });
        fakeBrowser(join(dir, ...place), place.at(-1) === "chrome-linux" ? "chrome" : "chrome-headless-shell");
        // The engine's own, where it has one, or none; in no case one of the folder's.
        const said = JSON.parse(execFileSync(process.execPath, ["--import", TSX, "--input-type=module", "-e", ASKS], {
          cwd: start, encoding: "utf-8", env: { PATH: "", HOME: join(dir, "home"), TMPDIR: tmpdir(), ...environment },
        })) as { found?: string; none?: string };
        if (said.found === undefined) expect(said.none).toMatch(/no Chrome to render music with/);
        else expect({ found: said.found, ours: isAbsolute(said.found) && !said.found.startsWith(dir) }).toEqual({ found: said.found, ours: true });
      });
    }
  }

  it("takes the browser a render is drawn in, wherever the engine keeps it, and none a render would not", () => {
    const dir = realpathSync(mkdtempSync(join(tmpdir(), "strudel-chrome-")));
    const kept = (folder: string) => {
      const path = fakeBrowser(join(folder, "node_modules", ".remotion", ...shell), "chrome-headless-shell");
      writeFileSync(join(folder, "node_modules", ".remotion", "chrome-headless-shell", "VERSION"), "1");
      writeFileSync(join(folder, "package.json"), "{}");
      return path;
    };
    const ask = (env: Record<string, string>) => JSON.parse(execFileSync(process.execPath, ["--import", TSX, "--input-type=module", "-e", `${ASKS}
      const { whereBrowserIs } = await import("@av/remotion-composer/browser-places");
      let where = null; try { where = whereBrowserIs(); } catch (error) { where = error.message; } console.log(JSON.stringify(where));`], {
      cwd: fileURLToPath(new URL("..", import.meta.url)), encoding: "utf-8", env: { PATH: "", HOME: join(dir, "home"), TMPDIR: tmpdir(), ...env },
    }).trim().split("\n").reverse().reduce((all, line, i) => (i === 0 ? `[${line}` : `${all},${line}`), "") + "]") as [string | null, { found?: string; none?: string }];
    const named = join(dir, "named");
    const path = kept(named);
    expect(ask({ SERGIO_BROWSER_DIR: named })).toEqual([named, { found: path }]);
    expect(ask({ SERGIO_BROWSER_DIR: "named" })).toEqual([expect.stringMatching(/whole path/), { none: expect.stringMatching(/whole path/) }]);
    // one others can write in the person's cache is no one's: whatever is found is the render's own, or none
    const cache = join(dir, "home", ".cache", "sergio", "browser");
    kept(cache);
    chmodSync(cache, 0o777);
    const [where, said] = ask({});
    expect(where).not.toBe(cache);
    expect(said.found ?? "none").not.toContain(cache);
  });
});
