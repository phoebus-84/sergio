import { test } from "node:test";
import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkMakeFaceRequest, faceSheetCells, makeFace } from "../src/face-make.js";

// A Blender that does what face-make.py does to the output directory, or fails as it would.
async function fixture(t: { after: (fn: () => Promise<void>) => void }) {
  const root = await mkdtemp(join(tmpdir(), "face make "));
  t.after(() => rm(root, { recursive: true, force: true }));
  const binary = join(root, "fake blender.mjs");
  await writeFile(binary, `#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
if (process.argv.includes('--version')) { console.log('Blender 5.2.1'); process.exit(0); }
if (!process.argv.includes('--disable-autoexec') || !process.argv.includes('--factory-startup')) process.exit(8);
if (!process.argv[process.argv.indexOf('--python') + 1].endsWith('face-make.py')) process.exit(9);
const cfg = JSON.parse(readFileSync(process.argv.at(-1), 'utf8'));
if (readFileSync(cfg.path, 'utf8').includes('NO HEAD')) {
  console.log('Traceback (most recent call last):\\nRuntimeError: no head bone found in the rig: no head to draw a face on');
  process.exit(1);
}
mkdirSync(join(cfg.outputDir, 'face'));
for (const file of ['face.json', 'base.png', 'masks.png', 'landmark.png']) writeFileSync(join(cfg.outputDir, 'face', file), 'x');
writeFileSync(join(cfg.outputDir, 'sheet.png'), 'png');
writeFileSync(join(cfg.outputDir, 'sheet.json'), JSON.stringify({
  found: 'painted', cells: cfg.cells.length, faces: cfg.faces, layer: cfg.layer, sheet: 'sheet.png', face: 'face',
  mouths: ['A', 'X'], expressions: ['neutral'], holdsTo: 60, anisotropy: [], coverage: {}, reliefResidual: 1.1,
  measured: { spill: 0, brows: { found: 2, mirrored: 0 } }, notes: [], rigSha256: 'abc',
}));
`);
  await chmod(binary, 0o755);
  const path = join(root, "figure.glb");
  await writeFile(path, "glTF fake");
  return { root, path, options: { blenderPath: binary } };
}

test("a request is refused before Blender starts when it cannot be right", () => {
  assert.throws(() => checkMakeFaceRequest({ path: "a.fbx", outputDir: "/tmp/x" }), /binary glTF/);
  assert.throws(() => checkMakeFaceRequest({ path: "a.glb", outputDir: "/tmp/x", faces: "up" as never }), /faces is one of/);
  assert.throws(() => checkMakeFaceRequest({ path: "a.glb", outputDir: "/tmp/x", landmarks: { eyes: [[0.3, 0.4], [1.3, 0.4]] } }), /landmarks are shares of the front picture/);
  assert.throws(() => checkMakeFaceRequest({ path: "a.glb", outputDir: "/tmp/x", layer: 100 }), /layer is a number of pixels from 512 to 2048/);
  checkMakeFaceRequest({ path: "a.glb", outputDir: "/tmp/x", landmarks: { eyes: [[0.3, 0.45], [0.7, 0.45]], mouth: [0.5, 0.7] } });
});

test("the sheet shows every mouth from two sides, every feeling, nine looks, a blink and four views", () => {
  const cells = faceSheetCells();
  const by = (row: string) => cells.filter((c) => c.row === row);
  assert.deepEqual(by("mouths").map((c) => `${c.name}@${c.yaw}`).slice(0, 2), ["A@0", "B@0"]);
  assert.equal(by("mouths").length, 18);
  assert.equal(by("feelings").length, 8); // six feelings, a blink half shut and shut
  assert.equal(by("looks").length, 9);
  assert.deepEqual(by("views").map((c) => c.yaw), [0, 40, 60, 90]);
  const wide = cells.find((c) => c.name === "D" && c.yaw === 0)!;
  assert.equal(wide.frame.mouth.open, 0.9);
  assert.deepEqual(cells.find((c) => c.name === "up-left")!.frame.gaze, { x: -20, y: 15 });
});

test("makeFace writes the request with its cells, and reads the sheet's report", async (t) => {
  const { root, path, options } = await fixture(t);
  const result = await makeFace({ path, outputDir: join(root, "out"), faces: "+x" }, options);
  assert.equal(result.report.found, "painted");
  assert.equal(result.faceDir, join(root, "out", "face"));
  assert.equal(result.sheetPath, join(root, "out", "sheet.png"));
  const sent = JSON.parse(await readFile(join(root, "out", "request.json"), "utf8"));
  assert.deepEqual([sent.faces, sent.layer, sent.cells.length], ["+x", 1024, faceSheetCells().length]);
});

test("what the script says went wrong is what makeFace says", async (t) => {
  const { root, options } = await fixture(t);
  const headless = join(root, "headless.glb");
  await writeFile(headless, "NO HEAD");
  await assert.rejects(makeFace({ path: headless, outputDir: join(root, "out") }, options), /^Error: no head bone found in the rig/);
});
