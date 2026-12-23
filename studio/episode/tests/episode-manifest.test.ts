// An episode's own record (ADR-0098): what its files hold, changed together or
// not at all. What the gateway's routes make of it is held there.

import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { changeEpisodeManifest, newEpisodeLayout, readEpisodeManifest } from "../src/index.js";

const REF = { channel: "harbour", series: "tides", episode: "spring" };
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

function library() {
  const root = mkdtempSync(join(tmpdir(), "episode-manifest-"));
  roots.push(root);
  const dir = join(root, "harbour", "series", "tides", "episodes", "spring");
  const { folders, files } = newEpisodeLayout({ channel: "harbour", series: "tides", slug: "spring", title: "Spring", description: "High water." });
  for (const folder of folders) mkdirSync(join(dir, folder), { recursive: true });
  for (const [name, content] of files) writeFileSync(join(dir, name), content);
  return { root, dir };
}

describe("an episode's record", () => {
  it("is whole and says one thing the day the episode is made, and every file has its folder among the folders", async () => {
    const { root } = library();
    expect(await readEpisodeManifest(root, REF)).toMatchObject({ title: "Spring", description: "High water.", problems: [] });
    const { folders, files } = newEpisodeLayout({ channel: "c", series: "s", slug: "e", title: "E", description: "" });
    for (const [name] of files) expect([".", ...folders]).toContain(dirname(name));
    for (const folder of folders) expect([".", ...folders.slice(0, folders.indexOf(folder))]).toContain(dirname(folder));
  });

  it("says a file that calls the episode otherwise, and a change of its title brings it in step", async () => {
    const { root, dir } = library();
    writeFileSync(join(dir, "episode.json"), JSON.stringify({ title: "Neap", description: "High water.", mine: 1 }));
    const read = await readEpisodeManifest(root, REF);
    expect(read).toMatchObject({ title: "Neap", identity: { title: "Spring" } });
    expect(read.problems.map(({ file, code }) => [file, code])).toEqual([["episode.yaml", "differs"], [".workspace/metadata.json", "differs"]]);
    const { answer, keys } = await changeEpisodeManifest(root, REF, { title: "Neap" }, { expectedHash: read.hash });
    expect(answer).toMatchObject({ manifest: { title: "Neap", mine: 1 }, identity: { title: "Neap" }, problems: [] });
    // The files were brought in step; what the episode is called did not change.
    expect(keys).toEqual([]);
  });

  it.skipIf(process.getuid?.() === 0)("is left as it was when one of its files cannot be written", async () => {
    const { root, dir } = library();
    const before = readFileSync(join(dir, "episode.json"), "utf-8");
    chmodSync(join(dir, ".workspace"), 0o500);
    try {
      await expect(changeEpisodeManifest(root, REF, { title: "Neap" })).rejects.toThrow();
    } finally {
      chmodSync(join(dir, ".workspace"), 0o700);
    }
    expect(readFileSync(join(dir, "episode.json"), "utf-8")).toBe(before);
    expect(readdirSync(dir).filter((name) => name.includes("sergio-"))).toEqual([]);
  });

  it("leaves a folder where a file of it goes, says it, and changes the others", async () => {
    const { root, dir } = library();
    // A folder where a file of the record goes: read as unreadable, never written over.
    rmSync(join(dir, "episode.yaml"));
    mkdirSync(join(dir, "episode.yaml"));
    const { answer } = await changeEpisodeManifest(root, REF, { title: "Neap" });
    expect(answer).toMatchObject({ title: "Neap", problems: [{ file: "episode.yaml", code: "unreadable" }] });
    expect(readdirSync(dir).filter((name) => name.includes("sergio-"))).toEqual([]);
  });
});
