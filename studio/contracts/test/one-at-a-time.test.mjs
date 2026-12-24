// Changes of one library, judged as if one were made after the other
// (one-at-a-time.mjs): a move alone, writes side by side, in the order asked.

import assert from "node:assert/strict";
import test from "node:test";
import { madeAtOnce, madeInTurn, madeSoFar } from "../src/one-at-a-time.mjs";

/** Works that end when told to, and what is under way. */
function works(root) {
  const under = [];
  const begin = (name, alone) => {
    let end;
    const ended = new Promise((resolve, reject) => { end = (error) => (error ? reject(error) : resolve(name)); });
    const done = madeInTurn(root, { alone }, async () => {
      under.push(name);
      try {
        return await ended;
      } finally {
        under.splice(under.indexOf(name), 1);
      }
    });
    done.catch(() => undefined);
    return { end, done };
  };
  return { under, begin };
}
const turn = () => new Promise((resolve) => setImmediate(resolve));

test("writes go side by side, and a move alone, in the order they were asked", async () => {
  const root = "/library/one";
  const { under, begin } = works(root);
  const [a, b, move, c, last] = [begin("a"), begin("b"), begin("move", true), begin("c"), begin("last", true)];
  await turn();
  assert.deepEqual(under, ["a", "b"], "what comes after a move waits for it");
  a.end();
  await a.done;
  await turn();
  assert.deepEqual(under, ["b"]);
  b.end();
  await b.done;
  await turn();
  assert.deepEqual(under, ["move"]);
  assert.deepEqual(madeSoFar(root), { alone: 0, beside: 2 });
  move.end(new Error("stopped"));
  await assert.rejects(move.done, /stopped/);
  await turn();
  assert.deepEqual(under, ["c"], "one that fails lets the next in");
  assert.deepEqual(madeSoFar(root), { alone: 1, beside: 2 }, "and counts: some of it may be made");
  c.end();
  last.end();
  assert.equal(await last.done, "last");
  madeAtOnce(root);
  madeAtOnce(root, { alone: true });
  assert.deepEqual(madeSoFar(root), { alone: 3, beside: 4 });
});

test("libraries do not wait for one another", async () => {
  const [one, two] = [works("/library/two"), works("/library/three")];
  const move = one.begin("move", true);
  const other = two.begin("other", true);
  await turn();
  assert.deepEqual([one.under, two.under], [["move"], ["other"]]);
  move.end();
  other.end();
  await Promise.all([move.done, other.done]);
});
