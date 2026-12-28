// A shared channel made by hand, for the tests of whoever reads a decision:
// no program makes a people list yet. Every key here is made for one test.

import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { PEOPLE_DIR, SIGNED_AS, acceptedBeside, decisionBody, decisionHash, keepAccepted, unsigned } from "../../src/people.mjs";
import { readOperatorKey } from "../../src/operator-key.mjs";
import { personKeyOf, signAs } from "../../src/person-key.mjs";
import { signReceipt } from "../../src/receipt.mjs";

const AT = "2026-01-01T00:00:00.000Z";
const of = (kind, fields) => ({ apiVersion: "studio.video/v1alpha1", kind, ...fields });
const write = (file, doc) => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, typeof doc === "string" ? doc : `${JSON.stringify(doc, null, 2)}\n`);
};

/** An operator key as the gateway makes one, in a file of its own in `dir` when it is given. */
export function newKey(dir) {
  const key = randomBytes(32).toString("base64url");
  if (dir) {
    const file = path.join(dir, `key-${personKeyOf(key).replace(/\W/g, "")}`);
    writeFileSync(file, `${key}\n`, { mode: 0o600 });
    readOperatorKey(file);
  }
  return key;
}
export const signed = (doc, key) => ({ ...unsigned(doc), signature: signAs(key, SIGNED_AS[doc.kind], unsigned(doc)) });

/** A list by `owner`, an operator key, of `people`: `{ key, name, standing? }`, each an operator key too. */
export const listBy = (owner, people, more = {}) => signed(of("PeopleList", {
  id: "abcdefghijklmnopqrstuvwxyz", revision: 1, readableFrom: "0.52.0", owner: personKeyOf(owner),
  people: people.map(({ key, name, standing = "trusted" }) => ({ key: personKeyOf(key), name, standing, since: AT, ...(standing === "trusted" ? {} : { until: AT }) })), ...more,
}), owner);

export const putList = (root, folder, list) => write(path.join(root, folder, PEOPLE_DIR, "list.json"), list);
/** The lists accepted by whoever holds `key` (a key in a file), and in the library for who holds none. */
export function accept(root, key, lists, { library = true } = {}) {
  const doc = of("AcceptedLists", { accepted: lists.map(([folder, list]) => ({ folders: [folder].flat(), list })) });
  if (key) {
    rmSync(acceptedBeside(key), { recursive: true, force: true });
    for (const [folder, list] of lists) for (const each of [folder].flat()) keepAccepted(root, key, each, list);
  }
  if (library) write(path.join(root, PEOPLE_DIR, "accepted.json"), doc);
  return doc;
}

const entries = (records) => records.map((record) => ({ unit: record.episode, where: "evt_1", sha256: decisionHash(record) }));
export const putVouched = (root, folder, key, list, records) => write(path.join(root, folder, PEOPLE_DIR, "vouched", `${personKeyOf(key)}.json`),
  signed(of("VouchedDecisions", { list: list?.id ?? null, by: personKeyOf(key), at: AT, decisions: entries(records) }), key));
export const putLeft = (root, folder, owner, key, list, records) => write(path.join(root, folder, PEOPLE_DIR, "left", `${personKeyOf(key)}.json`),
  signed(of("LeftDecisions", { list: list.id, by: personKeyOf(owner), of: personKeyOf(key), at: AT, decisions: entries(records) }), owner));

/** `record` signed by whoever holds `key`, as a shared channel's: with their receipt too, as they make it on their copy. */
export function decidedBy(record, key, list) {
  const by = personKeyOf(key);
  return { ...signReceipt(record, key), by, sig: signAs(key, "decision", decisionBody(record, { list: list.id, by })) };
}
