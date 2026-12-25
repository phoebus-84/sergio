// Beside moves that never end, a model is not released: what is on record of
// its character is as it was, and it is released when it is asked for again
// (contracts doors.mjs `inOneGo`).

import { afterAll, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCharacter } from "@studio/cast";
import { refusedBeside } from "../../contracts/scripts/lib/moves-beside.mjs";
import { registerReleaseTools } from "../src/release-tools.js";
import { BIPED, rigGlb } from "./fixtures/rig-glb.js";

const saved = process.env.AVG_LIBRARY_ROOT;
const roots: string[] = [];
afterAll(() => {
  roots.forEach((root) => rmSync(root, { recursive: true, force: true }));
  if (saved === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = saved;
});

it("a rig", async () => {
  const make = () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "release-moves-")));
    roots.push(root);
    const models = join(root, "chan/series/s/episodes/e/assets/models");
    mkdirSync(models, { recursive: true });
    const rig = rigGlb(BIPED);
    writeFileSync(join(models, "guide.glb"), rig);
    writeFileSync(join(models, "guide.poses.png"), "the pose sheet");
    writeFileSync(join(models, "guide.sheet.json"), JSON.stringify({
      version: 1, rigFile: "guide.glb", rigSha256: createHash("sha256").update(rig).digest("hex"), faces: "+z", rig: { bones: 11, vertices: 11, edges: 45000, skeleton: "biped" },
      poses: { sheet: "guide.poses.png", list: [{ name: "rest", strained: 0, torn: 0 }] }, clips: [],
    }));
    createCharacter(root, ["chan"], { id: "guide", name: "The Guide" });
    process.env.AVG_LIBRARY_ROOT = root;
    return root;
  };
  const release = async () => {
    const tools: { execute: (...asked: unknown[]) => Promise<unknown> }[] = [];
    registerReleaseTools({ registerTool: (tool: never) => tools.push(tool) } as never);
    await tools[0]!.execute("call", { channel: "chan", series: "s", episode: "e", modelPath: "assets/models/guide.glb", character: "guide" });
  };
  const { code, left, again } = await refusedBeside({ make, run: release });
  expect({ code, again }).toEqual({ code: "FILE_BUSY", again: null });
  // The folders it is to be in, empty.
  expect(left.filter((name) => !/^chan\/characters\/guide\/forms(\/rig)?$/.test(name))).toEqual([]);
});
