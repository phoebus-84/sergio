// For unit-space.test.mjs: free space of the film in the library given, and be killed at the step given.

import fs from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";

const [root, step] = process.argv.slice(2);
const die = () => process.kill(process.pid, "SIGKILL");
const real = { rm: fsp.rm, writeSync: fs.writeSync };
const isVersion = (file) => /__[0-9a-f]{16}$/.test(String(file));
fsp.rm = async (file, options) => {
  if (step === "before-bytes" && isVersion(file)) die();
  await real.rm(file, options);
  if (step === "after-bytes" && isVersion(file)) die();
};
// The line is the one thing put in a file so.
fs.writeSync = (...args) => {
  if (step === "before-line") die();
  const written = real.writeSync(...args);
  if (step === "after-line") die();
  return written;
};
syncBuiltinESMExports();

const { freeSpace } = await import("../../src/unit-space.mjs");
await freeSpace(root, { channel: "tide", series: "_", episode: "_" }, { dryRun: false, keepLast: 1, previews: true }, {
  origin: "human", parseYaml: JSON.parse, correlationId: "step_1", now: () => Date.now() + 40 * 24 * 60 * 60 * 1000,
});
