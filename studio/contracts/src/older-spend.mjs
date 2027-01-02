// ---------------------------------------------------------------------------
// The older spend of a unit, taken in before the agent touches the file it is in
// ---------------------------------------------------------------------------
// What was spent before there was a ledger is in `assets/manifest.json`, a file
// of the unit's that the agent writes as part of its work. The journal takes in
// what it says once (`carryOlder`, ADR-0115), and then the file says
// nothing. So that what is taken in is what was there and not what the agent
// made of it, it is taken in before any change of the agent's to that file, or
// to the folder it is in: by the doors every such change asks (doors.mjs), and by
// the file routes.
//
// Which unit a change is of is told by the real place it is made at. A unit whose
// `assets` is kept elsewhere, through a link, is taken in at the agent's first
// change of anything: where the link leads is then nothing to it.
// ---------------------------------------------------------------------------

import { lstatSync, mkdirSync } from "node:fs";
import * as path from "node:path";
import { textHeld } from "./budget-said.mjs";
import { guardedName } from "./engine-records.mjs";
import { JOURNAL_LONGEST, mostOf, readHeldTextSync } from "./held-files.mjs";
import { JOURNAL_FULL, JOURNAL_RELATIVE_PATH, addLineNow, buildJournalEvent, parseJournal } from "./journal.mjs";
import { SELF } from "./layout.mjs";
import { someLineSync, whyNotRead } from "./regular-file.mjs";

export const CURRENCY = /^[A-Z]{3}$/;

export function isMoney(value) {
  return !!value && typeof value === "object" &&
    typeof value.currency === "string" && CURRENCY.test(value.currency) &&
    Number.isSafeInteger(value.micros) && value.micros >= 0;
}

export const MANIFEST = "assets/manifest.json";
const NO_MANIFEST = { NOT_A_REGULAR_FILE: "it is a link, or no file", FILE_TOO_LARGE: "it is larger than any manifest" };

/**
 * Costs older productions wrote into `assets/manifest.json`. Nothing in the
 * current tree writes them, but money already spent must not read as $0 —
 * so they count as spent, and are reported apart from the journal's figures.
 *
 * It is a file of the unit's like any other, so it is asked once: before
 * the agent first changes it, at the first look at the budget, or at the first
 * reservation, whichever comes first, what it says goes into the journal
 * (`spend-carried`; a reservation says on its own line that there was nothing,
 * `older: "none"`), and from then on the journal answers (ADR-0115). A cost that is no money, whole and from 0 up,
 * is an attempt whose cost is not known. Null when it says nothing of any; a
 * file that is there and cannot be read throws.
 */
export function legacyNow(episodeDir) {
  const file = path.join(episodeDir, "assets", "manifest.json");
  let manifest;
  try {
    // Its folder may be kept elsewhere, by a link; the file itself is no link, or what it leads to could be changed by another name.
    if (lstatSync(file).isSymbolicLink()) throw new Error("it is a link, or no file");
    manifest = JSON.parse(readHeldTextSync("assets", file));
  } catch (e) {
    if (e?.code === "ENOENT" || e?.code === "ENOTDIR") return null;
    // The system's own message names where the file is on the machine: its code is what is said of it.
    const why = NO_MANIFEST[e?.code] ?? e?.code ?? e?.message ?? String(e);
    throw Object.assign(new Error(`What was spent before the ledger cannot be told: ${MANIFEST} cannot be read (${why}); a person mends it, or takes it away if nothing was`), { why });
  }
  return spendOf(manifest);
}

/** What a manifest says was spent; null when it says nothing of any. */
function spendOf(manifest) {
  const byCurrency = {};
  let costed = 0;
  let uncosted = 0;
  for (const group of Array.isArray(manifest?.assets) ? manifest.assets : []) {
    for (const attempt of Array.isArray(group?.attempts) ? group.attempts : []) {
      const raw = attempt?.cost;
      const cost = raw && typeof raw === "object" ? { currency: raw.currency ?? "USD", micros: raw.micros } : null;
      const sum = isMoney(cost) ? (byCurrency[cost.currency] ?? 0) + cost.micros : NaN;
      if (Number.isSafeInteger(sum)) {
        byCurrency[cost.currency] = sum;
        costed++;
      } else {
        uncosted++;
      }
    }
  }
  return costed + uncosted === 0 ? null : { byCurrency, costed, uncosted };
}

/** Whether what is about to be written as such a file says that something was spent, or cannot be told to say nothing: longer than one is read for, it cannot. */
export function saysSpend(content) {
  if (Buffer.byteLength(content) > mostOf("assets")) return true;
  try {
    return spendOf(JSON.parse(textHeld(content))) !== null;
  } catch {
    return true;
  }
}

/** What a journal says was spent before it: null for nothing, undefined while nothing was reserved since it says so (`readLegacySpend` answers then). */
export function olderIn(events) {
  for (const { type, data } of events) {
    if (type === "spend-reserved" && data?.older === "none") return null;
    if (type !== "spend-carried") continue;
    const count = (value) => (Number.isSafeInteger(value) && value >= 0 ? value : 0);
    const byCurrency = Object.fromEntries(Object.entries(data?.byCurrency ?? {}).filter(([currency, micros]) => isMoney({ currency, micros })));
    return { byCurrency, costed: count(data?.costed), uncosted: count(data?.uncosted) };
  }
  return undefined;
}

/**
 * Take what was spent before the ledger into the journal of the unit at
 * `episodeDir`, where that is not done yet; with `always`, that there was
 * nothing too. At once, for who is about to change the file, or first reads the
 * budget. It takes no lock: of two lines the first counts, and a reservation
 * under way reads the journal again once it has read the file. Throws when the
 * file cannot be read, or the line not written.
 */
export function carryOlder(episodeDir, episode, { always = false } = {}) {
  const journal = path.join(episodeDir, JOURNAL_RELATIVE_PATH);
  try {
    // The first line that says it is the one that counts: nothing after it is read.
    if (someLineSync(journal, (line) => olderIn(parseJournal(line)) !== undefined, { maxBytes: JOURNAL_LONGEST })) return;
  } catch (e) {
    if (e?.code !== "ENOENT") throw Object.assign(new Error(`${JOURNAL_RELATIVE_PATH.split(path.sep).join("/")} cannot be read: ${whyNotRead(e)}`, { cause: e }), { code: e?.code });
  }
  const found = legacyNow(episodeDir);
  if (!found && !always) return;
  const line = buildJournalEvent({ type: "spend-carried", actor: "system", episode, data: { from: MANIFEST, ...(found ?? { byCurrency: {}, costed: 0, uncosted: 0 }) } });
  mkdirSync(path.dirname(journal), { recursive: true });
  if (addLineNow(episodeDir, line) !== null) throw new Error(JOURNAL_FULL);
}

// ── What a change would touch ───────────────────────────────────────────────

/** The levels whose folder has a ledger, or may have: a series and a channel have none of their own. */
const WITH_LEDGER = new Set(["episode", "film", "scene", "shot"]);
export const hasLedger = (level) => WITH_LEDGER.has(level.kind);

/** Of a look: the units by where they really are, and those whose `assets` is a link. Told once for a look. */
const seen = new WeakMap();
function unitsOf(look) {
  if (!seen.has(look)) {
    const units = [...look.levels.values()].filter(hasLedger);
    const isLink = ({ disk, real }) => [...(disk.listed.get(real) ?? [])].some(([name, kind]) => kind === "link" && guardedName(name) === "assets");
    seen.set(look, { byReal: new Map(units.map((unit) => [look.disk.key(unit.real), unit])), linked: units.filter(isLink) });
  }
  return seen.get(look);
}

/** The unit a level is, as a journal names it. */
function refOf(look, { place }) {
  const [channel, , series = SELF, , episode = SELF] = path.relative(look.root, place).split(path.sep);
  return { channel, series, episode };
}

/**
 * Take in the older spend that a change at the real place `real` would touch,
 * before it is made: what is there, or that there is nothing. Of a change that
 * brings no spend (`brings` false: what goes, an empty folder, a file that says
 * nothing was spent), only what is there: nothing it leaves could be taken for
 * older spend, and a unit that is being made, which a look may see half made, is
 * given no journal by what its making writes. Where `brings` is asked, it is of
 * a change that touches a unit alone. Throws, and the change is not to be made,
 * when what is there cannot be read.
 */
export function carryTouched(look, real, { brings = true } = {}) {
  const { byReal, linked } = unitsOf(look);
  const name = guardedName(path.basename(real));
  const folder = path.dirname(real);
  const unit = name === "assets" ? folder : name === "manifest.json" && guardedName(path.basename(folder)) === "assets" ? path.dirname(folder) : null;
  const touched = unit === null ? undefined : byReal.get(look.disk.key(unit));
  const units = touched ? [...linked, touched] : linked;
  if (units.length === 0) return;
  const always = typeof brings === "function" ? brings() : brings;
  for (const each of units) carryOlder(each.real, refOf(look, each), { always });
}

/** Take in the older spend of every unit the folder at the real place `real` is, or holds, before it is moved: at its new place a unit may be none for a while, and its file any other. Throws as `carryTouched` does. */
export function carryMoved(look, real) {
  for (const unit of look.levels.values()) if (hasLedger(unit) && look.disk.holds(real, unit.real)) carryOlder(unit.real, refOf(look, unit));
}
