// The watch a run apart keeps on the process that started it (ADR-0093), in a
// thread of its own, since the tool holds the main one: when the gateway is
// gone, however it went, the run and all it started end with it.

import { workerData } from "node:worker_threads";
import { endTree } from "./process-tree.mjs";

const { parent } = workerData;

const gone = () => {
  if (process.platform !== "win32") return process.ppid !== parent;
  try {
    process.kill(parent, 0);
    return false;
  } catch {
    return true;
  }
};

setInterval(() => { if (gone()) void endTree(process.pid); }, 500);
