// A disk that is slow, and answers each call, is not a silent one
// (look-threads.mjs): it is waited for however long all of them take.

import assert from "node:assert/strict";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { guardedNames } from "../src/guarded-names.mjs";
import { Lost, askOf, threads } from "../src/look-threads.mjs";

test("a thread that has not begun says nothing of the disk", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "slow-disk-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  threads.silentMs = 10;
  let looked = 0;
  let answer = null;
  threads.begin = () => ({
    ask: (question, done) => { answer = () => done(new Lost("it could not be begun")); },
    beats: () => {
      looked += 1;
      if (looked === 40) setImmediate(answer);
      return 0;
    },
    leave: () => assert.fail("it is not silent"),
    end: () => undefined,
  });
  const asked = askOf({ key: "x", leads: "" }, { what: "kind", memory: 1, of: root });
  await assert.rejects(asked, Lost);
  assert.ok(looked >= 40);
});

test("a disk is silent when one call is not answered, not when many take long", async (t) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "slow-disk-")));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  threads.silentMs = 10;
  // One more call has begun each time it is looked at, and all are answered after many looks.
  let looked = 0;
  let answer = null;
  threads.begin = () => ({
    ask: (question, done) => { answer = () => done(null, question.of.map(() => "")); },
    beats: () => {
      looked += 1;
      if (looked === 40) setImmediate(answer);
      return looked;
    },
    leave: () => assert.fail("it is not silent"),
    end: () => undefined,
  });
  assert.deepEqual((await guardedNames(root)).unknown, []);
  assert.ok(looked >= 40);
});
