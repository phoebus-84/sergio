// What one whole reading of a journal holds, in MiB: in a process that does nothing else.
//   <file>

import { readHeldText } from "@studio/contracts/src/held-files.mjs";
import { parseJournal } from "@studio/contracts/src/journal.mjs";

const most = () => process.resourceUsage().maxRSS / 1024;
const before = most();
const events = parseJournal(await readHeldText("journal", process.argv[2]));
console.log(JSON.stringify({ held: most() - before, events: events.length }));
