// For the tests of a disk that does not answer: begun in the thread that looks
// at a library (look-thread.mjs), before it. A call on what is under a folder
// named `silent-disk` never returns, as on such a disk, while the file `silent`
// beside that folder is there: it holds its thread, and no other.

import fs from "node:fs";
import { dirname } from "node:path";

const cell = new Int32Array(new SharedArrayBuffer(4));
const existsSync = fs.existsSync;
for (const name of ["lstatSync", "readdirSync", "readlinkSync"]) {
  const call = fs[name];
  fs[name] = (at, ...rest) => {
    const named = String(at);
    const i = named.indexOf("/silent-disk");
    if (i >= 0) while (existsSync(`${dirname(named.slice(0, i + 12))}/silent`)) Atomics.wait(cell, 0, 0, 5);
    return call(at, ...rest);
  };
}
