// For unit-space.test.mjs: plan freeing `lessons/physics/tides` of the library
// given, and say what came of it, how long it took and the longest this
// process's own thread was held meanwhile. As the user whose id is given, when one is.

import { performance } from "node:perf_hooks";

const [root, user] = process.argv.slice(2);
const { freeSpace } = await import("../../src/unit-space.mjs");
if (user) { process.setgroups([]); process.setgid(Number(user)); process.setuid(Number(user)); }
let held = 0, last = performance.now(), going = true;
const beat = () => {
  const now = performance.now();
  held = Math.max(held, now - last);
  last = now;
  if (going) setTimeout(beat, 1);
};
beat();
const from = performance.now();
const said = await freeSpace(root, { channel: "lessons", series: "physics", episode: "tides" }, { dryRun: true, keepLast: 1 }, {
  parseYaml: JSON.parse, now: () => Date.now() + 40 * 24 * 60 * 60 * 1000,
}).then((plan) => ({ count: plan.keptVersions.count }), ({ code, message, link }) => ({ code, message, link }));
going = false;
process.stdout.write(JSON.stringify({ ...said, held, took: performance.now() - from }));
