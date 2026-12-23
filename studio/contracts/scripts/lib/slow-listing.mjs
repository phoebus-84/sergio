// For unit-space.test.mjs, preloaded in a process and in its workers: one folder
// (SLOW_FOLDER) takes SLOW_MS to be listed, by whichever call lists it, as on a
// disk that does not answer.

import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const slow = (at) => String(at).endsWith(process.env.SLOW_FOLDER);
const listNow = fs.readdirSync;
fs.readdirSync = (at, ...rest) => {
  if (slow(at)) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, Number(process.env.SLOW_MS));
  return listNow(at, ...rest);
};
const listAfter = fs.readdir;
fs.readdir = (at, ...rest) => (slow(at) ? setTimeout(() => listAfter(at, ...rest), Number(process.env.SLOW_MS)) : listAfter(at, ...rest));
const list = fs.promises.readdir;
fs.promises.readdir = async (at, ...rest) => {
  if (slow(at)) await new Promise((resolve) => setTimeout(resolve, Number(process.env.SLOW_MS)));
  return list(at, ...rest);
};
syncBuiltinESMExports();
