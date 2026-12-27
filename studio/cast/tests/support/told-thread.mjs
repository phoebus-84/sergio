// A thread that reads no YAML and waits for no clock: its text says what the
// record cost, in milliseconds, and what comes of it: "60 fine", "60 broken",
// "60 long" for a record too long to keep; "never" is one that gives no answer,
// "hold" one that gives it when "go" is written in the cells it was begun with.

import { parentPort, workerData } from "node:worker_threads";

const cells = new Int32Array(workerData.cells);
let read = 0;
parentPort.on("message", ({ kind, text }) => {
  const [took, how] = text.split(" ");
  if (took === "never") return;
  if (took === "hold") Atomics.wait(cells, 0, 0);
  const fine = how !== "broken";
  read += 1;
  parentPort.postMessage({
    said: { kind, manifest: fine ? { name: "Fox", read } : null, problems: fine ? [] : [{ code: "yaml", path: "$", message: "broken" }], written: how === "long" ? 20_000 : 10 },
    took: took === "hold" ? 0 : Number(took),
  });
});
if (!workerData.silent) parentPort.postMessage("ready");
