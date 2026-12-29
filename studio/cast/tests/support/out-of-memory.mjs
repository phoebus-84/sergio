// Run by a test in a process of its own, without NODE_OPTIONS, which could lift a
// thread's limit: a record that takes more memory than its thread has, and one after it.

import { LIMITS, TIMES, readRecord } from "../../dist/record-reader.js";

LIMITS.maxOldGenerationSizeMb = 32;
// How fast the machine is decides nothing here.
Object.assign(TIMES, { quick: 600_000, middle: () => 600_000, ready: 600_000 });
const HEAD = "apiVersion: studio.video/v1alpha1\nkind: Character\nid: fox\nname: Fox\n";
const read = (text) => readRecord({ kind: "character", id: "fox", text }, { ms: 600_000, waitMs: 600_000 }).then(({ manifest }) => manifest.name, (error) => error.why);
const said = [await read(`${HEAD}tags: [${"1,".repeat(125_000)}]\n`), await read(HEAD)];
process.stdout.write(JSON.stringify(said));
