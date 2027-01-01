// ---------------------------------------------------------------------------
// The spend ledger (avg-91o)
// ---------------------------------------------------------------------------
// An episode's spend is journal records, like everything else that happened to
// it. A paid call RESERVES its estimate before it reaches the provider and
// SETTLES after; a call that never got there is RELEASED. The budget is a
// replay of those three events against the nearest `budget:` in settings.yaml.
//
// There used to be a ledger in the runtime (policy/ledger.ts) with reserve,
// consume and release — on an in-memory object nothing ever created outside
// its tests — and two guards, the CLI's and the gateway's, that answered every
// question with "yes, estimate 0". Meanwhile the money was spent inside Pi's
// tools, which no stage-level guard can see. This module lives in contracts
// because those tools import contracts and nothing else from the studio.
//
// Reserving is check-then-append, and two processes (the gateway's Pi and an
// operator's terminal Pi, say) can both be reserving. The check and the append
// therefore happen under one lock — the `budget` resource in the episode's
// `.locks/`, the same directory, file format and `wx` arbitration the
// runtime's FileLock uses — and the journal is re-read under it.
//
// What this is not: a security boundary. Pi holds FAL_KEY and can reach the
// provider without a reservation, and spend lines are not signed. Both are
// the same-user boundary avg-qr4.8 owns. The ledger keeps the TOOLS honest.
// ---------------------------------------------------------------------------

import { mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { JOURNAL_LONGEST, readHeldText } from "./held-files.mjs";
import { readLock, reclaimLock, releaseLock, takeLock } from "./lock-file.mjs";
import { JOURNAL_FULL, MOST_CLOSING, MOST_OPEN, ROOM_TO_DECIDE, appendJournalEvent, buildJournalEvent, isFarFromFull, journalFull, journalLine, parseJournal, takesDecision, JOURNAL_RELATIVE_PATH, textTooLong, ulid } from "./journal.mjs";
import { budgetSaid, declaresNothing, readSettingsSync } from "./budget-said.mjs";
import { CURRENCY, MANIFEST, carryOlder, isMoney, legacyNow, olderIn } from "./older-spend.mjs";
import { channelPath, seriesPath, episodePath, projectKind, SELF } from "./layout.mjs";

export { budgetSaid, carryOlder };

/** Capabilities that cost money when a stage performs them. */
export const PAID_CAPABILITIES = Object.freeze(["image.generate", "image.edit", "video.generate"]);

/**
 * The capability a rented machine's run is recorded under (ADR-0060), whatever
 * the job: a Blender batch, speech, a render, a workflow on a rented GPU. Its
 * reservation and settlement carry a `detail` (provider, machine, type,
 * region, seconds, price per hour, job, units), and `deriveBudget` lists them.
 */
export const RENTED_MACHINE_CAPABILITY = "machine.rent";

/**
 * A run that belongs to no unit (a library-level batch) is recorded in the
 * library's own ledger: the journal of `<library>/.render/spend`, with the
 * budget, if any, of `<library>/.render/settings.yaml`. Its events name this
 * ref, which is no channel's.
 */
export const LIBRARY_LEDGER_REF = Object.freeze({ channel: ".render", series: "spend", episode: "library" });

export function libraryLedgerDir(root) {
  return path.join(root, ".render", "spend");
}

/**
 * The library ledger's budget: `budget:` in `<library>/.render/settings.yaml`,
 * or none when there is no such file. A file that cannot be read or parsed
 * is an error, not "no budget": a typo must not lift the library's limit.
 */
export async function resolveLibraryBudget(root, parse) {
  const at = { file: ".render/settings.yaml", level: "library" };
  let text;
  try {
    text = readSettingsSync(path.join(root, ".render", "settings.yaml"));
  } catch (e) {
    if (e?.code === "ENOENT") return { envelope: null, from: null, ledgerDir: libraryLedgerDir(root) };
    throw settingsUnreadable(at, notRead(e), e);
  }
  const envelope = declaredIn(text, parse, at);
  return { envelope, from: envelope ? "library" : null, ledgerDir: libraryLedgerDir(root) };
}

/** The lock resource every ledger write takes. */
export const BUDGET_LOCK_RESOURCE = "budget";

const LOCKS_DIR = ".locks";
const JOURNAL = JOURNAL_RELATIVE_PATH.split(path.sep).join("/");
const LOCK_WAIT_MS = 5_000;
const LOCK_POLL_MS = 25;

const RESERVE_ID = /^rsv_[0-9A-HJKMNP-TV-Z]{26}$/;

/** A fresh reservation id, time-ordered like every other journal id. */
export function newReserveId(now = Date.now()) {
  return `rsv_${ulid(now)}`;
}

/**
 * A price in major units (what provider profiles carry: `0.025` dollars) as
 * the integer micros the contracts count money in. Rounded, never truncated:
 * 0.003 * 1e6 is 2999.9999999999995 in floating point.
 */
export function toMicros(amount) {
  if (typeof amount !== "number" || !Number.isFinite(amount) || amount < 0) {
    throw new Error(`A price must be a non-negative number, not ${String(amount)}`);
  }
  return Math.round(amount * 1_000_000);
}

/** `$0.025000`-style text for refusals and reports. */
export function formatMoney(micros, currency) {
  // Six places, then trailing zeros dropped down to cents: $5.00, $0.025.
  const amount = (micros / 1_000_000).toFixed(6).replace(/(\.\d\d\d*?)0+$/, "$1");
  return currency === "USD" ? `$${amount}` : `${amount} ${currency ?? ""}`.trimEnd();
}

// ── The envelope ────────────────────────────────────────────────────────────

/**
 * The budget a parsed settings.yaml declares, or null when it declares none.
 * Top-level `budget: { currency, limitMicros, warnAtMicros? }` — the shape the
 * `/budget` route has always read. A malformed one is null too: a limit we
 * cannot read is not a limit, and inventing one would be worse.
 */
export function envelopeFromSettings(doc) {
  const raw = doc && typeof doc === "object" ? doc.budget : undefined;
  if (!raw || typeof raw !== "object") return null;
  if (!Number.isInteger(raw.limitMicros) || raw.limitMicros < 0) return null;
  const currency = typeof raw.currency === "string" && CURRENCY.test(raw.currency) ? raw.currency : "USD";
  const warn = Number.isInteger(raw.warnAtMicros) && raw.warnAtMicros >= 0 ? raw.warnAtMicros : null;
  return { currency, limitMicros: raw.limitMicros, warnAtMicros: warn };
}

/** The code of a budget that cannot be told: a file is there and cannot be read. A person mends it; asking again changes nothing. */
export const BUDGET_UNREADABLE = "BUDGET_UNREADABLE";
/** The code of a ledger another writer holds: the same request may go through in a moment. */
export const BUDGET_UNAVAILABLE = "BUDGET_UNAVAILABLE";

/**
 * What may be spent, or what was, cannot be told: `file`, by its path inside
 * the library, is there and cannot be read, and `level` is whose it is. The
 * person may be looking at an episode whose own files are fine.
 */
export class BudgetUnreadable extends Error {
  constructor(message, { level, file, cause }) {
    super(message, { cause });
    this.name = "BudgetUnreadable";
    this.code = BUDGET_UNREADABLE;
    if (level && file) Object.assign(this, { level, file, details: { level, file } });
  }
}

const whose = (level) => (level === "library" ? "the library's own" : `the ${level}'s`);
/** Why a file was not read, in words that hold no path of the machine: the system's own message has one. */
const WHY = { NOT_A_REGULAR_FILE: "it is no regular file", FILE_TOO_LARGE: "it is larger than any such file" };
const notRead = (e) => `cannot be read${WHY[e?.code] ? `: ${WHY[e.code]}` : typeof e?.code === "string" ? ` (${e.code})` : ""}`;

function settingsUnreadable({ file, level }, why, cause) {
  return new BudgetUnreadable(`The budget cannot be read: ${file}, ${whose(level)} settings, ${why}. Nothing paid is started until a person mends that file`, { level, file, cause });
}

/** The budget that the text of a settings.yaml declares, null when it declares none; throws, naming the file, when it cannot be told: a limit nobody can read is not "no limit". */
function declaredIn(text, parse, at) {
  if (declaresNothing(text)) return null;
  let doc;
  try {
    doc = parse(text);
  } catch (e) {
    // Its first line: a parser quotes the file after it.
    throw settingsUnreadable(at, `does not parse (${String(e?.message ?? e).split("\n")[0]})`, e);
  }
  const envelope = envelopeFromSettings(doc);
  if (!envelope && doc && typeof doc === "object" && doc.budget !== undefined && doc.budget !== null) {
    throw settingsUnreadable(at, "has a budget with no limitMicros that is a whole number from 0 up");
  }
  return envelope;
}

/** A path as the library says it: from its top, with `/`. */
const inLibrary = (root, file) => path.relative(root, file).split(path.sep).join("/");

/**
 * Where a unit's budget may be declared, nearest first.
 *
 * In a film the three levels are the shot, its scene and the film; a scene's
 * own unit starts at the scene, the film's at the film.
 */
export function budgetSettingsFiles(root, ref) {
  const film = projectKind(root, ref.channel) === "film";
  const levels = film ? ["shot", "scene", "film"] : ["episode", "series", "channel"];
  const files = [];
  if (!film || (ref.series !== SELF && ref.episode !== SELF)) {
    files.push({ file: path.join(episodePath(root, ref.channel, ref.series, ref.episode), "settings.yaml"), level: levels[0] });
  }
  if (!film || ref.series !== SELF) {
    files.push({ file: path.join(seriesPath(root, ref.channel, ref.series), "settings.yaml"), level: levels[1] });
  }
  files.push({ file: path.join(channelPath(root, ref.channel), "settings.yaml"), level: levels[2] });
  return files;
}

/**
 * The directory whose journal is a unit's spend ledger.
 *
 * An episode's is its own: a channel's or a series' budget is an allowance
 * each episode has. A film is one work with one purse: the ledger is the
 * journal of the level that declares the budget — the film's when the film
 * declares it or nothing does — so a film's limit is checked against what
 * every shot of it spent, and a scene or a shot that declares its own budget
 * keeps its own ledger.
 *
 * @param from the level `resolveBudgetEnvelope` found the budget at, or null
 */
export function budgetLedgerDir(root, ref, from = null) {
  if (projectKind(root, ref.channel) !== "film") return episodePath(root, ref.channel, ref.series, ref.episode);
  if (from === "shot") return episodePath(root, ref.channel, ref.series, ref.episode);
  if (from === "scene") return seriesPath(root, ref.channel, ref.series);
  return channelPath(root, ref.channel);
}

/**
 * The budget governing a unit: the nearest declaration wins, and nothing
 * is defaulted. `parse` turns YAML text into an object — contracts carries no
 * parser of its own, and every caller already has one. `ledgerDir` is where
 * that budget's spend is recorded (`budgetLedgerDir`). Settings that are there
 * and cannot be read throw: only a file that is not there declares nothing.
 */
export async function resolveBudgetEnvelope(root, ref, parse) {
  for (const { file, level } of budgetSettingsFiles(root, ref)) {
    const at = { file: inLibrary(root, file), level };
    let text;
    try {
      text = readSettingsSync(file);
    } catch (e) {
      if (e?.code === "ENOENT" || e?.code === "ENOTDIR") continue;
      throw settingsUnreadable(at, notRead(e), e);
    }
    const envelope = declaredIn(text, parse, at);
    if (envelope) return { envelope, from: level, ledgerDir: budgetLedgerDir(root, ref, level) };
  }
  return { envelope: null, from: null, ledgerDir: budgetLedgerDir(root, ref, null) };
}

// ── What was spent before there was a ledger ───────────────────────────────

/** What was spent before the ledger, as the file of it says now (older-spend.mjs): null when it says nothing of any; throws when it is there and cannot be read. */
export async function readLegacySpend(episodeDir, { root } = {}) {
  try {
    return legacyNow(episodeDir);
  } catch (e) {
    throw ledgerUnreadable({ root, dir: episodeDir }, MANIFEST, `which says what was spent before the ledger, cannot be read (${e.why ?? e.message})`, e);
  }
}

/**
 * Whose ledger the folder `dir` of the library at `root` holds, by its place in
 * it: the library's own, or that of a level of the project it is in, told by
 * how deep it is. Null with no `root`, and for a folder that is not in it: what
 * a path is called above the library says nothing of it.
 */
function ledgerPlace(root, dir) {
  if (typeof root !== "string") return null;
  const names = path.relative(root, dir).split(path.sep);
  if (names[0] === "" || names[0] === ".." || path.isAbsolute(names[0])) return null;
  const folder = names.join("/");
  if (path.resolve(dir) === path.resolve(libraryLedgerDir(root))) return { level: "library", folder };
  const level = projectKind(root, names[0]) === "film" ? { 1: "film", 3: "scene", 5: "shot" }[names.length] : { 5: "episode" }[names.length];
  return level ? { level, folder } : null;
}

/** A file of the ledger at `dir` cannot be read. Of one whose library is not known, only its place in its unit is said. */
function ledgerUnreadable({ root, dir }, named, why, cause) {
  const place = ledgerPlace(root, dir);
  const at = place && { level: place.level, file: `${place.folder}/${named}` };
  return new BudgetUnreadable(`What was spent cannot be told: ${at ? `${at.file}, ${whose(at.level)}` : `${named}, the unit's`}, ${why}. Nothing paid is started until a person mends that file`, { ...at, cause });
}

// ── Derivation ──────────────────────────────────────────────────────────────

/**
 * Replay the spend events of one journal.
 *
 * An OPEN reservation — neither settled nor released — counts. A process that
 * died between reserving and settling may still have been billed; its
 * estimate stays committed until someone looks and closes it. The first
 * closing event for a reservation wins; any later one is ignored rather than
 * counted twice.
 *
 * Amounts in a currency other than the budget's are not summed into it —
 * a dollar total with euros in it means nothing — and are reported apart.
 */
function isDetail(value) {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

export function deriveBudget(events, { envelope = null, legacy: read = null } = {}) {
  const told = olderIn(events);
  const legacy = told === undefined ? read : told;
  const reservations = new Map();
  const order = [];
  for (const event of events) {
    const data = event?.data;
    if (!data || typeof data.reserveId !== "string") continue;
    if (event.type === "spend-reserved") {
      if (reservations.has(data.reserveId) || !isMoney(data.estimate)) continue;
      reservations.set(data.reserveId, {
        reserveId: data.reserveId,
        capability: data.capability,
        provider: data.provider,
        ...(data.profile ? { profile: data.profile } : {}),
        ...(data.purpose ? { purpose: data.purpose } : {}),
        estimate: data.estimate,
        priced: data.priced !== false,
        ...(isDetail(data.detail) ? { detail: data.detail } : {}),
        at: event.at,
        closed: null,
      });
      order.push(data.reserveId);
    } else if (event.type === "spend-settled" || event.type === "spend-released") {
      const r = reservations.get(data.reserveId);
      if (!r || r.closed) continue;
      if (event.type === "spend-settled") {
        if (!isMoney(data.cost)) continue;
        r.closed = { kind: "settled", cost: data.cost, basis: data.basis === "provider" ? "provider" : "estimate", at: event.at, ...(isDetail(data.detail) ? { detail: data.detail } : {}) };
      } else {
        r.closed = { kind: "released", reason: String(data.reason ?? ""), at: event.at };
      }
    }
  }

  // The budget's own currency, or — with no budget — the first one seen.
  let currency = envelope?.currency ?? null;
  if (!currency) {
    const first = order.map((id) => reservations.get(id).estimate.currency)[0];
    currency = first ?? Object.keys(legacy?.byCurrency ?? {})[0] ?? null;
  }

  const other = {};
  const addOther = (cur, micros) => { other[cur] = (other[cur] ?? 0) + micros; };

  let spent = 0;
  let reserved = 0;
  let settled = 0;
  let estimated = 0;
  let released = 0;
  let unpriced = 0;
  const open = [];
  for (const id of order) {
    const r = reservations.get(id);
    if (!r.priced && r.closed?.kind !== "released") unpriced++;
    if (!r.closed) {
      if (r.estimate.currency === currency) reserved += r.estimate.micros;
      else addOther(r.estimate.currency, r.estimate.micros);
      const { closed: _closed, ...view } = r;
      open.push(view);
    } else if (r.closed.kind === "settled") {
      settled++;
      if (r.closed.basis === "estimate") estimated++;
      if (r.closed.cost.currency === currency) spent += r.closed.cost.micros;
      else addOther(r.closed.cost.currency, r.closed.cost.micros);
    } else {
      released++;
    }
  }

  let legacyView = null;
  if (legacy) {
    let micros = 0;
    for (const [cur, amount] of Object.entries(legacy.byCurrency)) {
      if (cur === currency) micros += amount;
      else addOther(cur, amount);
    }
    spent += micros;
    legacyView = { micros, costed: legacy.costed, uncosted: legacy.uncosted };
  }

  // Every rented machine's run, open or closed, with what it was and what it cost.
  const rentedMachines = order.map((id) => reservations.get(id)).filter((r) => r.capability === RENTED_MACHINE_CAPABILITY).map((r) => ({
    reserveId: r.reserveId,
    provider: r.provider,
    ...(r.purpose ? { purpose: r.purpose } : {}),
    status: r.closed ? r.closed.kind : "open",
    estimate: r.estimate,
    ...(r.closed?.kind === "settled" ? { cost: r.closed.cost, basis: r.closed.basis } : {}),
    at: r.at,
    detail: { ...(r.detail ?? {}), ...(r.closed?.detail ?? {}) },
  }));

  const committed = spent + reserved;
  const limit = envelope?.limitMicros ?? null;
  return {
    currency,
    limitMicros: limit,
    warnAtMicros: envelope?.warnAtMicros ?? null,
    spentMicros: spent,
    reservedMicros: reserved,
    committedMicros: committed,
    remainingMicros: limit === null ? null : limit - committed,
    warn: envelope?.warnAtMicros != null && committed >= envelope.warnAtMicros,
    exhausted: limit !== null && committed >= limit,
    counts: { settled, estimated, released, open: open.length, unpriced },
    open,
    legacy: legacyView,
    rentedMachines,
    ...(Object.keys(other).length > 0 ? { otherCurrencies: other } : {}),
  };
}

/**
 * Read and replay an episode's ledger. Strict: a journal line that does not
 * parse might be a reservation, and a budget that silently forgot one would
 * let the next call through.
 */
export async function readBudget(episodeDir, { envelope = null, root } = {}) {
  const events = await readEvents(episodeDir, root);
  return deriveBudget(events, { envelope, legacy: olderIn(events) === undefined ? await readLegacySpend(episodeDir, { root }) : null });
}

/**
 * What a ledger says of one reservation: null when it is not on it. For work
 * that outlives whoever asked for it (ADR-0137): on whose ledger it was put
 * aside, what for, and whether that still stands. Throws as `readBudget` does.
 */
export async function reservationIn(episodeDir, reserveId, { root } = {}) {
  let found = null;
  for (const event of await readEvents(episodeDir, root)) {
    if (event?.data?.reserveId !== reserveId) continue;
    if (event.type === "spend-reserved") found ??= { state: "open", purpose: typeof event.data.purpose === "string" ? event.data.purpose : null, estimate: isMoney(event.data.estimate) ? event.data.estimate : null };
    else if (found?.state === "open" && event.type === "spend-settled") found.state = "settled";
    else if (found?.state === "open" && event.type === "spend-released") found.state = "released";
  }
  return found;
}

async function readEvents(episodeDir, root) {
  let text;
  try {
    text = await readHeldText("journal", path.join(episodeDir, JOURNAL_RELATIVE_PATH));
  } catch (e) {
    if (e?.code === "ENOENT") return [];
    throw ledgerUnreadable({ root, dir: episodeDir }, JOURNAL, notRead(e), e);
  }
  try {
    return parseJournal(text, { strict: true });
  } catch (e) {
    throw ledgerUnreadable({ root, dir: episodeDir }, JOURNAL, `has a line that does not parse (${e.message})`, e);
  }
}

// ── The lock ────────────────────────────────────────────────────────────────

/**
 * The runtime's FileLock, for one resource, from a package that cannot import
 * the runtime. Same file name (base64url of the resource), same JSON, same
 * `wx` arbitration, same refusal to reclaim a lockfile it cannot read — so
 * the two would agree if the runtime ever took this resource itself.
 *
 * Waits briefly instead of refusing at once: ledger writes hold the lock for
 * one read and one append, and two tools reserving a second apart is normal.
 */
async function acquireBudgetLock(episodeDir, root, now) {
  const dir = path.join(episodeDir, LOCKS_DIR);
  const file = path.join(dir, `${Buffer.from(BUDGET_LOCK_RESOURCE).toString("base64url")}.lock`);
  await mkdir(dir, { recursive: true });
  const deadline = now() + LOCK_WAIT_MS;
  for (;;) {
    const lock = await takeLock(file, BUDGET_LOCK_RESOURCE, now);
    if (lock) return lock;
    const held = await readLock(file);
    if (!held) continue;
    if (held.until <= now()) {
      await reclaimLock(file, held);
      if (!(await readLock(file))) continue;
    }
    // An unreadable lock is never reclaimed (its holder may be running), but
    // waited on like a held one: only at the deadline does it become a refusal.
    if (now() >= deadline) {
      if (Number.isNaN(held.until)) throw ledgerUnreadable({ root, dir: episodeDir }, `${LOCKS_DIR}/${path.basename(file)}`, "is a lock that cannot be read, so whether another writer holds the ledger is not known: it is removed once nothing of Sergio's is at work there");
      throw new LedgerBusy(`The ledger is locked by another writer until ${new Date(held.until).toISOString()}: try again in a moment`);
    }
    await new Promise((resolve) => setTimeout(resolve, LOCK_POLL_MS));
  }
}

async function underBudgetLock(episodeDir, root, now, fn) {
  const lock = await acquireBudgetLock(episodeDir, root, now);
  try {
    return await fn();
  } finally {
    await releaseLock(lock);
  }
}

// ── Writing ─────────────────────────────────────────────────────────────────

const refuse = (code, reason, details) => ({ ok: false, code, reason, ...(details ? { details } : {}) });

/** Another writer held the ledger for as long as this one waited. */
class LedgerBusy extends Error {}

/** What stopped a write of the ledger, as its refusal: held by another, not to be read, or not to be written. Each fails closed. */
function refusalOf(e, came) {
  if (e instanceof LedgerBusy) return refuse(BUDGET_UNAVAILABLE, `${e.message}. ${came}`);
  if (e instanceof BudgetUnreadable) return refuse(e.code, `${e.message}. ${came}`, e.details);
  return refuse("BUDGET_UNRECORDED", `The ledger could not be written${typeof e?.code === "string" ? ` (${e.code})` : ""}. ${came}`);
}

/** Why nothing is reserved by this process; null when it reserves as any. */
let noneHere = null;

/**
 * From here on, this process reserves nothing: whoever asks is thrown `why`,
 * before a line is written. For a process that may be ended at any moment,
 * whose reservations nobody would close (ADR-0093).
 */
export function reserveNothingHere(why) {
  noneHere = why;
}

/**
 * Reserve an estimate against the budget, or refuse.
 *
 * Refused, with the figures: an estimate that is not integer micros; with a
 * limit set, an estimate in another currency, a model with no known price
 * (nothing to check against the cap), or an estimate that would take the
 * committed total past the limit. With no limit, every well-formed estimate
 * is reserved — the spend is recorded, not capped.
 *
 * Returns `{ ok: true, reserveId }`, or `{ ok: false, code, reason, details? }`.
 * A ledger another writer holds (`BUDGET_UNAVAILABLE`, which a second try may
 * pass) and one that cannot be read (`BUDGET_UNREADABLE`, which a person has
 * to mend, `details` saying whose file and which) are refusals too: failing
 * closed here costs a retry, failing open costs money.
 */
export async function reserveSpend(episodeDir, input) {
  const {
    episode, actor = "pi", correlationId, capability, provider, profile, purpose,
    estimate, priced = true, unpricedBecause, envelope = null, now = () => Date.now(), detail, root,
  } = input;
  // Thrown, not refused: a call that is free all the same goes on without its line when it is refused one.
  if (noneHere !== null) throw new Error(noneHere);
  if (!isMoney(estimate)) {
    return refuse("BUDGET_INVALID", `An estimate must be integer micros with an ISO currency, not ${JSON.stringify(estimate)}`);
  }
  if (typeof capability !== "string" || !capability || typeof provider !== "string" || !provider) {
    return refuse("BUDGET_INVALID", "A reservation must name its capability and provider");
  }
  if (envelope) {
    if (estimate.currency !== envelope.currency) {
      return refuse("BUDGET_CURRENCY",
        `The budget is in ${envelope.currency} and this call is priced in ${estimate.currency}; ` +
        "they cannot be compared, so it was not reserved");
    }
    if (!priced) {
      return refuse("BUDGET_UNPRICED",
        `No price is known for ${profile ?? provider}${unpricedBecause ? ` (${unpricedBecause})` : ""}, so it cannot be checked against this episode's ` +
        `${formatMoney(envelope.limitMicros, envelope.currency)} budget`);
    }
  }

  try {
    return await underBudgetLock(episodeDir, root, now, async () => {
      let events = await readEvents(episodeDir, root);
      let legacy = null;
      if (olderIn(events) === undefined) {
        legacy = await readLegacySpend(episodeDir, { root });
        // Taken in meanwhile, before the file was changed (carryOlder): what the file says now is not it.
        events = await readEvents(episodeDir, root);
      }
      const isAsked = olderIn(events) === undefined;
      if (!isAsked) legacy = null;
      // Before anything is judged by it, so that a refusal leaves it said as well.
      if (legacy && !(await appendJournalEvent(episodeDir, { type: "spend-carried", actor, episode, data: { from: MANIFEST, ...legacy } }))) {
        return refuse("BUDGET_UNRECORDED", "What was spent before the ledger could not be written to the journal, so the call was not made");
      }
      const budget = deriveBudget(events, { envelope, legacy });
      if (envelope && budget.committedMicros + estimate.micros > envelope.limitMicros) {
        const cur = envelope.currency;
        return refuse("BUDGET_EXCEEDED",
          `This call (about ${formatMoney(estimate.micros, cur)}) would take the episode past its ` +
          `${formatMoney(envelope.limitMicros, cur)} budget: ${formatMoney(budget.spentMicros, cur)} spent, ` +
          `${formatMoney(budget.reservedMicros, cur)} reserved by calls still open. ` +
          "Raise budget.limitMicros in settings.yaml to continue");
      }
      const reserveId = newReserveId(now());
      const event = {
        type: "spend-reserved", actor, episode, correlationId,
        data: {
          reserveId, capability, provider,
          ...(profile ? { profile } : {}),
          ...(purpose ? { purpose } : {}),
          estimate,
          ...(priced ? {} : { priced: false }),
          ...(isAsked && !legacy ? { older: "none" } : {}),
          ...(isDetail(detail) ? { detail } : {}),
        },
      };
      if (budget.open.length >= MOST_OPEN) return refuse("BUDGET_UNRECORDED", `${budget.open.length} reservations are open on this ledger, as many as may be at a time: settle or release some of them first. The call was not made`);
      // Its settling has to fit as well, and that of each still open, beside what is kept for a person's decisions: nothing is paid that could not be recorded.
      const size = await stat(path.join(episodeDir, JOURNAL_RELATIVE_PATH)).then((there) => there.size, () => 0);
      const after = size + Buffer.byteLength(journalLine(buildJournalEvent(event)));
      if ((await journalFull(episodeDir)) || after + ROOM_TO_DECIDE + (budget.open.length + 1) * MOST_CLOSING > JOURNAL_LONGEST) return refuse("BUDGET_UNRECORDED", `The reservation could not be written: ${JOURNAL_FULL}. The call was not made`);
      const written = await appendJournalEvent(episodeDir, event);
      if (!written) return refuse("BUDGET_UNRECORDED", "The reservation could not be written to the journal, so the call was not made");
      return { ok: true, reserveId };
    });
  } catch (e) {
    return refusalOf(e, "Nothing was spent");
  }
}

async function close(episodeDir, type, input, data) {
  const { episode, actor = "pi", correlationId, reserveId, binding, root, now = () => Date.now() } = input;
  if (typeof reserveId !== "string" || !RESERVE_ID.test(reserveId)) {
    return refuse("BUDGET_INVALID", `"${reserveId}" is not a reservation id`);
  }
  try {
    return await underBudgetLock(episodeDir, root, now, async () => {
      const budget = await readBudget(episodeDir, { root });
      if (!budget.open.some((r) => r.reserveId === reserveId)) {
        const events = await readEvents(episodeDir, root);
        const known = events.some((e) => e.type === "spend-reserved" && e.data?.reserveId === reserveId);
        return refuse("BUDGET_NOT_OPEN", known
          ? `Reservation ${reserveId} is already settled or released`
          : `There is no reservation ${reserveId} in this episode`);
      }
      const all = { reserveId, ...data, ...(isDetail(binding) ? { binding } : {}) };
      // What closes a reservation always fits in the room kept for it: what is beside the money goes first.
      if (Buffer.byteLength(JSON.stringify(all)) > MOST_CLOSING / 2) for (const beside of ["detail", "binding"]) delete all[beside];
      const written = await appendJournalEvent(episodeDir, { type, actor, episode, correlationId, data: all });
      return written ? { ok: true } : refuse("BUDGET_UNRECORDED", `The ${type} record could not be written to the journal`);
    });
  } catch (e) {
    return refusalOf(e, "Nothing was recorded");
  }
}

/**
 * Add a person's decision to the journal of the unit at `episodeDir`, as
 * `appendJournalEvent` does: null when it did not land. Near the end of the
 * journal it takes what is left beside the room that is counted for each
 * reservation still open, and is added while nobody reserves.
 */
export async function appendDecision(episodeDir, event, { root, now = () => Date.now() } = {}) {
  const size = await stat(path.join(episodeDir, JOURNAL_RELATIVE_PATH)).then((there) => there.size, () => 0);
  if (isFarFromFull(size)) return appendJournalEvent(episodeDir, event);
  try {
    return await underBudgetLock(episodeDir, root, now, () => appendJournalEvent(episodeDir, event, { takes: takesDecision }));
  } catch (error) {
    if (error instanceof LedgerBusy || error instanceof BudgetUnreadable) return null;
    throw error;
  }
}

/** Said by the line of a spend itself, which shares the step of the files it paid for: a step undone puts those back, and this stays (ADR-0088). */
export const SPENT_FOR_GOOD = "This money is spent: undoing what it paid for does not give it back";

/** Record what an open reservation actually cost. */
export async function settleSpend(episodeDir, input) {
  const { cost, basis, providerRequestId, detail } = input;
  if (!isMoney(cost)) return refuse("BUDGET_INVALID", `A cost must be integer micros with an ISO currency, not ${JSON.stringify(cost)}`);
  if (basis !== "provider" && basis !== "estimate") return refuse("BUDGET_INVALID", `basis must be "provider" or "estimate", not "${basis}"`);
  return close(episodeDir, "spend-settled", input, { cost, basis, ...(cost.micros > 0 ? { note: SPENT_FOR_GOOD } : {}), ...(providerRequestId ? { providerRequestId } : {}), ...(isDetail(detail) ? { detail } : {}) });
}

/** Record that an open reservation spent nothing. */
export async function releaseSpend(episodeDir, input) {
  const reason = typeof input.reason === "string" ? input.reason.trim() : "";
  if (!reason) return refuse("BUDGET_INVALID", "A release must say why nothing was spent");
  const long = textTooLong("reason", reason);
  if (long) return refuse("BUDGET_INVALID", long);
  return close(episodeDir, "spend-released", input, { reason });
}

/** Thrown by `withSpend` when the reservation is refused; the provider was never called. */
export class SpendRefused extends Error {
  constructor(reason, code, details) {
    super(reason);
    this.name = "SpendRefused";
    this.code = code;
    if (details) this.details = details;
  }
}

/**
 * Reserve, perform, settle — the shape every paid call takes.
 *
 * `perform(call)` does the work and reports how far it got:
 *
 * - `call.sending()` just before the request leaves. Until then a failure
 *   spent nothing and the reservation is released.
 * - `call.refused()` when the provider answered with a refusal (an error
 *   status): it did no work, so the reservation is released.
 * - `call.keepOpen()` when the work may still be running and billing (a
 *   rented machine that could not be shown deleted): a throw then writes
 *   nothing, and the reservation stays open, counted against the budget,
 *   until whoever stops the work settles it with its real cost
 *   (`settleSpend` with `call.reserveId`).
 *
 * A throw after `sending()` and without `refused()` — a dropped connection,
 * a failed download of a finished result — settles at the estimate: the
 * provider may well have done, and billed, the work.
 *
 * `reservation.binding` is the model chosen for the call and why (ADR-0096):
 * the line that closes it says it, whether the call worked or not, so that
 * which model failed is known where nothing was made to say it.
 *
 * `perform` returns `{ value, cost?, providerRequestId? }`. A `cost` (Money)
 * is what the provider said it charged; without one the estimate stands, and
 * the settlement says so.
 *
 * A settlement or release that cannot be written does not fail the call —
 * the work happened and its output is on disk — but the reservation stays
 * open, so the budget keeps counting it. `onLedgerError` hears about it.
 */
export async function withSpend(episodeDir, reservation, perform, { onLedgerError } = {}) {
  const reserved = await reserveSpend(episodeDir, reservation);
  if (!reserved.ok) throw new SpendRefused(reserved.reason, reserved.code, reserved.details);
  const base = { episode: reservation.episode, actor: reservation.actor, correlationId: reservation.correlationId, reserveId: reserved.reserveId, now: reservation.now, binding: reservation.binding, root: reservation.root };
  const report = (result) => {
    if (!result.ok) onLedgerError?.(new Error(`${reserved.reserveId}: ${result.reason}`));
  };

  let phase = "before";
  const call = {
    reserveId: reserved.reserveId,
    sending: () => { phase = "sent"; },
    refused: () => { phase = "refused"; },
    keepOpen: () => { phase = "open"; },
  };

  let out;
  try {
    out = await perform(call);
  } catch (e) {
    const message = e instanceof Error ? e.message : String(e);
    if (phase === "open") throw e;
    if (phase === "sent") {
      report(await settleSpend(episodeDir, { ...base, cost: reservation.estimate, basis: "estimate" }));
    } else {
      report(await releaseSpend(episodeDir, {
        ...base,
        reason: phase === "refused" ? `the provider refused the call: ${message}` : `failed before the call was sent: ${message}`,
      }));
    }
    throw e;
  }

  const cost = isMoney(out?.cost) ? out.cost : null;
  report(await settleSpend(episodeDir, {
    ...base,
    cost: cost ?? reservation.estimate,
    basis: cost ? "provider" : "estimate",
    ...(out?.providerRequestId ? { providerRequestId: out.providerRequestId } : {}),
    ...(isDetail(out?.detail) ? { detail: out.detail } : {}),
  }));
  return out?.value;
}
