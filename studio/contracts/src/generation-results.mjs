// ---------------------------------------------------------------------------
// A result of an asset put in place, and a step undone as one (ADR-0106)
// ---------------------------------------------------------------------------
// A run leaves results: its files, as they are in place or kept by the
// history (ADR-0084). Choosing one puts it back with what was written beside
// it, whichever run made it and whatever is there now; undoing a run puts
// back every file it changed. Both are one step of the history, made whole or
// not at all (`changeTogether`), and nothing else is stored: which result is
// in place is told by the file's bytes, as it is for any file.
//
// The gateway calls these for a person and the agent's tool for the agent, by
// the unit's journal alone: neither needs the other to be there.
// ---------------------------------------------------------------------------

import { createReadStream } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { createInterface } from "node:readline";
import { changeTogether, finishStep as finish, giveUpStep, stepsEnded } from "./file-history.mjs";
import { isNameHeld } from "./file-locks.mjs";
import { ownerOf, placeIn } from "./file-place.mjs";
import { keptIdsOf, revisionFile, revisionOfFile } from "./file-revisions.mjs";
import { PROMPTS_DIR, assetOfFile, assetOfRecord, kindOfAsset, runName } from "./generation-assets.mjs";
import { JOURNAL_RELATIVE_PATH, SET_ASIDE, ulid } from "./journal.mjs";
import { episodePath } from "./layout.mjs";
import { levelItself, levelJournal } from "./level-journal.mjs";
import { guardPath } from "./path-guard.mjs";
import { stepsLock, unfinishedSteps } from "./step-record.mjs";
import { isUnitRecord, saysWhoDecides } from "./who-decides.mjs";

const STARTED = "tool-run-started";
const extensionOf = (file) => path.posix.extname(file).slice(1);
const base = (file) => path.posix.basename(file);

/**
 * What last changed a file of the unit, by its journal: the step, who asked and
 * when, when the file is still as that line says. Null when no line says how
 * it came to be what it is: it was changed outside the studio's history.
 */
async function lastChange(dir, at, revision) {
  let last = null;
  const input = createReadStream(path.join(dir, JOURNAL_RELATIVE_PATH));
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      if (!line.includes('"file-changed"') || !line.includes(JSON.stringify(at))) continue;
      try {
        const event = JSON.parse(line);
        if (event.type === "file-changed" && event.data.change !== "kept" && (event.data.path === at || event.data.to === at)) last = event;
      } catch { /* a line half written, or no line */ }
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  } finally {
    input.destroy();
  }
  const holds = last && (last.data.change === "deleted" || (last.data.change === "moved" && last.data.path === at) ? null : last.data.revision ?? null);
  return last && holds === revision ? { step: last.correlationId ?? null, origin: last.data.origin, at: last.at } : null;
}

/** A refusal with what changed the file it is over, for whoever is told that their work was in the way. */
const told = async (dir, refused) => (refused.outcome === "stale" ? { ...refused, by: await lastChange(dir, refused.path, refused.stale.currentRevision) } : refused);

/** The step left undone that is over one of these files and can be finished; null when there is none. */
const leftOver = async (root, dir, names) => (await unfinishedSteps(root, dir)).find((one) => one.finishable && one.files.some((file) => names.includes(file.path))) ?? null;

/** The lines of a step in a unit's journal, in order, and the runs that began in it and have no end there; `aside` where it took the place of one set aside, whose lines are not in it (ADR-0142). */
export async function readSteps(dir, step) {
  const lines = [];
  const open = new Map();
  let aside = false, isFirst = true;
  const input = createReadStream(path.join(dir, JOURNAL_RELATIVE_PATH));
  try {
    for await (const line of createInterface({ input, crlfDelay: Infinity })) {
      if (isFirst) aside = line.includes(`"type":"${SET_ASIDE}"`);
      isFirst = false;
      // Only what may be asked for is parsed: a journal is long, and a step short.
      if (!line.includes(step) && !line.includes('"tool-run')) continue;
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        continue; // a line half written, or no line: as every reader of a journal takes it
      }
      if (!event || typeof event !== "object" || !event.data || typeof event.data !== "object") continue;
      const id = event.correlationId ?? event.data.correlationId;
      if (event.type === STARTED) open.set(id, event);
      else if (event.type === "tool-run") open.delete(id);
      if (id === step) lines.push(event);
    }
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  } finally {
    input.destroy();
  }
  return { lines, open, aside };
}

const PUT = new Set(["written", "uploaded", "created"]);

/**
 * The results a run left for an asset, by its lines, in the order it made
 * them: each its files, the first of which it is told by, the record beside
 * them, and what else the run made for it (`beside`: the picture as it was
 * drawn, a piece's stems). A run asked for several keeps each apart (`kept`),
 * the lines of one next to one another; any other has one.
 */
export function resultsOfRun(lines, asset) {
  const files = lines.filter(({ type, data }) => type === "file-changed" && data.kind === "file" && typeof data.revision === "string" && !data.path.startsWith(`${PROMPTS_DIR}/`)).map(({ data }) => data);
  const several = files.filter(({ change }) => change === "kept");
  const isResult = ({ path: at }) => assetOfRecord(at) === null && assetOfFile(at) === asset;
  const isRecord = ({ path: at }) => assetOfRecord(at) === asset;
  const as = (group, isBeside) => {
    const last = [...new Map(group.map(({ path: at, revision }) => [at, { path: at, revision }])).values()];
    return { files: last.filter(isResult), record: last.filter(isRecord).at(-1) ?? null, beside: last.filter((one) => !isResult(one) && !isRecord(one) && isBeside(one)) };
  };
  if (several.length > 0) {
    const groups = [];
    for (const one of several) {
      if (groups.length === 0 || groups.at(-1).some(({ path: at }) => at === one.path)) groups.push([]);
      groups.at(-1).push(one);
    }
    return groups.map((group) => as(group, () => true)).filter((one) => one.files.length > 0);
  }
  const put = files.filter(({ change }) => PUT.has(change));
  // Of a run of one asset, all it made is that asset's; of a run of several, what has its name.
  const assets = new Set(put.map(({ path: at }) => assetOfRecord(at)).filter((one) => one !== null));
  const alone = assets.size <= 1;
  const one = as(put, ({ path: at }) => (alone && !at.startsWith("assets/takes/") && base(at) !== "takes.json") || base(assetOfFile(at)) === base(asset));
  return one.files.length > 0 || one.record ? [one] : [];
}

/** The file a record is of, and what it held, when a run found the same there and no line says it. */
function outputOf(record) {
  const output = record?.output && typeof record.output === "object" ? record.output : {};
  const at = output.path ?? record?.wav;
  const revision = /^(?:sha256:)?([0-9a-f]{16})[0-9a-f]{48}$/.exec(String(output.sha256 ?? output.hash ?? record?.wavSha256))?.[1];
  return typeof at === "string" && at !== "" && revision ? { path: at, revision } : null;
}

/** What a file of the unit holds and what is kept of it; null when the path is not the unit's own. */
async function stateOf(root, dir, at) {
  const place = await placeIn(root, dir, path.join(dir, at));
  if (!place?.key) return null;
  const there = await fs.lstat(place.real).catch(() => null);
  return { place, revision: there?.isFile() ? await revisionOfFile(place.real) : null, ids: await keptIdsOf(place.store) };
}

/** Whether a file says what a unit is, who decides in it or what holds there, or is a journal: no asset's, whatever its name. */
const saysOfUnit = (at) => isUnitRecord(at) || saysWhoDecides(at) || /\.(?:ya?ml|jsonl)$/i.test(at);

/** The files an asset has in place: those of its name, by their paths, and its records. */
async function filesNow(dir, asset) {
  const folder = path.posix.dirname(asset);
  const names = await fs.readdir(path.join(dir, folder), { withFileTypes: true }).catch(() => []);
  const all = names.filter((entry) => entry.isFile() && !entry.name.startsWith(".")).map((entry) => `${folder}/${entry.name}`).sort();
  return {
    files: all.filter((at) => assetOfRecord(at) === null && assetOfFile(at) === asset && !/\.(?:json|txt|md|strudel)$/i.test(at)),
    records: all.filter((at) => assetOfRecord(at) === asset),
  };
}

/** Bytes of a file of the unit that were at a revision: in it, or kept. */
async function bytesAt(state, revision) {
  if (state?.revision === revision) return state.place.real;
  const id = state?.ids.get(revision);
  return id === undefined ? null : (await revisionFile(state.place.store, id))?.file ?? null;
}

/**
 * Put a result of `run` in place as the asset's, with its record and what was
 * made beside it. What it takes the place of is kept: also a file of the
 * asset's name in another format, and a record that is not of this result.
 *
 * `result` is its number in the run, from 1. `expected` is the revision of
 * the asset's file in place as the caller saw it, null for none; undefined
 * asks for no guard. `makes` says whether the run a line began (its data) is
 * asked for the asset: while one is at work, nothing is chosen. `alongside`
 * is handed the file put and says what else the step changes with them (the
 * take a narration is).
 */
export async function chooseResult(history, asked) {
  let chosen = await choose(history, asked);
  // What goes along with it moved since it was read, and the asset did not: it is read again.
  for (let i = 0; i < 5 && chosen.along; i += 1) chosen = await choose(history, asked);
  if (chosen.outcome !== "stale") return chosen;
  // What moved may be the same choice, another caller's, read as it was being made: once that has ended, it is in place.
  const ended = await stepsEnded(history);
  const again = ended.outcome === "ended" ? await choose(history, asked, { look: true }) : null;
  return again?.outcome === "in-place" ? again : chosen;
}

/** One choice; with `look`, only whether it is in place already: null when it is not. */
async function choose(history, { asset, run, result = 1, expected, makes, alongside }, { look = false } = {}) {
  const { root, unit } = history;
  const dir = episodePath(root, unit.channel, unit.series, unit.episode);
  if ((await stepsLock(dir)) === null) return { outcome: "outside", path: "journal" };
  // Asked before its folder is read (ADR-0104).
  if (!(await guardPath(dir, asset, "its unit")).allowed) return { outcome: "outside", path: asset };
  const { lines, open, aside } = await readSteps(dir, run);
  for (const [id, { data }] of open) {
    if (makes(data) && await isNameHeld(root, runName(id))) return { outcome: "making", run: id };
  }
  const results = resultsOfRun(lines, asset);
  const chosen = results[result - 1];
  if (!chosen) return { outcome: "no-result", results: results.length, ...(aside ? { aside } : {}) };

  const states = new Map();
  const at = async (name) => {
    if (!states.has(name)) states.set(name, await stateOf(root, dir, name));
    return states.get(name);
  };
  const record = chosen.record && await bytesAt(await at(chosen.record.path), chosen.record.revision);
  if (chosen.files.length === 0) {
    const same = record && outputOf(JSON.parse(await fs.readFile(record, "utf-8")));
    if (!same || assetOfFile(same.path) !== asset) return { outcome: "no-result", results: 0 };
    chosen.files.push(same);
  }

  const now = await filesNow(dir, asset);
  const changes = [];
  const put = async ({ path: name, revision }, needed) => {
    const state = await at(name);
    const id = state?.ids.get(revision);
    const there = state?.revision === revision;
    if (!there && id === undefined) return !needed;
    changes.push({ path: name, put: there ? { as: revision } : { id }, expected: state.revision, there });
    return true;
  };
  for (const file of [...chosen.files, ...(chosen.record ? [chosen.record] : [])]) if (!(await put(file, true))) return { outcome: "not-kept", path: file.path };
  // What a step of the agent's wrote of the unit itself was not made for the asset: it stays as it is.
  for (const file of chosen.beside) if (history.origin === "human" || !saysOfUnit(file.path)) await put(file, false);
  // What is in place and is not of this result: another format of the same kind, and a record of another.
  const putting = new Set(changes.map((one) => one.path));
  const kinds = new Set(chosen.files.map((one) => kindOfAsset(asset, [extensionOf(one.path)])));
  for (const name of [...now.files.filter((one) => kinds.has(kindOfAsset(asset, [extensionOf(one)])) && !saysOfUnit(one)), ...now.records]) {
    if (!putting.has(name)) changes.push({ path: name, put: null, expected: (await at(name))?.revision, there: false });
  }

  const left = await leftOver(root, dir, changes.map((one) => one.path));
  if (left) return { outcome: "unfinished", path: left.files[0].path, step: left.step };
  if (changes.every(({ there }) => there)) return { outcome: "in-place" };
  if (look) return null;
  const inPlace = [];
  for (const name of now.files) inPlace.push((await at(name))?.revision ?? null);
  if (expected !== undefined && (expected === null ? inPlace.length > 0 : !inPlace.includes(expected))) {
    return told(dir, { outcome: "stale", path: now.files[0] ?? chosen.files[0].path, stale: { message: `The asset's file is not the one read (expected ${expected ?? "none"}, found ${inPlace[0] ?? "none"})`, currentRevision: inPlace[0] ?? null } });
  }

  const first = chosen.files[0];
  const more = await alongside?.({
    dir, asset,
    file: { path: first.path, now: states.get(first.path).revision === null ? null : states.get(first.path).place.real, to: await bytesAt(states.get(first.path), first.revision) },
    record,
  });
  const step = `choice_${ulid()}`;
  const changed = await changeTogether({ ...history, correlationId: step }, [...changes.map(({ there: _there, ...change }) => change), ...(more?.changes ?? [])], {
    what: "choice",
    lines: [{ type: "result-chosen", data: { asset, run, result, path: first.path, revision: first.revision } }],
  });
  // Another caller put it there between the reading and the locks: it is in place, with its record, and theirs is the step.
  if (changed.outcome === "same") return { outcome: "in-place" };
  return changed.outcome === "changed" ? { ...changed, outcome: "chosen", step, path: first.path, revision: first.revision, ...(more?.said ? { said: more.said } : {}) } : { ...await told(dir, changed), ...(changed.outcome === "stale" && more?.changes.some((one) => one.path === changed.path) ? { along: true } : {}) };
}

/**
 * The folder whose steps a history is of: a unit's, or a channel's or a series'
 * own (`level`), whose journal is one of its own or is not read. Null where
 * that is something else.
 */
async function historyDir({ root, unit }) {
  const level = await levelItself(root, unit);
  if (level === null) return { dir: episodePath(root, unit.channel, unit.series, unit.episode), level: false };
  return levelJournal(level).then(() => ({ dir: level, level: true }), (error) => {
    if (error.code === "LEVEL_JOURNAL") return null;
    throw error;
  });
}

/** The kinds of line a step that is undone may have beside its files: what they say is no state of the unit's. */
const NO_STATE = new Set(["tool-run", STARTED, "spend-reserved", "spend-settled", "spend-released", "spend-carried", "artifact-written", "result-chosen", "step-undone", "step-dropped", "step-finished"]);

/**
 * Undo a step: every file it changed is put back to what it held before the
 * step, together or not at all, and one is taken away that was not there. A
 * file that is not as the step left it refuses them all (`stale`), so that
 * work made since is never overwritten; what changed it is said. It is a step
 * of its own: undoing that one does the first again.
 */
export async function undoStep(history, step) {
  const { root } = history;
  const of = await historyDir(history);
  if (of === null || (await stepsLock(of.dir)) === null) return { outcome: "outside", path: "journal" };
  const { dir } = of;
  if ((await unfinishedSteps(root, dir)).some((one) => one.step === step && one.finishable)) return { outcome: "unfinished", step };
  const { lines, open, aside } = await readSteps(dir, step);
  // What it spent goes with the money, and the files it changed do not: it is not that it changed none.
  if (lines.length === 0 || (aside && !lines.some(({ type }) => type === "file-changed"))) return { outcome: "no-step", ...(aside ? { aside } : {}) };
  if (open.has(step) && await isNameHeld(root, runName(step))) return { outcome: "making", run: step };
  const files = new Map();
  for (const { type, data } of lines) {
    if (type !== "file-changed") {
      if (NO_STATE.has(type)) continue;
      return { outcome: "not-undoable", why: `it holds a line of another kind, ${type}, which files alone do not put back` };
    }
    if (data.change === "kept") continue; // changed no file
    const before = heldBefore(data);
    if (before === undefined || data.kind !== "file" || !["written", "uploaded", "created", "restored", "deleted"].includes(data.change) || (data.change !== "deleted" && typeof data.revision !== "string")) {
      return { outcome: "not-undoable", path: data.path, why: `what ${data.path} was before it was not kept` };
    }
    // A level's step is of its own files, whatever a line says.
    if (of.level && (await ownerOf(root, dir, data.path))?.dir !== path.resolve(dir)) return { outcome: "not-undoable", path: data.path, why: `${data.path} is no file of its own` };
    const known = files.get(data.path);
    files.set(data.path, { before: known ? known.before : before, after: data.change === "deleted" ? null : data.revision });
  }
  if (files.size === 0) return { outcome: "nothing" };
  const changes = [...files].map(([name, { before, after }]) => ({ path: name, put: before === null ? null : { id: before }, expected: after }));
  const undo = `undo_${ulid()}`;
  const changed = await changeTogether({ ...history, correlationId: undo }, changes, { what: "undo", lines: [{ type: "step-undone", data: { step } }] });
  return changed.outcome === "changed" ? { ...changed, outcome: "undone", step: undo } : changed.outcome === "same" ? { outcome: "nothing" } : takesInTheWay(root, dir, files, await told(dir, changed));
}

/** The document of a unit's takes: what aligning one writes too. */
const TAKES = "artifacts/narration/takes.json";

/** The takes of a document, each by its id, as text to compare. */
const takesIn = (text) => new Map((JSON.parse(text).takes ?? []).map((take) => [take.id, take]));

/**
 * An undo refused over the unit's takes, with those that really changed since
 * the step: told by the document as the step left it, when it is kept. Nothing
 * keeps the one before an alignment, whose own mark is then what is told: a
 * take whose sound the step made has a timing, and the step left it none.
 */
async function takesInTheWay(root, dir, files, refused) {
  if (refused.outcome !== "stale" || refused.path !== TAKES) return refused;
  try {
    const now = takesIn(await fs.readFile(path.join(dir, TAKES), "utf-8"));
    const state = await stateOf(root, dir, TAKES);
    const left = await bytesAt(state, files.get(TAKES).after);
    let takes;
    if (left) {
      const was = takesIn(await fs.readFile(left, "utf-8"));
      takes = [...new Set([...was.keys(), ...now.keys()])].filter((id) => JSON.stringify(was.get(id)) !== JSON.stringify(now.get(id)));
    } else {
      const made = new Set([...files.values()].map(({ after }) => after));
      takes = [...now.values()].filter((take) => take.timing !== undefined && made.has(/^sha256:([0-9a-f]{16})/.exec(take.audio?.hash)?.[1])).map((take) => take.id);
    }
    return takes.length > 0 ? { ...refused, takes, aligned: takes.every((id) => now.get(id)?.timing !== undefined) } : refused;
  } catch {
    return refused; // no document that can be read: the refusal says the file
  }
}

/** Finish a step a process was stopped in (`unfinishedSteps`), as it was to be made, under its own id. */
export async function finishStep(history, step) {
  const { root } = history;
  const of = await historyDir(history);
  if (of === null) return { outcome: "outside", path: "journal" };
  const { dir } = of;
  const finished = await told(dir, await finish(history, step));
  if (finished.outcome !== "stale" && finished.outcome !== "not-kept") return finished;
  const left = (await unfinishedSteps(root, dir)).find((one) => one.step === step);
  return left ? { ...finished, message: left.message } : finished;
}

/** Drop a step left undone that can be finished no more, or a record that cannot be read, by its name: no file is changed. */
export async function dropStep(history, step) {
  const dropped = await giveUpStep(history, step);
  return dropped.outcome === "unfinished" ? { ...dropped, message: `The step ${step} can be finished: it is, and not dropped, so that its files are not left half made. Nothing was changed.` } : dropped;
}

/** What a file held before a change, by its line: the id it is kept under, null for no file, undefined when nothing says it. */
function heldBefore({ change, previous, fromNothing }) {
  if (typeof previous === "string") return previous;
  return fromNothing || change === "created" ? null : undefined;
}

const ASIDE = ": it took the place of one that a person set aside, and what was done before that is in the one kept beside it, where it can be read and no longer undone";
/** Why a result was not put in place, or a step not undone, in words a person can be shown. Nothing was changed. */
export function whyNot(refused) {
  const { outcome, path: at } = refused;
  switch (outcome) {
    case "no-unit": return "The unit is not in the library.";
    case "no-result": if (refused.aside) return `The unit's journal has no such result of that run${ASIDE}. Nothing was changed.`;
      return refused.results === 0 ? "That run made nothing of this asset that is known." : `That run made ${refused.results} result${refused.results > 1 ? "s" : ""} of this asset, and not that one.`;
    case "no-step": return refused.aside ? `The unit's journal has no such step that changed a file${ASIDE}. Each file is put back from its own versions. Nothing was changed.` : "The unit's history has no such step.";
    case "nothing": return "There is nothing to undo: the step changed no file, or each is already as it was before it.";
    case "not-undoable": return `It cannot be undone as one step: ${refused.why}.`;
    case "making": return `The run ${refused.run} is at work on it: wait for it to end, or stop it.`;
    case "stale": if (refused.message) return refused.message;
      if (refused.takes) return `The unit's takes were changed since: ${refused.takes.join(", ")}${refused.aligned ? ", aligned" : ""} (${at}). Nothing was undone. To go back to the line before, choose its earlier result: its takes follow it, and are aligned again.`;
      return `${at} was changed since${refused.by ? `, by ${refused.by.origin === "human" ? "a person" : refused.by.origin === "agent" ? "the agent" : "somebody"}${refused.by.step ? ` (${refused.by.step})` : ""} at ${refused.by.at}` : ", outside the unit's history"}: nothing was changed, so that no work is lost. ${refused.stale.message}`;
    case "unfinished": if (refused.message) return refused.message;
      if (refused.waiting) return `${refused.waiting} steps that were stopped wait to be finished in this unit, which keeps no more: finish the oldest, ${refused.step}, first. Nothing was changed.`;
      return `The step ${refused.step} was stopped before it was made whole, and is over ${at ? "the same files" : "this one"}: finish it first. Nothing was changed.`;
    case "not-kept": case "unknown": if (refused.message) return refused.message;
      return `${at} is no longer kept as it was${refused.droppedAt ? `: a person freed its space on ${refused.droppedAt}` : ""}. Nothing was changed.`;
    case "damaged": return `What is kept of ${at} is damaged: its bytes are not those that were kept. Nothing was changed.`;
    case "record": return `${at} is a record only the engine writes. Nothing was changed.`;
    case "outside": return `${at} is reached through a link, or is not the unit's. Nothing was changed.`;
    case "not-a-file": return `No file can be at ${at}: a folder has its name, or a file has the name of one of its folders. Nothing was changed.`;
    case "overlap": return `${at} and ${refused.other} are one file. Nothing was changed.`;
    case "busy": return refused.why ?? `${at} is being changed by another request or process: nothing was changed, try again.`;
    default: throw new Error(`no refusal is called ${outcome}`);
  }
}
