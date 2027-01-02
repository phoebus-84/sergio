// For journal-aside.test.mjs: set the journal of a unit aside, and be killed at
// the step given: "made" (the new one is written), "named" (the old one has its
// second name), or never.
//   <library> <channel/series/episode> <step>

import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const [root, unit, step] = process.argv.slice(2);
const real = { linkSync: fs.linkSync, renameSync: fs.renameSync };
const die = () => process.kill(process.pid, "SIGKILL");
fs.linkSync = (...given) => { if (step === "made") die(); return real.linkSync(...given); };
fs.renameSync = (...given) => { if (step === "named" && String(given[1]).endsWith("events.jsonl")) die(); return real.renameSync(...given); };
syncBuiltinESMExports();

const { setJournalAside } = await import("../../src/journal-aside.mjs");
const { historyPath } = await import("../../src/layout.mjs");
const { peopleOf } = await import("../../src/people.mjs");
const [channel, series, episode] = unit.split("/");
const ref = { channel, series, episode };
console.log("ready");
console.log(JSON.stringify(await setJournalAside(root, historyPath(root, ref), ref, { people: peopleOf(root, channel, { key: "k" }) })));
