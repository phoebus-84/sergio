// What is written of a project's measures and proxies (workspace/media-store.ts):
// each write asked for by a look of its own, for nobody, whatever request it is
// part of; and none made again where the project was, once it went.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { putFile } from "@studio/contracts/src/guarded-write.mjs";
import { movesFile } from "@studio/contracts/src/library-moves.mjs";
import { StoreGone, dropHalfMade, folderForMeasure, placeForFfmpeg, putMeasure, putPart, putProxy, replaceMeasure } from "../src/workspace/media-store.js";

let root: string;
let store: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "gw-media-store-"));
  store = join(root, "acme", ".cache", "media");
  mkdirSync(store, { recursive: true });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** Every write, once, as a file measured, given a sheet and a proxy, and measured again has them. */
async function all(): Promise<void> {
  const at = (...names: string[]) => join(store, ...names);
  await folderForMeasure(root, store, at("half"));
  writeFileSync(at("half", "measure.json"), "1");
  await putMeasure(root, store, at("half"), at("h"));
  await placeForFfmpeg(root, store, at("h", "sheet.part"));
  writeFileSync(at("h", "sheet.part"), "sheet");
  await putPart(root, store, at("h", "sheet.part"), at("h", "sheet.jpg"));
  await placeForFfmpeg(root, store, at("part.mp4"));
  writeFileSync(at("part.mp4"), "film");
  await putProxy(root, store, at("part.mp4"), at("h", "proxy.mp4"), at("h", "proxy.json"), (file) => `of ${readFileSync(file, "utf-8")}`);
  await folderForMeasure(root, store, at("again"));
  writeFileSync(at("again", "measure.json"), "2");
  await replaceMeasure(root, store, at("again"), at("h"), ["proxy.mp4", "proxy.json"]);
  await folderForMeasure(root, store, at("left"));
  await dropHalfMade(root, store, at("left"));
}

describe("the store of a project's measures and proxies", () => {
  it("is written for nobody, part of an agent's request or a person's as of none", async () => {
    // The count of the library's moves cannot be told here: whatever the agent asked to write is refused.
    const moves = movesFile(root);
    rmSync(moves, { force: true });
    mkdirSync(moves, { recursive: true });
    await expect(askedThrough({ by: "agent", entry: "a tool" }, () => atTheDoors(root, () => putFile(join(root, "acme", "notes.md"), "x")))).rejects.toMatchObject({ code: "FILE_BUSY" });
    for (const by of ["agent", "human", undefined] as const) {
      await (by ? askedThrough({ by, entry: "GET /media" }, all) : all());
      expect(readdirSync(store), String(by)).toEqual(["h"]);
      expect(readdirSync(join(store, "h")).sort(), String(by)).toEqual(["measure.json", "proxy.json", "proxy.mp4"]);
      expect([readFileSync(join(store, "h", "measure.json"), "utf-8"), readFileSync(join(store, "h", "proxy.json"), "utf-8")], String(by)).toEqual(["2", "of film"]);
      rmSync(join(store, "h"), { recursive: true });
    }
  });

  it("gives FFmpeg a place where nothing is: what stands there is taken away, and what a link leads to stays as it is", async () => {
    const beside = mkdtempSync(join(tmpdir(), "gw-media-beside-"));
    try {
      const targets = [join(root, "acme", "settings.yaml"), join(root, "acme", "not-there.yaml"), join(beside, "file"), join(beside, "not-there")];
      const seen = () => targets.map((file) => (existsSync(file) ? readFileSync(file, "utf-8") : null));
      writeFileSync(targets[0]!, "agent: {}\n");
      writeFileSync(targets[2]!, "outside");
      const was = seen();
      for (const by of ["agent", "human"] as const) {
        for (const target of targets) {
          const place = join(store, "part.mp4");
          symlinkSync(target, place);
          await askedThrough({ by, entry: "GET /media" }, () => placeForFfmpeg(root, store, place));
          expect(lstatSync(place, { throwIfNoEntry: false }), target).toBeUndefined();
          expect(seen(), target).toEqual(was);
        }
      }
    } finally {
      rmSync(beside, { recursive: true, force: true });
    }
  });

  it("makes nothing again where the project was, once it went", async () => {
    const made = join(root, "made");
    mkdirSync(made);
    writeFileSync(join(made, "x"), "x");
    rmSync(join(root, "acme"), { recursive: true });
    const [file, dir] = [join(store, "h", "proxy.mp4"), join(store, "h")];
    for (const [what, work] of Object.entries({
      place: () => placeForFfmpeg(root, store, join(store, "part.mp4")), folder: () => folderForMeasure(root, store, join(store, "half")),
      part: () => putPart(root, store, join(made, "x"), file), measure: () => putMeasure(root, store, made, dir),
      proxy: () => putProxy(root, store, join(made, "x"), file, join(dir, "proxy.json"), () => "x"), again: () => replaceMeasure(root, store, made, dir, []),
    })) await expect(work(), what).rejects.toBeInstanceOf(StoreGone);
    await dropHalfMade(root, store, join(store, "half"));
    expect(existsSync(dirname(dirname(store)))).toBe(false);
    expect(readFileSync(join(made, "x"), "utf-8")).toBe("x");
  });
});
