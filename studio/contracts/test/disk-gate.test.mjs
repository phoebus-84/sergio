// Asking a disk that may never answer (disk-gate.mjs, ADR-0094): the calls here
// are stubs, that answer when the test says so.

import assert from "node:assert/strict";
import { stat } from "node:fs";
import test from "node:test";
import { NotAnswering, ask } from "../src/disk-gate.mjs";

const turn = () => new Promise((resolve) => setImmediate(resolve));
/** A call that answers when told: `went` says it is out. */
function call(at, { answerMs = 60_000, signal, patient } = {}) {
  const one = { went: false };
  one.answer = new Promise((answered, refused) => ask({ at, link: () => `link-${at}`, signal, answerMs, patient }, (done) => {
    Object.assign(one, { went: true, resolve: (value) => done(null, value), reject: (error) => done(error) });
  }, (error, value) => (error ? refused(error) : answered(value))));
  one.answer.catch(() => undefined);
  return one;
}

test("three are out at once, whoever asks; the next goes when one has returned", async () => {
  const all = ["a", "b", "c", "d", "e"].map((at) => call(at));
  assert.deepEqual(all.map(({ went }) => went), [true, true, true, false, false]);
  all[1].resolve("it");
  assert.equal(await all[1].answer, "it");
  assert.deepEqual(all.map(({ went }) => went), [true, true, true, true, false]);
  all[0].reject(new Error("no"));
  await assert.rejects(all[0].answer, /no/);
  assert.equal(all[4].went, true);
  for (const one of all) one.resolve();
  await Promise.all(all.slice(1).map((one) => one.answer));
});

test("one given up keeps its place until it returns; what waits, and what comes, is refused when nothing else is out", async () => {
  const hung = ["a", "b", "c"].map((at) => call(at, { answerMs: 30 }));
  const waits = call("d");
  for (const one of hung) await assert.rejects(one.answer, (error) => error instanceof NotAnswering && /^link-[abc] did not answer in 0.03 s/.test(error.message));
  await assert.rejects(waits.answer, /^NotAnswering: link-a did not answer/);
  const comes = call("e");
  await assert.rejects(comes.answer, /link-a did not answer/);
  assert.deepEqual([waits.went, comes.went], [false, false]);
  // The disk is back: the place is free again, with nothing started anew.
  hung[0].resolve();
  await turn();
  const after = call("a");
  assert.equal(after.went, true);
  after.resolve("back");
  assert.equal(await after.answer, "back");
  for (const one of hung) one.resolve();
  await turn();
});

test("what is known not to answer is not asked again, and what else there is, is", async () => {
  const hung = call("a", { answerMs: 30 });
  await assert.rejects(hung.answer, /link-a did not answer/);
  const again = call("a"), other = call("b");
  await assert.rejects(again.answer, /link-a did not answer in 0.03 s/);
  assert.deepEqual([again.went, other.went], [false, true]);
  other.resolve();
  hung.resolve();
  await turn();
});

test("a signal ends what waits and what is out, whose place is free only once it returns", async () => {
  const stop = new AbortController();
  const all = ["a", "b", "c", "d"].map((at) => call(at, { signal: stop.signal }));
  stop.abort();
  for (const one of all) await assert.rejects(one.answer, { name: "AbortError" });
  const next = call("e");
  assert.deepEqual([all[3].went, next.went], [false, false]);
  all[0].resolve();
  await turn();
  assert.equal(next.went, true);
  for (const one of [...all.slice(1, 3), next]) one.resolve();
  await turn();
  await assert.rejects(call("f", { signal: stop.signal }).answer, { name: "AbortError" });
});

test("one that nobody waits for keeps its turn, however long nothing answers", async () => {
  const hung = ["a", "b", "c"].map((at) => call(at, { answerMs: 30 }));
  const closes = call("d", { patient: true });
  for (const one of hung) await assert.rejects(one.answer, /did not answer/);
  assert.equal(closes.went, false);
  assert.equal(hung[0].resolve(), false); // no one heard it
  assert.equal(closes.went, true);
  assert.equal(closes.resolve("closed"), true);
  assert.equal(await closes.answer, "closed");
  for (const one of hung) one.resolve();
});

test("what answered while the process was busy past the limit is heard", async () => {
  const answer = new Promise((resolve, reject) => ask({ at: "a", link: () => "a", answerMs: 20 }, (done) => {
    stat(import.meta.filename, (error, it) => done(error, it?.isFile()));
    const until = Date.now() + 100;
    while (Date.now() < until);
  }, (error, value) => (error ? reject(error) : resolve(value))));
  assert.equal(await answer, true);
});
