// How much is said of what is wrong with a document: the first few, short, and the count of the others.

import { test } from "node:test";
import assert from "node:assert/strict";
import { FewProblems, PROBLEMS_SAID, clipped, inWords, recordProblems } from "../src/problems-said.mjs";
import { validateApproach } from "../src/film.mjs";

const bytes = (value) => Buffer.byteLength(typeof value === "string" ? value : JSON.stringify(value));
const problem = (message, path = "$.a") => ({ code: "x", path, message });

test("a text is cut within its bytes, never inside a character, and one that fits is as it is", () => {
  assert.equal(clipped("abc", 3), "abc");
  assert.equal(clipped("abcd", 3 + 3), "abcd");
  for (const text of ["a".repeat(1_000), "è".repeat(1_000), "波".repeat(1_000), "🌊".repeat(1_000)]) {
    for (const most of [20, 21, 22, 23]) {
      const cut = clipped(text, most);
      assert.ok(bytes(cut) <= most, `${text[0]} ${most}`);
      assert.match(cut, /^[^�]+…$/u);
    }
  }
});

test("a check's first few are kept, their message and their path cut, and the others counted", () => {
  const few = new FewProblems();
  for (let i = 0; i < 12; i += 1) few.push(problem("m".repeat(1_000), "p".repeat(1_000)));
  assert.deepEqual([few.problems.length, few.left], [PROBLEMS_SAID.each, 12 - PROBLEMS_SAID.each]);
  for (const each of few.problems) assert.deepEqual([bytes(each.message), bytes(each.path)], [PROBLEMS_SAID.message, PROBLEMS_SAID.path]);
  assert.match(inWords([problem("is none")], 7), /^\$\.a is none; and 7 more$/);
  assert.equal(inWords([problem("is none")]), "$.a is none");
});

test("a record's are bounded in number and in bytes, and every one left out is counted", () => {
  const many = recordProblems(Array.from({ length: 40 }, () => problem("m")), 3);
  assert.deepEqual([many.problems.length, many.left], [PROBLEMS_SAID.most, 3 + 40 - PROBLEMS_SAID.most]);
  // A control character is six bytes of JSON.
  const heavy = recordProblems(Array.from({ length: 10 }, () => problem("\u0001".repeat(1_000), "\u0001".repeat(1_000))), 0);
  assert.ok(bytes(heavy.problems) <= PROBLEMS_SAID.bytes);
  assert.ok(heavy.problems.length > 0 && heavy.problems.length < 10);
  assert.equal(heavy.left, 10 - heavy.problems.length);
});

test("an approach with 120,000 things wrong says the first few and counts them all", () => {
  const { problems, left } = validateApproach({ picture: { sources: Array(120_000).fill("x") } });
  assert.equal(problems.length, PROBLEMS_SAID.each);
  assert.equal(left + problems.length, 120_000 + 119_999);
});
