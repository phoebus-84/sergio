// The process in which an SVG is read and drawn (drawn.ts starts it). It takes
// the SVG from its input and stays free while a thread does the work, so that it
// ends itself, whatever the thread is at, when its time is over or when its
// input closes, as it does when the process that asked is gone. What it answers
// is an empty line once all that reads and draws is loaded, then a line of JSON,
// and the PNG after it: with no first line, it did not start.

import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";

if (isMainThread) watch(JSON.parse(process.argv[2] ?? ""));
else await work(workerData);

/** @param {{ within: number; bytes: number }} told */
function watch(told) {
  const end = () => process.kill(process.pid, "SIGKILL");
  setTimeout(end, told.within);
  /** @type {Buffer[]} */
  const parts = [];
  let length = 0, working = false;
  /** @param {object} said @param {Uint8Array} [png] */
  const answer = (said, png) => process.stdout.write(Buffer.concat([Buffer.from(`${JSON.stringify(said)}\n`), png ?? new Uint8Array()]), () => process.exit(0));
  const begin = () => {
    working = true;
    const svg = new Uint8Array(Buffer.concat(parts, length));
    parts.length = 0;
    const thread = new Worker(new URL(import.meta.url), { workerData: { ...told, svg }, transferList: [svg.buffer] });
    let started = false;
    thread.on("error", (error) => {
      if (!started) process.exit(1);
      answer({ why: /** @type {{ code?: string }} */ (error).code === "ERR_WORKER_OUT_OF_MEMORY" ? "too-much-memory" : "not-drawn" });
    });
    thread.on("message", (said) => {
      if (said === "started") {
        started = true;
        process.stdout.write("\n");
      } else answer({ why: said.why, leftOut: said.leftOut }, said.png);
    });
  };
  process.stdin.on("data", (part) => {
    parts.push(part);
    length += part.length;
    if (!working && length >= told.bytes) begin();
  });
  process.stdin.on("close", end).on("error", end);
}

/** @param {{ svg: Uint8Array; fit: { width: number } | { side: number }; limits: typeof import("./svg-reading.mjs").LIMITS; most: number }} told */
async function work({ svg, fit, limits, most }) {
  const [{ readSvg, Refused }, { load, render }] = await Promise.all([import("./svg-reading.mjs"), import("./svg-drawing.mjs")]);
  await load();
  parentPort?.postMessage("started");
  try {
    const read = readSvg(Buffer.from(svg.buffer, svg.byteOffset, svg.byteLength), limits);
    parentPort?.postMessage({ leftOut: read.leftOut, png: await render(read.svg, fit, most) });
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    parentPort?.postMessage({ why: error.why });
  }
}
