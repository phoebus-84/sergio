// A thread that reads no YAML: its text says how long it takes and what comes of it,
// "<ms> fine" or "<ms> broken", and "never" is one that gives no answer.

import { parentPort } from "node:worker_threads";

parentPort.on("message", ({ kind, text }) => {
  const [ms, how] = text.split(" ");
  if (ms === "never") return;
  setTimeout(() => parentPort.postMessage({ kind, manifest: how === "fine" ? { name: "Fox" } : null, problems: how === "fine" ? [] : [{ code: "yaml", path: "$", message: "broken" }], written: 1 }), Number(ms));
});
parentPort.postMessage("ready");
