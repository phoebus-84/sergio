// A process that takes steps of a scene's cut back, for cut-history.test.ts.
// It waits for the `go` file so that every asker starts in the same instant.
//   <root> <film> <scene> <name> <count>    count undos, naming no revision

import { existsSync } from "node:fs";
import { join } from "node:path";
import { FilmError, sceneUnit, undoCut } from "../src/index.js";

const [root, film, scene, name, count] = process.argv.slice(2) as [string, string, string, string, string];
const ref = sceneUnit(film, scene);

const wait = new Int32Array(new SharedArrayBuffer(4));
while (!existsSync(join(root, "go"))) Atomics.wait(wait, 0, 0, 2);

const taken: number[] = [];
const refused: string[] = [];
for (let i = 0; i < Number(count); i += 1) {
  try {
    taken.push(undoCut(root, ref, { by: "person" }).step.revision);
  } catch (error) {
    refused.push(error instanceof FilmError ? error.code : String(error));
  }
}
process.stdout.write(JSON.stringify({ name, taken, refused }));
