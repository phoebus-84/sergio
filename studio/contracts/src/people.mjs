// ---------------------------------------------------------------------------
// Whose a decision is, and whether it counts here (ADR-0127)
// ---------------------------------------------------------------------------
// The one judge of a person's decision. Every reader of one (a stage's review,
// a chosen take, a spec sent back, a sheet's review, a golden reference, a retry
// that was allowed, a stage taken for the agent) asks `peopleOf`, and nothing
// else checks a decision's signature (test/people-readers.test.mjs).
//
// A channel, or a film, that no people list was ever in is judged as it was
// before there were any: by the operator key, where the reader holds it, and
// not at all where it does not (`permits` null). There is one thing more: a
// decision its maker vouched for with the key they replaced theirs by.
//
// In a shared one what lets something go on needs proof, and what holds back or
// costs counts until a person clears it. Proof is one of: this copy's own key;
// the signature of somebody the list trusts; their word that it is theirs, or
// the owner's for somebody who left. A date proves nothing.
//
// The list is believed when this copy's person has accepted it, and its owner
// signed it; the acceptance is kept beside the operator key, out of the library.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import * as path from "node:path";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import contracts from "../package.json" with { type: "json" };
import schema from "../schemas/v1alpha1/people.schema.json" with { type: "json" };
import { engineFolderSync, makeEngineFolderSync } from "./engine-folder-now.mjs";
import { PEOPLE_DIR } from "./engine-records.mjs";
import { placeOfKey } from "./operator-key.mjs";
import { isPersonKey, personKeyOf, signAs, verifyAs, whyNoPersonKeys } from "./person-key.mjs";
import { SIGNED_FIELDS, canonicalJson, verifyReceipt } from "./receipt.mjs";
import { bytesOfSync } from "./regular-file.mjs";
import { temporaryFor } from "./write-temporary.mjs";

export { PEOPLE_DIR };

/** The files of `.people`, by their names there, and the most bytes each may have. */
const LIST = "list.json";
const ACCEPTED = "accepted.json";
const MOST = { list: 1 << 20, decisions: 4 << 20, accepted: 16 << 20 };
/** The most decisions one person vouches for in a channel, as the schema has it: a judge reads them all, and a status asks many. */
export const MOST_VOUCHED = schema.$defs.VouchedDecisions.properties.decisions.maxItems;

/** The kind each document is signed as (person-key.mjs). */
export const SIGNED_AS = Object.freeze({ PeopleList: "people-list", VouchedDecisions: "vouched-decisions", LeftDecisions: "left-decisions" });
export const PEOPLE_DEFINITIONS = Object.freeze([...Object.keys(SIGNED_AS), "AcceptedLists", "SeenList", "PersonHere", "PersonChange", "PersonRecord"]);

const ajv = new Ajv2020({ allErrors: false, strict: true, ownProperties: true });
addFormats(ajv);
ajv.addSchema(schema);

/** Each route's answer, by the definition that describes it. */
export const PERSON_ROUTES = Object.freeze({ "GET /api/person": "PersonHere", "PUT /api/person": "PersonHere" });

const NO_NAME = "a name that cannot be shown";
/** Whether a text can be shown as somebody's name: something is seen of it, and nothing in it turns what is around it. */
const isName = (name) => !/\p{C}/u.test(name) && name.trim() !== "";
const nameFolded = (name) => name.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ").trim();

/** Problems of a document, as `{ code, path, message }`; none when it is the `definition` named, its signature aside. */
export function validatePeople(definition, doc) {
  if (!PEOPLE_DEFINITIONS.includes(definition)) throw new Error(`"${definition}" is not a definition of the people: one of ${PEOPLE_DEFINITIONS.join(", ")}`);
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (!validate(doc)) return validate.errors.map((e) => ({ code: e.keyword, path: `$${e.instancePath}`, message: e.message ?? e.keyword }));
  if (["PersonHere", "PersonChange", "PersonRecord"].includes(definition)) return doc.name === null || isName(doc.name) ? [] : [{ code: "name", path: "$/name", message: NO_NAME }];
  const lists = definition === "PeopleList" ? [[doc, "$"]] : definition === "AcceptedLists" ? doc.accepted.map(({ list }, i) => [list, `$/accepted/${i}/list`]) : [];
  return lists.flatMap(([list, at]) => problemsOfList(list, at));
}

function problemsOfList({ owner, people }, at) {
  const problems = [];
  const say = (code, where, message) => problems.push({ code, path: `${at}${where}`, message });
  if (people.find(({ key }) => key === owner)?.standing !== "trusted") say("owner", "/owner", "the owner is not one of the people it trusts");
  const keys = new Set();
  const names = new Set();
  people.forEach(({ key, name }, i) => {
    const folded = nameFolded(name);
    if (!isName(name)) say("name", `/people/${i}/name`, NO_NAME);
    if (keys.has(key)) say("key-twice", `/people/${i}/key`, "a person is in it twice");
    if (names.has(folded)) say("names-alike", `/people/${i}/name`, "two people have names that are alike");
    keys.add(key);
    names.add(folded);
  });
  return problems;
}

/** `value` without its `signature`: what a document of the people is signed as. */
export function unsigned({ signature: _signature, ...rest }) {
  return rest;
}
const isSigned = (doc, by) => verifyAs(by, SIGNED_AS[doc.kind], unsigned(doc), doc.signature);

/** What the public signature of a decision covers: the fields a receipt does, by whom, and in which list. */
export function decisionBody(record, { list, by }) {
  const body = { list, by };
  for (const field of SIGNED_FIELDS) if (record[field] !== undefined) body[field] = record[field];
  return body;
}

/** A decision as it is vouched for: by all of its record. */
export const decisionHash = (record) => createHash("sha256").update(canonicalJson(record)).digest("hex");

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

/** Files read and found good, by what is in them: a signature takes a while to check, and a status reads the same list for every unit. */
const good = new Map();
const MOST_GOOD = 64;

/**
 * A document of the people at `file`: `{ doc }`, `{ problem }`, or null where
 * there is none. A plain file, of a size it may have: not a link, a pipe or a
 * device, which would lead elsewhere or never end.
 */
function read(folder, name, definition, most, by) {
  const file = path.join(folder, name);
  let text;
  try {
    const there = lstatSync(file, { throwIfNoEntry: false });
    if (!there) return null;
    if (!there.isFile()) return { problem: "it is no plain file" };
    const fd = openSync(file, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0));
    try {
      const stat = fstatSync(fd);
      if (!stat.isFile()) return { problem: "it is no plain file" };
      if (stat.size > most) return { problem: `it is longer than ${most} bytes` };
      text = bytesOfSync(fd, stat.size).toString("utf-8");
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    return error.code === "ENOENT" ? null : { problem: `it cannot be read (${error.code ?? error.message})` };
  }
  return checked(text, definition, by);
}

/** What the text of a document is: `{ doc }`, or `{ problem }`. Whatever writes one asks this first, so that nothing is written that no reader takes. */
function checked(text, definition, by) {
  const known = `${definition}:${by ?? ""}:${sha256(text)}`;
  if (good.has(known)) return { doc: good.get(known) };
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    return { problem: "it is not JSON" };
  }
  const [wrong] = validatePeople(definition, doc);
  if (wrong) return { problem: `${wrong.path}: ${wrong.message}` };
  if (SIGNED_AS[definition]) {
    const why = whyNoPersonKeys();
    if (why) return { problem: why };
    if (!isSigned(doc, by ?? doc.owner)) return { problem: "its signature is not of whoever it says signed it" };
  } else if (definition === "AcceptedLists" && !whyNoPersonKeys() && doc.accepted.some(({ list }) => !isSigned(list, list.owner))) return { problem: "a list in it is not signed by its owner" };
  if (good.size >= MOST_GOOD) good.delete(good.keys().next().value);
  good.set(known, doc);
  return { doc };
}

/** The `.people` folder of a level or of the library, or null; `problem` when it is a link or no folder. */
function peopleFolder(level, ...names) {
  try {
    return { folder: engineFolderSync(level, PEOPLE_DIR, ...names) };
  } catch (error) {
    return { folder: null, problem: error.code === "ENGINE_FOLDER" ? "it is a link, or no folder, and is not followed" : `it cannot be read (${error.code ?? error.message})` };
  }
}
function readIn(level, names, definition, most, by) {
  const { folder, problem } = peopleFolder(level, ...names.slice(0, -1));
  if (problem) return { problem };
  return folder === null ? null : read(folder, names.at(-1), definition, most, by);
}

/** What is kept of this copy's person beside the operator key's file, or null when there is nothing that can be used. */
export const personBeside = (keyFile) => read(path.dirname(keyFile), `${path.basename(keyFile)}.person.json`, "PersonRecord", MOST.list)?.doc ?? null;
/** Keep it there. */
export function keepPerson(keyFile, { key, name, replaced }) {
  put(path.dirname(keyFile), `${path.basename(keyFile)}.person.json`, { apiVersion: "studio.video/v1alpha1", kind: "PersonRecord", key, name, replaced });
}

/** Why a decision cannot be vouched for, or null. */
export function whyNotVouched({ unit, where, record }) {
  const validate = ajv.getSchema(`${schema.$id}#/$defs/Vouched`);
  return validate({ unit, where, sha256: decisionHash(record) }) ? null : `it says no unit it is of, or no place it was read at (${validate.errors[0].instancePath.slice(1) || validate.errors[0].message})`;
}

/**
 * What it takes to say, signed by whoever holds `key`, that these decisions are
 * theirs, each `{ unit, where, record }`, on their own copy (`list` null): beside
 * those they said so of before. Answers how many were not said yet, and `write`.
 * It is held to its own reader here, before anything is written: throws when
 * it, or what is there already, would not be taken, or says more than one may.
 */
export function vouching(root, folder, key, decisions, at = new Date().toISOString()) {
  const by = personKeyOf(key);
  const named = `${folder}/${PEOPLE_DIR}/vouched/${by}.json`;
  const before = readIn(path.join(root, folder), ["vouched", `${by}.json`], "VouchedDecisions", MOST.decisions, by);
  // What cannot be read is not written over: somebody looks at it first.
  if (before?.problem) throw new Error(`${named} cannot be added to: ${before.problem}. Move it away, and ask again`);
  const said = before?.doc?.decisions ?? [];
  const known = new Set(said.map(({ sha256: hash, unit }) => `${hash} ${unit}`));
  const added = decisions.map(({ unit, where, record }) => ({ unit, where, sha256: decisionHash(record) })).filter(({ sha256: hash, unit }) => {
    const entry = `${hash} ${unit}`;
    return !known.has(entry) && known.add(entry);
  });
  if (added.length === 0) return { added: 0, write: () => {} };
  if (known.size > MOST_VOUCHED) throw new Error(`${folder} has ${known.size} decisions to carry over, and ${MOST_VOUCHED} is the most that one person says of a channel`);
  const rest = { apiVersion: "studio.video/v1alpha1", kind: "VouchedDecisions", list: before?.doc?.list ?? null, by, at, decisions: [...said, ...added] };
  const doc = { ...rest, signature: signAs(key, SIGNED_AS.VouchedDecisions, rest) };
  const text = textOf(doc);
  const { problem = Buffer.byteLength(text) > MOST.decisions ? `it is longer than ${MOST.decisions} bytes` : null } = checked(text, "VouchedDecisions", by);
  if (problem) throw new Error(`${named} would not be taken: ${problem}`);
  return { added: added.length, write: () => put(makeEngineFolderSync(path.join(root, folder), PEOPLE_DIR, "vouched"), `${by}.json`, doc) };
}

/** A document as its file holds it. */
const textOf = (doc) => `${JSON.stringify(doc, null, doc.kind === "VouchedDecisions" ? 0 : 2)}\n`;

/** Write a document whole: to a file beside it, then renamed over it. */
function put(folder, name, doc) {
  const file = path.join(folder, name);
  const temporary = temporaryFor(file);
  try {
    writeFileSync(temporary, textOf(doc), { flag: "wx", mode: 0o600 });
    renameSync(temporary, file);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/** What was said already in this process: a status asked every second says it once. */
const said = new Set();
function sayOnce(warn, sentence) {
  if (said.has(sentence)) return;
  if (said.size >= 256) said.clear();
  said.add(sentence);
  warn(sentence);
}

// ── What this copy's person accepted ────────────────────────────────────────
// Kept in a folder beside the operator key, a file for each thing: each list by
// its id and its revision, never changed, and each channel one was seen in, by
// its library and its folder. So two processes that keep something at once
// lose nothing of each other's, with no lock, and an older list never takes the
// place of a newer: the newest that is there is the one that stands.

const LISTED = /^list-([a-z0-9]{26})-([0-9]{16})\.json$/;
const SEEN = /^seen-[0-9a-f]{32}\.json$/;
const MOST_KEPT = 4096;

/** The folder beside the operator key where that is kept, or null for a key that was read from no file. */
export function acceptedBeside(key) {
  const place = placeOfKey(key);
  return place === null ? null : `${place}.people`;
}

/** The names in a folder that is no link; none where it is not there. */
function namesIn(folder) {
  const there = lstatSync(folder, { throwIfNoEntry: false });
  if (!there) return [];
  if (!there.isDirectory()) throw new Error("it is a link, or no folder, and is not followed");
  const names = readdirSync(folder);
  if (names.length > MOST_KEPT) throw new Error(`it holds more than ${MOST_KEPT} files`);
  return names;
}

/** The lists accepted, the newest of each by its id, and the folders of this library each was seen in. */
function keptBeside(folder, library, again = 3) {
  const lists = new Map();
  /** The lists whose newest cannot be used: an older one does not stand for it. */
  const spoilt = new Set();
  let gone = false;
  const seen = [];
  const problems = [];
  const take = (name, definition) => {
    const found = read(folder, name, definition, MOST.list);
    if (found?.problem) problems.push(`${name}: ${found.problem}`);
    gone ||= found === null; // since its name was read: a newer one has taken its place
    return found?.doc ?? null;
  };
  const names = namesIn(folder);
  for (const name of names.filter((each) => LISTED.test(each)).sort().reverse()) {
    const [, id] = LISTED.exec(name);
    if (lists.has(id) || spoilt.has(id)) continue;
    const list = take(name, "PeopleList");
    if (list && name === listName(list)) lists.set(id, list);
    else spoilt.add(id);
  }
  for (const name of names.filter((each) => SEEN.test(each)).sort()) {
    const one = take(name, "SeenList");
    if (one && one.library === library) seen.push(one);
  }
  return gone && again > 0 ? keptBeside(folder, library, again - 1) : { lists, seen, problems };
}
const listName = ({ id, revision }) => `list-${id}-${String(revision).padStart(16, "0")}.json`;
const seenName = (library, folder) => `seen-${sha256(`${library}\n${folder}`).slice(0, 32)}.json`;

/** What the library's own copy says then: the lists seen in it, each with its folders. */
const saidInLibrary = ({ lists, seen }) => ({
  apiVersion: "studio.video/v1alpha1", kind: "AcceptedLists",
  accepted: [...lists.values()].flatMap((list) => {
    const folders = seen.filter((one) => one.list === list.id).map((one) => one.folder).sort();
    return folders.length > 0 ? [{ folders, list }] : [];
  }).sort((a, b) => (a.list.id < b.list.id ? -1 : 1)),
});

const libraryName = (root) => realpathSync(root);

/** Write a file that is not there yet, whole; one that is, is left. */
function putNew(folder, name, doc) {
  if (!lstatSync(path.join(folder, name), { throwIfNoEntry: false })) put(folder, name, doc);
}

/**
 * Keep that this copy's person accepted `list`, seen in the folder of a channel
 * or a film of this library; and in the library, for what runs without the key.
 */
export function keepAccepted(root, key, folder, list) {
  const beside = acceptedBeside(key);
  if (beside === null) throw new Error("the operator key was read from no file, so there is no place beside it");
  const library = libraryName(root);
  mkdirSync(beside, { recursive: true, mode: 0o700 });
  const before = keptBeside(beside, library);
  const kept = before.lists.get(list.id);
  // By its revision first: a reader that finds the channel finds the list.
  if (!kept || kept.revision < list.revision) putNew(beside, listName(list), list);
  // A folder that is gone gave this one its name, or its place: a channel called so again is another.
  for (const one of before.seen) if (one.list === list.id && one.folder !== folder && !lstatSync(path.join(root, one.folder), { throwIfNoEntry: false })) rmSync(path.join(beside, seenName(library, one.folder)), { force: true });
  put(beside, seenName(library, folder), { apiVersion: "studio.video/v1alpha1", kind: "SeenList", library, folder, list: list.id });
  // What is older than the newest is of no use to anybody.
  const now = keptBeside(beside, library);
  for (const name of namesIn(beside)) {
    const [, id, revision] = LISTED.exec(name) ?? [];
    if (id === list.id && Number(revision) < (now.lists.get(id)?.revision ?? 0)) rmSync(path.join(beside, name), { force: true });
  }
  put(makeEngineFolderSync(root, PEOPLE_DIR), ACCEPTED, saidInLibrary(now));
}

/**
 * The lists this copy's person has accepted, and the folders of this library
 * that are, or were, shared channels. With the operator key, those kept beside
 * it: the library's copy is for what runs without the key, is written again where
 * it differs, which is said, and by itself only ever makes a reader stricter.
 */
function acceptedLists(root, key, warn) {
  const inLibrary = readIn(root, [ACCEPTED], "AcceptedLists", MOST.accepted);
  const there = inLibrary?.doc?.accepted ?? [];
  const foldersOf = (accepted) => new Set(accepted.flatMap(({ folders }) => folders));
  if (!key) {
    if (inLibrary?.problem) sayOnce(warn, `the lists of people accepted in this library cannot be used, and nobody is trusted by them: ${inLibrary.problem}`);
    return { lists: new Map(there.map(({ list }) => [list.id, list])), of: (folder) => there.find(({ folders }) => folders.includes(folder))?.list ?? null, folders: foldersOf(there) };
  }
  const beside = acceptedBeside(key);
  const none = { lists: new Map(), of: () => null, folders: foldersOf(there) };
  if (beside === null) return none;
  let kept;
  try {
    kept = keptBeside(beside, libraryName(root));
  } catch (error) {
    sayOnce(warn, `the lists of people accepted, kept beside the operator key, cannot be used, and nobody is trusted by them: ${error.message}`);
    return none;
  }
  for (const problem of kept.problems) sayOnce(warn, `something of the lists of people accepted, kept beside the operator key, cannot be used: ${problem}`);
  if (kept.seen.length > 0) {
    const should = saidInLibrary(kept);
    if (should.accepted.length > 0 && canonicalJson(should) !== canonicalJson(inLibrary?.doc ?? null)) {
      try {
        put(makeEngineFolderSync(root, PEOPLE_DIR), ACCEPTED, should);
        sayOnce(warn, "the lists of people accepted in this library were not those kept beside the operator key: they were written again from there");
      } catch (error) {
        sayOnce(warn, `the lists of people accepted in this library are not those kept beside the operator key, and could not be written again: ${error.message}`);
      }
    }
  }
  const seenIn = new Map(kept.seen.map((one) => [one.folder, one.list]));
  return { lists: kept.lists, of: (folder) => kept.lists.get(seenIn.get(folder)) ?? null, folders: new Set([...foldersOf(there), ...seenIn.keys()]), seenIn };
}

const isNewer = (a, b) => {
  const [x, y] = [a, b].map((version) => version.split(".").map(Number));
  const i = x.findIndex((n, at) => n !== y[at]);
  return i >= 0 && x[i] > y[i];
};

/** The list that a channel or a film is under: whether it is shared, the list believed, and what there is to say. */
function listOf(root, folder, key, warn) {
  const file = readIn(path.join(root, folder), [LIST], "PeopleList", MOST.list);
  const { lists, of, folders, seenIn } = acceptedLists(root, key, warn);
  const last = of(folder);
  if (file === null) {
    if (!folders.has(folder)) return { shared: false, list: null, said: null };
    return { shared: true, list: null, said: `the people list of ${folder} is gone: until it is back, only what this copy's person decides counts there` };
  }
  const stands = (entry, why) => ({
    shared: true, list: entry,
    said: `the people list of ${folder} is not taken: ${why}. ${entry ? "The one accepted before stands" : "Until it can be, only what this copy's person decides counts there"}`,
  });
  if (file.problem) return stands(last, file.problem);
  const list = file.doc;
  if (isNewer(list.readableFrom, contracts.version)) return stands(null, `it asks for contracts ${list.readableFrom} or later, and this program has ${contracts.version}: update it`);
  const entry = lists.get(list.id) ?? null;
  if (!entry) return stands(last, "this copy's person has not accepted it");
  if (entry.owner !== list.owner) return stands(entry, "another person signed it than the owner accepted");
  if (list.revision < entry.revision) return stands(entry, `it is older (revision ${list.revision}) than one seen already (${entry.revision})`);
  const same = canonicalJson(list) === canonicalJson(entry);
  if (list.revision === entry.revision && !same) return stands(entry, `it is another than the one seen already under its revision (${list.revision})`);
  if (seenIn && (!same || seenIn.get(folder) !== list.id)) {
    try {
      keepAccepted(root, key, folder, list);
    } catch (error) {
      sayOnce(warn, `that the people of ${folder} changed could not be kept: ${error.message}`);
    }
  }
  return { shared: true, list, said: null };
}

/**
 * Who decides in the channel or the film that `folder` is, in the library
 * `root`: `{ shared, list, said, standingOf }`. `key` is the operator key, for
 * a reader that holds it. `said` is a sentence to show, or null.
 *
 * `standingOf(record)` tells of a record that says a person decided it
 * `{ standing, permits, by?, name? }`. `permits` is whether it may let
 * something go on: null, where a channel is not shared and the reader holds no
 * key, says that this reader cannot tell. `standing` is:
 * - `yours`: this copy's person made it;
 * - `trusted`: somebody the list trusts signed it;
 * - `vouched`: its maker says, signed, that it is theirs;
 * - `left`: of somebody who left; it permits when the owner kept it;
 * - `revoked`: of somebody whose key no longer counts;
 * - `unknown`: signed well, by somebody who is not in the list;
 * - `unproven`: nothing shows whose it is;
 * - `unchecked`: this reader holds no key, and the channel is not shared.
 */
export function peopleOf(root, folder, { key = null, warn = (sentence) => console.warn(sentence) } = {}) {
  const found = listOf(root, folder, key || null, warn);
  if (found.said) sayOnce(warn, found.said);
  const { shared, list } = found;
  const listed = new Map((list?.people ?? []).map((person) => [person.key, person]));
  const unfit = whyNoPersonKeys();
  let own;
  /** This copy's person's key, or null: none held, or none that a person's key is made of. */
  const ownKey = () => {
    if (own === undefined) {
      try {
        own = key ? personKeyOf(key) : null;
      } catch {
        own = null;
      }
    }
    return own;
  };
  /** The hashes of the decisions in a signed file of `.people`, read once. */
  const files = new Map();
  const kept = (names, definition, by, holds) => {
    const at = names.join("/");
    if (!files.has(at)) {
      const file = unfit ? null : readIn(path.join(root, folder), names, definition, MOST.decisions, by);
      if (file?.problem) sayOnce(warn, `${folder}/${PEOPLE_DIR}/${at} is not taken: ${file.problem}`);
      files.set(at, file?.doc && holds(file.doc) ? new Set(file.doc.decisions.map(({ sha256: hash, unit }) => `${hash} ${unit}`)) : new Set());
    }
    return files.get(at);
  };
  const vouchedBy = (who) => kept(["vouched", `${who}.json`], "VouchedDecisions", who, (doc) => doc.by === who && (who === ownKey() || doc.list === list?.id));
  const keptOf = (who) => kept(["left", `${who}.json`], "LeftDecisions", list.owner, (doc) => doc.of === who && doc.by === list.owner && doc.list === list.id);

  const person = (who) => ({ by: who, ...(listed.has(who) ? { name: listed.get(who).name } : {}) });
  /** Who is in `record`'s signature: a listed person, by their standing, or a stranger. */
  const bySignature = (record, entry) => {
    const { by, sig } = record;
    if (unfit || !list || typeof sig !== "string" || !isPersonKey(by) || !verifyAs(by, "decision", decisionBody(record, { list: list.id, by }), sig)) return null;
    const standing = listed.get(by)?.standing ?? null;
    if (standing === "trusted") return { standing: by === ownKey() ? "yours" : "trusted", permits: true, ...person(by) };
    if (standing === "left") return { standing, permits: keptOf(by).has(entry), ...person(by) };
    if (standing === "revoked") return { standing, permits: false, ...person(by) };
    return { standing: "unknown", permits: false, ...person(by) };
  };

  return {
    shared, list, said: found.said,
    // Whoever holds no key cannot tell a receipt of this copy's person from another: what holds by one counts, until a person clears it. Also beside a public signature that shows nothing here: the receipt is told by the key alone.
    mayHold: (record) => shared && !key && typeof record?.signature === "string",
    standingOf(record) {
      if (record === null || typeof record !== "object") return { standing: "unproven", permits: false };
      if (!key && !shared) return { standing: "unchecked", permits: null };
      const mine = ownKey();
      const revoked = mine !== null && listed.get(mine)?.standing === "revoked";
      if (key && verifyReceipt(record, key)) return revoked ? { standing: "revoked", permits: false, ...person(mine) } : { standing: "yours", permits: true, ...(mine ? person(mine) : {}) };
      const entry = `${decisionHash(record)} ${record.episode}`;
      const signed = shared ? bySignature(record, entry) : null;
      if (signed) return signed;
      if (mine !== null && !revoked && vouchedBy(mine).has(entry)) return { standing: "vouched", permits: true, ...person(mine) };
      for (const { key: who, standing } of listed.values()) {
        if (who === mine) continue;
        if (standing === "trusted" && vouchedBy(who).has(entry)) return { standing: "vouched", permits: true, ...person(who) };
        if (standing === "left" && keptOf(who).has(entry)) return { standing: "left", permits: true, ...person(who) };
      }
      return { standing: "unproven", permits: false };
    },
  };
}
