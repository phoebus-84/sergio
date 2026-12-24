// The tool that ensures a unit, when the gateway's route gives the same unit
// its name at that instant (#353): the route renames a whole folder onto the
// empty one the tool has just made (ADR-0098). A create already under way in
// the folder replaced is answered ENOENT, with the unit there. The instant is
// a matter of microseconds, so it is brought about here, at the create.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createChannelWorkspace, createEpisodeWorkspace, createSeriesWorkspace } from "../src/workspace-authoring.js";

/** What comes before a create of a file: it may refuse it, as the system would. */
const disk = vi.hoisted(() => ({ before: null as ((target: string) => void) | null }));
vi.mock("@studio/contracts/src/guarded-write.mjs", async (original) => {
  const real = await original<typeof import("@studio/contracts/src/guarded-write.mjs")>();
  return { ...real, putFile: (target: string, ...rest: [string, object?]) => { disk.before?.(target); return real.putFile(target, ...rest); } };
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
