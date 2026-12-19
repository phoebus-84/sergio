/**
 * The guards decide on the real path (#280). A unit's folder can hold a
 * symbolic link; a link that leads out of the unit (or, for guardPath, out of
 * the library) turned "a file of this episode" into any file the engine's
 * user can read, and a paid tool uploaded it. Each guard is tried here on a
 * scratch library with links placed in it: to a file outside, through a
 * folder that leads outside, to a file inside, for a path that exists and for
 * one about to be written; and on a library that is itself reached through a
 * link.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { guardEpisodePath, guardPath, readCheckedFile, writePlace, writePlaceSync, type ReadCheckedOptions, type TrustCheck } from "../src/trust-guards.js";
import { guardWorkspacePath, workspaceOf } from "../src/workspace-target.js";

const CHANNEL = "chan";
const SERIES = "ser";
const EPISODE = "ep";

let scratch: string;
let root: string;
let outside: string;

beforeEach(() => {
  scratch = realpathSync(mkdtempSync(join(tmpdir(), "pva-links-")));
  root = join(scratch, "library");
  outside = join(scratch, "elsewhere");
  mkdirSync(outside, { recursive: true });
  writeFileSync(join(outside, "secret.png"), "the bytes of a file outside the library");
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

/** The guards, each asked about a path relative to the folder it guards; `unit` is that folder. */
interface Guard {
  name: string;
  unit: () => string;
  check: (relative: string, libraryRoot?: string) => Promise<TrustCheck>;
}

const episodeDir = (r = root) => join(r, CHANNEL, "series", SERIES, "episodes", EPISODE);
const sourceDir = (r = root) => join(r, CHANNEL, "sources", "src");

const guards: Guard[] = [
  { name: "guardPath", unit: () => root, check: (rel, r = root) => guardPath(r, rel) },
  { name: "guardEpisodePath", unit: () => episodeDir(), check: (rel, r = root) => guardEpisodePath(r, CHANNEL, SERIES, EPISODE, rel) },
  {
    name: "guardWorkspacePath (an episode)",
    unit: () => episodeDir(),
    check: (rel, r = root) => guardWorkspacePath(r, workspaceOf(r, { channel: CHANNEL, series: SERIES, episode: EPISODE }), rel),
  },
  {
    name: "guardWorkspacePath (a source)",
    unit: () => sourceDir(),
    check: (rel, r = root) => guardWorkspacePath(r, workspaceOf(r, { channel: CHANNEL, source: "src" }), rel),
  },
];

describe.each(guards)("$name decides on the real path", (guard) => {
  let unit: string;
  beforeEach(() => {
    mkdirSync(join(episodeDir(), "assets", "crops"), { recursive: true });
    mkdirSync(join(sourceDir(), "assets", "crops"), { recursive: true });
    unit = guard.unit();
    mkdirSync(join(unit, "assets", "crops"), { recursive: true });
    writeFileSync(join(unit, "assets", "crops", "fuoco.png"), "png");
  });

  it("refuses a link in the unit to a file outside the library, to read it", async () => {
    symlinkSync(join(outside, "secret.png"), join(unit, "assets", "crops", "link.png"));
    const check = await guard.check(relativeTo(unit, "assets/crops/link.png"));
    expect(check.allowed).toBe(false);
    expect(check.code).toBe("PATH_LINK_ESCAPE");
    expect(check.reason).toMatch(/symbolic link/);
    expect(check.resolved).toBeUndefined();
  });

  it("refuses a link in the unit to a place outside the library, to write there", async () => {
    symlinkSync(join(outside, "not-yet.png"), join(unit, "assets", "crops", "dangling.png"));
    const check = await guard.check(relativeTo(unit, "assets/crops/dangling.png"));
    expect(check).toMatchObject({ allowed: false, code: "PATH_LINK_ESCAPE" });
  });

  it("allows a link to a file of the same unit, and gives back the file it leads to", async () => {
    symlinkSync(join(unit, "assets", "crops", "fuoco.png"), join(unit, "assets", "crops", "same.png"));
    const check = await guard.check(relativeTo(unit, "assets/crops/same.png"));
    expect(check).toMatchObject({ allowed: true, resolved: join(unit, "assets", "crops", "fuoco.png") });
  });

  it("refuses a path through a folder that is a link to outside, for a file there and for one about to be written", async () => {
    symlinkSync(outside, join(unit, "assets", "away"), "dir");
    for (const rel of ["assets/away/secret.png", "assets/away/new/clip.mp4"]) {
      expect(await guard.check(relativeTo(unit, rel))).toMatchObject({ allowed: false, code: "PATH_LINK_ESCAPE" });
    }
  });

  it("allows a file about to be written under a real folder, at its real place", async () => {
    const check = await guard.check(relativeTo(unit, "assets/video/wan/new.mp4"));
    expect(check).toMatchObject({ allowed: true, resolved: join(unit, "assets", "video", "wan", "new.mp4") });
  });

  it("keeps the lexical refusal's own code", async () => {
    const check = await guard.check(guard.name === "guardPath" ? "../elsewhere/secret.png" : "../../../../../elsewhere/secret.png");
    expect(check.allowed).toBe(false);
    expect(check.code).not.toBe("PATH_LINK_ESCAPE");
  });

  it("works in a library that is itself reached through a link, and still refuses a link out of it", async () => {
    const linkedRoot = join(scratch, "library-link");
    symlinkSync(root, linkedRoot, "dir");
    const inUnit = relativeTo(unit, "assets/crops/fuoco.png");
    // Given back under the root as the caller spelled it: a path relative to the unit stays one.
    const spelled = join(linkedRoot, unit.slice(root.length + 1), "assets", "crops", "fuoco.png");
    expect(await guard.check(inUnit, linkedRoot)).toMatchObject({ allowed: true, resolved: spelled });
    expect(realpathSync(spelled)).toBe(join(unit, "assets", "crops", "fuoco.png"));
    expect((await guard.check(relativeTo(unit, "assets/new/x.png"), linkedRoot)).allowed).toBe(true);
    symlinkSync(join(outside, "secret.png"), join(unit, "assets", "crops", "link.png"));
    expect(await guard.check(relativeTo(unit, "assets/crops/link.png"), linkedRoot)).toMatchObject({ allowed: false, code: "PATH_LINK_ESCAPE" });
  });

  it("resolves a dangling link's `..` from the folder the link really is in, not from the path's text", async () => {
    // assets/d1/…/d8/back is a link to assets; assets/k.txt a link, by `..`, to a file outside that is not there yet.
    const deep = join(unit, "assets", "d1", "d2", "d3", "d4", "d5", "d6", "d7", "d8");
    mkdirSync(deep, { recursive: true });
    symlinkSync(join(unit, "assets"), join(deep, "back"), "dir");
    symlinkSync(relative(join(unit, "assets"), join(outside, "pwn.txt")), join(unit, "assets", "k.txt"));
    const check = await guard.check(relativeTo(unit, "assets/d1/d2/d3/d4/d5/d6/d7/d8/back/k.txt"));
    expect(check).toMatchObject({ allowed: false, code: "PATH_LINK_ESCAPE" });
  });

  /** guardPath is asked relative to the library; the others relative to the unit. */
  function relativeTo(unitDir: string, rel: string): string {
    if (guard.name !== "guardPath") return rel;
    return join(unitDir.slice(root.length + 1), rel);
  }
});

describe("a unit's link to another unit", () => {
  it("is refused by the unit's guards, though it stays in the library", async () => {
    const other = join(root, CHANNEL, "series", SERIES, "episodes", "other");
    mkdirSync(join(other, "assets"), { recursive: true });
    writeFileSync(join(other, "assets", "a.png"), "other's");
    mkdirSync(join(episodeDir(), "assets"), { recursive: true });
    symlinkSync(join(other, "assets", "a.png"), join(episodeDir(), "assets", "theirs.png"));
    expect(await guardEpisodePath(root, CHANNEL, SERIES, EPISODE, "assets/theirs.png")).toMatchObject({ allowed: false, code: "PATH_LINK_ESCAPE" });
    expect((await guardPath(root, join(CHANNEL, "series", SERIES, "episodes", EPISODE, "assets", "theirs.png"))).allowed).toBe(true);
  });

  it("is refused when the unit's own folder is a link out of the library", async () => {
    mkdirSync(join(root, CHANNEL, "series", SERIES, "episodes"), { recursive: true });
    mkdirSync(join(outside, "ep"), { recursive: true });
    symlinkSync(join(outside, "ep"), episodeDir(), "dir");
    expect(await guardEpisodePath(root, CHANNEL, SERIES, EPISODE, "a.png")).toMatchObject({ allowed: false, code: "PATH_LINK_ESCAPE" });
  });
});

describe("readCheckedFile: what is read is what was checked", () => {
  let unit: string;
  beforeEach(() => {
    unit = episodeDir();
    mkdirSync(join(unit, "assets", "crops"), { recursive: true });
    writeFileSync(join(unit, "assets", "crops", "fuoco.png"), "png");
  });

  const checked = async (rel: string) => {
    const check = await guardEpisodePath(root, CHANNEL, SERIES, EPISODE, rel);
    expect(check.allowed).toBe(true);
    return check.resolved!;
  };

  it("reads the file the guard allowed", async () => {
    expect((await readCheckedFile(unit, await checked("assets/crops/fuoco.png"))).toString()).toBe("png");
  });

  it("refuses the file when it became a link to outside after the check", async () => {
    const resolved = await checked("assets/crops/fuoco.png");
    unlinkSync(resolved);
    symlinkSync(join(outside, "secret.png"), resolved);
    await expect(readCheckedFile(unit, resolved)).rejects.toMatchObject({ code: "PATH_LINK_ESCAPE" });
  });

  it("refuses the file when a folder on its way became a link to outside after the check", async () => {
    const resolved = await checked("assets/crops/fuoco.png");
    renameSync(join(unit, "assets", "crops"), join(unit, "assets", "crops-before"));
    mkdirSync(join(outside, "crops"));
    writeFileSync(join(outside, "crops", "fuoco.png"), readFileSync(join(outside, "secret.png")));
    symlinkSync(join(outside, "crops"), join(unit, "assets", "crops"), "dir");
    await expect(readCheckedFile(unit, resolved)).rejects.toMatchObject({ code: "PATH_LINK_ESCAPE" });
  });

  it("refuses a path outside the folder it is given", async () => {
    await expect(readCheckedFile(unit, join(outside, "secret.png"))).rejects.toMatchObject({ code: "PATH_LINK_ESCAPE" });
  });
});

describe("readCheckedFile, when a link is swapped in between the check and the read", () => {
  let unit: string;
  let resolved: string;
  beforeEach(async () => {
    unit = episodeDir();
    mkdirSync(join(unit, "assets", "crops"), { recursive: true });
    writeFileSync(join(unit, "assets", "crops", "fuoco.png"), "png");
    writeFileSync(join(unit, "assets", "crops", "other.png"), "another file of the unit");
    mkdirSync(join(outside, "crops"));
    writeFileSync(join(outside, "crops", "fuoco.png"), "the bytes of a file outside the library");
    resolved = (await guardEpisodePath(root, CHANNEL, SERIES, EPISODE, "assets/crops/fuoco.png")).resolved!;
  });

  // The kernel's word on the open file where there is one (Linux), and the path's otherwise: both are tried here.
  const ways: { name: string; options: ReadCheckedOptions }[] = [
    { name: "where the platform says where an open file is", options: {} },
    { name: "where it does not", options: { kernelPlace: false } },
  ];

  describe.each(ways)("$name", ({ options }) => {
    it("refuses the file, though it opened, when a folder on its way became a link out just before it was opened", async () => {
      const swap = () => {
        renameSync(join(unit, "assets", "crops"), join(unit, "assets", "crops-before"));
        symlinkSync(join(outside, "crops"), join(unit, "assets", "crops"), "dir");
      };
      await expect(readCheckedFile(unit, resolved, { ...options, beforeOpen: swap })).rejects.toMatchObject({ code: "PATH_LINK_ESCAPE" });
    });

    it("refuses the file when it became a link, even to another file of the unit, just before it was opened", async () => {
      const swap = () => {
        unlinkSync(resolved);
        symlinkSync(join(unit, "assets", "crops", "other.png"), resolved);
      };
      await expect(readCheckedFile(unit, resolved, { ...options, beforeOpen: swap })).rejects.toThrow(/became a symbolic link after it was checked/);
    });
  });

  it.skipIf(process.platform === "win32")("refuses a FIFO without waiting for a writer", async () => {
    execFileSync("mkfifo", [join(unit, "assets", "crops", "pipe.png")]);
    const fifo = (await guardEpisodePath(root, CHANNEL, SERIES, EPISODE, "assets/crops/pipe.png")).resolved!;
    await expect(readCheckedFile(unit, fifo)).rejects.toThrow(/not a regular file/);
  }, 5_000);

  it.skipIf(!existsSync("/proc/self/fd"))("never reads the outside file while another process swaps the file and its folder for links out and back", async () => {
    // The file and the folder above it, swapped for links out and back as fast as another process can.
    const swapper = spawn(process.execPath, ["-e", `
      const fs = require("node:fs");
      const [crops, file, outsideDir, outsideFile] = process.argv.slice(1);
      for (;;) {
        try {
          fs.renameSync(file, file + ".real"); fs.symlinkSync(outsideFile, file + ".link"); fs.renameSync(file + ".link", file);
          fs.renameSync(file + ".real", file);
          fs.renameSync(crops, crops + ".real"); fs.symlinkSync(outsideDir, crops + ".link"); fs.renameSync(crops + ".link", crops);
          fs.unlinkSync(crops); fs.renameSync(crops + ".real", crops);
        } catch {}
      }
    `, join(unit, "assets", "crops"), resolved, join(outside, "crops"), join(outside, "crops", "fuoco.png")], { stdio: "ignore" });
    let inside = 0;
    let outsideReads = 0;
    try {
      const until = Date.now() + 3_000;
      while (Date.now() < until) {
        try {
          const bytes = (await readCheckedFile(unit, resolved)).toString();
          if (bytes === "png") inside += 1;
          else outsideReads += 1;
        } catch {
          // Refused, or not there at that moment: both are answers.
        }
      }
    } finally {
      swapper.kill("SIGKILL");
    }
    expect(outsideReads).toBe(0);
    expect(inside).toBeGreaterThan(0);
  }, 20_000);
});

describe.each([
  { name: "writePlace", place: writePlace },
  { name: "writePlaceSync", place: async (...args: Parameters<typeof writePlaceSync>) => writePlaceSync(...args) },
])("$name: a file a tool names itself, guarded right before it is written", ({ place: writePlace }) => {
  it("gives the place of a file of the unit, and refuses one a link leads out", async () => {
    const unit = episodeDir();
    mkdirSync(join(unit, "assets", "video"), { recursive: true });
    expect(await writePlace(root, unit, join(unit, "assets", "video", "a.mp4"))).toBe(join(unit, "assets", "video", "a.mp4"));
    symlinkSync(join(outside, "a.provenance.json"), join(unit, "assets", "video", "a.provenance.json"));
    await expect(writePlace(root, unit, join(unit, "assets", "video", "a.provenance.json"))).rejects.toMatchObject({ code: "PATH_LINK_ESCAPE" });
    symlinkSync(outside, join(unit, "assets", "away"), "dir");
    await expect(writePlace(root, unit, join(unit, "assets", "away", "new", "b.mp4"))).rejects.toMatchObject({ code: "PATH_LINK_ESCAPE" });
    await expect(writePlace(root, unit, join(outside, "c.mp4"))).rejects.toThrow();
    // A dangling link by `..`, read from the folder it really is in.
    const deep = join(unit, "assets", "d1", "d2");
    mkdirSync(deep, { recursive: true });
    symlinkSync(join(unit, "assets"), join(deep, "back"), "dir");
    symlinkSync(relative(join(unit, "assets"), join(outside, "pwn.txt")), join(unit, "assets", "k.txt"));
    await expect(writePlace(root, unit, join(deep, "back", "k.txt"))).rejects.toMatchObject({ code: "PATH_LINK_ESCAPE" });
    await expect(writePlace(root, unit, join(unit, "assets", "..", "..", "x"))).rejects.toThrow();
  });

  it("refuses any file of a unit whose own folder is a link out of the library", async () => {
    mkdirSync(join(root, CHANNEL, "series", SERIES, "episodes"), { recursive: true });
    symlinkSync(outside, episodeDir(), "dir");
    await expect(writePlace(root, episodeDir(), join(episodeDir(), "a.mp4"))).rejects.toMatchObject({ code: "PATH_LINK_ESCAPE" });
  });
});

/** Whether the disk the temporary folder is on folds case (macOS's and Windows' usually do; Linux's do not). */
const foldsCase = (() => {
  const probe = mkdtempSync(join(tmpdir(), "pva-case-"));
  try {
    writeFileSync(join(probe, "Probe"), "");
    return existsSync(join(probe, "probe"));
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
})();

// Run only where the disk folds case: every tool passes through these guards, so a false refusal there would stop everything.
describe.skipIf(!foldsCase)("on a disk that folds case", () => {
  let unit: string;
  beforeEach(() => {
    unit = episodeDir();
    mkdirSync(join(unit, "assets", "Crops"), { recursive: true });
    writeFileSync(join(unit, "assets", "Crops", "Fuoco.png"), "png");
  });

  it("allows a path spelled in another case than on disk, and gives back a place that reads", async () => {
    const check = await guardEpisodePath(root, CHANNEL, SERIES, EPISODE, "assets/crops/FUOCO.png");
    expect(check.allowed, check.reason).toBe(true);
    expect(readFileSync(check.resolved!, "utf-8")).toBe("png");
    expect((await readCheckedFile(unit, check.resolved!)).toString()).toBe("png");
    const viaLibrary = await guardPath(root, join(CHANNEL.toUpperCase(), "series", SERIES, "episodes", EPISODE, "assets", "CROPS", "fuoco.png"));
    expect(viaLibrary.allowed, viaLibrary.reason).toBe(true);
  });

  it("refuses a link out spelled in another case", async () => {
    symlinkSync(outside, join(unit, "assets", "Away"), "dir");
    expect(await guardEpisodePath(root, CHANNEL, SERIES, EPISODE, "assets/AWAY/secret.png")).toMatchObject({ allowed: false, code: "PATH_LINK_ESCAPE" });
    expect(await guardEpisodePath(root, CHANNEL, SERIES, EPISODE, "assets/away/new.png")).toMatchObject({ allowed: false, code: "PATH_LINK_ESCAPE" });
  });
});
