// ---------------------------------------------------------------------------
// How many reservations a journal has open
// ---------------------------------------------------------------------------
// What was put aside can always be closed: near the end of a journal, whoever
// adds a line that closes none leaves room for each reservation still open
// (journal.mjs). They are counted here, at once, of a journal alone that is
// long enough for it to matter. What was read of one is remembered, so that the
// next that asks reads only what was added since.
// ---------------------------------------------------------------------------

import { closeSync, fstatSync, readSync } from "node:fs";
import { openRegularFileSync } from "./regular-file.mjs";

const PIECE = 1024 * 1024;
const MONEY = Buffer.from('"spend-');
/** What was read of a journal, by its path: as far as its last whole line, and what was open there. */
const known = new Map();
const MOST_KNOWN = 16;

function take(line, { open, closed }) {
  if (line.indexOf(MONEY) < 0) return;
  let event;
  try {
    event = JSON.parse(line.toString("utf-8"));
  } catch {
    return; // no ledger with such a line is settled in until a person mends it (budget.mjs)
  }
  const id = event?.data?.reserveId;
  if (typeof id !== "string") return;
  if (event.type === "spend-reserved") {
    if (!closed.has(id)) open.add(id);
  } else if ((event.type === "spend-settled" || event.type === "spend-released") && open.delete(id)) closed.add(id);
}

/** How many reservations are open in the journal at `file`; 0 where there is none. `held`: the file, where whoever asks has it open. */
export function openIn(file, held = null) {
  let fd = held;
  try {
    fd ??= openRegularFileSync(file);
  } catch (error) {
    if (error.code === "ENOENT") return 0;
    throw error;
  }
  try {
    const { dev, ino, size } = fstatSync(fd);
    let at = known.get(file);
    if (!at || at.dev !== dev || at.ino !== ino || at.read > size) at = { dev, ino, read: 0, open: new Set(), closed: new Set() };
    known.delete(file);
    known.set(file, at);
    if (known.size > MOST_KNOWN) known.delete(known.keys().next().value);
    const piece = Buffer.allocUnsafe(PIECE);
    let begun = [];
    for (let from = at.read; from < size;) {
      const read = readSync(fd, piece, 0, Math.min(PIECE, size - from), from);
      if (read === 0) break;
      let start = 0;
      for (let end = piece.indexOf(0x0a); end >= 0 && end < read; end = piece.indexOf(0x0a, start)) {
        const rest = piece.subarray(start, end);
        take(begun.length === 0 ? rest : Buffer.concat([...begun, rest]), at);
        begun = [];
        start = end + 1;
        at.read = from + start;
      }
      if (start < read) begun.push(Buffer.from(piece.subarray(start, read)));
      from += read;
    }
    return at.open.size;
  } finally {
    if (held === null) closeSync(fd);
  }
}
