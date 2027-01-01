// For journal-room.test.mjs: one line added to the journal of the unit at the
// folder given, by a process of its own, once it is told to. Its input is the
// event, then a word; it says "ready", and then whether the line is there.

import { createInterface } from "node:readline";
import { appendJournalEvent } from "../../src/journal.mjs";

const given = createInterface({ input: process.stdin })[Symbol.asyncIterator]();
const event = JSON.parse((await given.next()).value);
console.log("ready");
await given.next();
console.log((await appendJournalEvent(process.argv[2], event)) !== null);
