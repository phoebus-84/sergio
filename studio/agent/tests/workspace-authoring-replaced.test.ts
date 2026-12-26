// The tool that ensures a unit, when the gateway's route gives the same unit
// its name at that instant (#353): the route renames a whole folder onto the
// empty one the tool has just made (ADR-0098). A create already under way in
// the folder replaced is answered ENOENT, with the unit there. The instant is
// a matter of microseconds, so it is brought about here, at the create.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { askedThrough } from "@studio/contracts/src/doors.mjs";
import { createChannelWorkspace, createEpisodeWorkspace, createSeriesWorkspace } from "../src/workspace-authoring.js";

/** What comes before a create of a file: it may refuse it, as the system would. */
const disk = vi.hoisted(() => ({ before: null as ((target: string) => void) | null, asked: null as (() => void) | null }));
vi.mock("@studio/contracts/src/guarded-write.mjs", async (original) => {
  const real = await original<typeof import("@studio/contracts/src/guarded-write.mjs")>();
  return { ...real, placeAsked: (target: string, ...rest: [object?]) => { disk.asked?.(); return real.placeAsked(target, ...rest); }, putFile: (target: string, ...rest: [string, object?]) => { disk.asked?.(); disk.before?.(target); return real.putFile(target, ...rest); } };
});
const refusal = (code: string, target: string) => Object.assign(new Error(`${code}: open '${target}'`), { code, syscall: "open", path: target });

let root: string;
beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "pva-replaced-"));
  await seed(root);
});
afterEach(() => { disk.before = null; rmSync(root, { recursive: true, force: true }); });

const text = { title: "One", description: "One." };
async function seed(at: string) {
  await createChannelWorkspace({ ...text, slug: "harbour" }, at);
  await createSeriesWorkspace({ ...text, channel: "harbour", slug: "tides" }, at);
}
const KINDS = {
  channel: { file: "channel.json", dir: ["one"], make: (at: string, title: string) => createChannelWorkspace({ ...text, title, slug: "one" }, at) },
  series: { file: "series.json", dir: ["harbour", "series", "one"], make: (at: string, title: string) => createSeriesWorkspace({ ...text, title, channel: "harbour", slug: "one" }, at) },
};

for (const [kind, { file, dir, make }] of Object.entries(KINDS)) {
  describe(`a ${kind} the tool ensures`, () => {
    it("is found whole when the route's takes the place of its folder at the first create", async () => {
      const apart = mkdtempSync(join(tmpdir(), "pva-replaced-"));
      try {
        await seed(apart);
        const { createdFiles } = await make(apart, "The route's");
        let replaced = 0;
        disk.before = (target) => {
          if (basename(target) !== file || replaced > 0) return;
          replaced += 1;
          // As the route does it: this is refused by the system unless the tool's folder is empty.
          renameSync(join(apart, ...dir), join(root, ...dir));
          throw refusal("ENOENT", target);
        };
        const result = await make(root, "The tool's");
        expect(replaced).toBe(1);
        expect([result.createdFiles, [...result.existingFiles].sort()]).toEqual([[], [...createdFiles].sort()]);
        expect(JSON.parse(readFileSync(join(root, ...dir, file), "utf-8"))).toMatchObject({ slug: "one", title: "The route's" });
      } finally { rmSync(apart, { recursive: true, force: true }); }
    });

    it("is made by the tool when the folder went and nothing took its place", async () => {
      let gone = 0;
      disk.before = (target) => {
        if (basename(target) !== file || gone > 0) return;
        gone += 1;
        rmSync(dirname(target), { recursive: true });
      };
      const result = await make(root, "The tool's");
      expect([gone, result.existingFiles, result.createdFiles.includes(join(...dir, file))]).toEqual([1, [], true]);
    });

    it("is refused, with what the system said, when every create is: after a few, not for ever; and any other refusal at once", async () => {
      for (const [code, asked] of [["ENOENT", 3], ["EACCES", 1], ["ENOSPC", 1]] as const) {
        let creates = 0;
        disk.before = (target) => { creates += 1; throw refusal(code, target); };
        await expect(make(root, "The tool's")).rejects.toMatchObject({ code });
        expect([code, creates]).toEqual([code, asked]);
      }
    });
  });
}

it("an episode's folder is never empty when its first file is made, so none takes its place", async () => {
  const seen: string[] = [];
  disk.before = (target) => {
    if (seen.length > 0) return;
    seen.push(basename(target));
    const empty = mkdtempSync(join(root, ".whole-"));
    expect(() => renameSync(empty, dirname(target))).toThrow(/ENOTEMPTY|EEXIST|EPERM/);
    rmSync(empty, { recursive: true });
  };
  await createEpisodeWorkspace({ ...text, channel: "harbour", series: "tides", slug: "one" }, root);
  expect(seen).toEqual(["episode.json"]);
});

describe.each([
  ["a channel", KINDS.channel.dir, KINDS.channel.make],
  ["a series", KINDS.series.dir, KINDS.series.make],
  ["an episode", ["harbour", "series", "tides", "episodes", "one"], (at: string, title: string) => createEpisodeWorkspace({ ...text, title, channel: "harbour", series: "tides", slug: "one" }, at)],
] as const)("%s a person makes while the agent's tool makes the same", (_kind, dir, make) => {
  it("is found whole by the tool, which says that it was late, with a code of its own: whichever of its asks the person's came before", async () => {
    let late = 0;
    for (let step = 1; ; step += 1) {
      const [apart, library] = [mkdtempSync(join(tmpdir(), "pva-late-")), mkdtempSync(join(tmpdir(), "pva-late-"))];
      try {
        await seed(apart);
        await seed(library);
        await make(apart, "The person's");
        writeFileSync(join(apart, ...dir, "settings.yaml"), "agent:\n  mode: restricted\n");
        let asked = 0;
        let came = false;
        disk.asked = () => {
          asked += 1;
          if (asked !== step) return;
          // As the route does it: refused by the system once the tool has something there.
          try { renameSync(join(apart, ...dir), join(library, ...dir)); came = true; } catch { /* the tool's */ }
        };
        const result = await askedThrough({ by: "agent", entry: "a test" }, () => make(library, "The tool's"));
        disk.asked = null;
        if (asked < step) break;
        const mark = result.createdFiles.includes(join(...dir, dir.length === 1 ? "channel.json" : dir.length === 3 ? "series.json" : "episode.json"));
        expect([step, result.createdFiles.length === 0, mark, result.late?.code]).toEqual([step, came, !came, came ? "made-meanwhile" : undefined]);
        expect(readFileSync(join(library, ...dir, ".workspace/metadata.json"), "utf-8")).toContain(came ? "The person's" : "The tool's");
        if (came) {
          late += 1;
          expect(readFileSync(join(library, ...dir, "settings.yaml"), "utf-8")).toBe("agent:\n  mode: restricted\n");
        }
      } finally {
        disk.asked = null;
        for (const each of [apart, library]) rmSync(each, { recursive: true, force: true });
      }
    }
    expect(late).toBeGreaterThan(3);
    // One that was there before the tool was asked is no more than that.
    await make(root, "The person's");
    expect((await make(root, "The tool's")).late).toBeUndefined();
  });
});

it.each([
  ["a channel", KINDS.channel.dir, KINDS.channel.make],
  ["a series", KINDS.series.dir, KINDS.series.make],
  ["an episode", ["harbour", "series", "tides", "episodes", "one"], (at: string, title: string) => createEpisodeWorkspace({ ...text, title, channel: "harbour", series: "tides", slug: "one" }, at)],
] as const)("%s that lacks a file is given it, and nothing that is there is asked for, though each is a person's", async (_kind, dir, make) => {
  const { createdFiles } = await make(root, "First");
  const settings = join(root, ...dir, "settings.yaml");
  const [lacking, ...there] = [...createdFiles].reverse().filter((file) => !file.endsWith("settings.yaml"));
  for (const file of there) {
    rmSync(join(root, lacking!), { force: true });
    writeFileSync(settings, "agent:\n  mode: restricted\n");
    mkdirSync(join(root, "port/series/kept"), { recursive: true });
    symlinkSync(join(root, file), join(root, "port/series/kept/settings.yaml"));
    const before = readFileSync(join(root, file), "utf-8");
    const result = await askedThrough({ by: "agent", entry: "a test" }, () => make(root, "Second"));
    expect([result.createdFiles, result.existingFiles.includes(file), result.late], file).toEqual([[lacking], true, undefined]);
    expect([readFileSync(join(root, file), "utf-8"), readFileSync(settings, "utf-8")]).toEqual([before, "agent:\n  mode: restricted\n"]);
    rmSync(join(root, "port"), { recursive: true });
  }
});
