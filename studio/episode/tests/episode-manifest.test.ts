// An episode's own record (ADR-0098): what its files hold, changed together or
// not at all. What the gateway's routes make of it is held there.

import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

/** The rename, counted from 1, that the system fails; 0 for none. By a fault and not by permissions, which root has. */
const fault = vi.hoisted(() => ({ at: 0 }));
vi.mock("node:fs", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return {
    ...actual,
    renameSync: (...args: Parameters<typeof actual.renameSync>) => {
      if (fault.at > 0 && (fault.at -= 1) === 0) throw Object.assign(new Error("EIO: i/o error, rename"), { code: "EIO" });
      return actual.renameSync(...args);
    },
  };
});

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

  it("says which places it uses, in episode.json alone, and stays as it was when they are no list of ids", async () => {
    const { root, dir } = library();
    const files = () => ["episode.json", "episode.yaml", join(".workspace", "metadata.json")].map((name) => readFileSync(join(dir, name), "utf-8"));
    const [, ...others] = files();
    const { answer, keys } = await changeEpisodeManifest(root, REF, { places: ["quay", "cellar"] });
    expect([answer.manifest?.places, keys]).toEqual([["quay", "cellar"], ["places"]]);
    expect(files().slice(1)).toEqual(others);
    expect(await changeEpisodeManifest(root, REF, { places: ["quay", "cellar"] })).toMatchObject({ keys: [], written: false });
    // Another change leaves them.
    expect((await changeEpisodeManifest(root, REF, { title: "Neap" })).answer.manifest?.places).toEqual(["quay", "cellar"]);
    expect((await changeEpisodeManifest(root, REF, { title: "Spring", places: ["quay"] })).keys).toEqual(["places", "title"]);
    const before = files();
    for (const places of [["Quay"], ["quay", "quay"], ["harbour/quay"]]) await expect(changeEpisodeManifest(root, REF, { places })).rejects.toMatchObject({ code: "bad-manifest" });
    expect(files()).toEqual(before);
    for (const none of [null, []]) {
      await changeEpisodeManifest(root, REF, { places: ["quay"] });
      expect((await changeEpisodeManifest(root, REF, { places: none })).answer.manifest).not.toHaveProperty("places");
    }
  });

  for (const nth of [1, 2, 3]) {
    it(`is left as it was when the rename of file ${nth} of 3 fails`, async () => {
      const { root, dir } = library();
      const names = ["episode.json", "episode.yaml", join(".workspace", "metadata.json")];
      const held = () => names.map((name) => readFileSync(join(dir, name), "utf-8"));
      const before = held();
      fault.at = nth;
      await expect(changeEpisodeManifest(root, REF, { title: "Neap" })).rejects.toThrow("EIO");
      expect(fault.at).toBe(0);
      expect(held()).toEqual(before);
      for (const at of [dir, join(dir, ".workspace")]) expect(readdirSync(at).filter((name) => name.includes("sergio-"))).toEqual([]);
      // And one that was not there is not there after.
      rmSync(join(dir, "episode.json"));
      fault.at = nth;
      await expect(changeEpisodeManifest(root, REF, { title: "Neap" })).rejects.toThrow("EIO");
      expect(readdirSync(dir)).not.toContain("episode.json");
    });
  }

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
