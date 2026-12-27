// A record's YAML is read in time that grows with its text, and as `parse` reads it.

import { expect, it, vi } from "vitest";
import { isMap, isSeq, parse, parseDocument } from "yaml";
import { MergesTooMany, nodesBuilt, parseLinear } from "../src/linear-yaml.js";
import { writtenLength } from "../src/written-length.js";

const outcome = (read: (text: string) => unknown, text: string): unknown => {
  try {
    return { read: read(text) };
  } catch (error) {
    return { refused: (error as Error).message, name: (error as Error).name };
  }
};
const many = (n: number, line: (i: number) => string) => Array.from({ length: n }, (_, i) => line(i)).join("");

it.each<[string, string]>([
  ["nothing", ""], ["a comment", "# x\n"], ["a mapping", "a: 1\nb: [1, {c: 2}]\n"], ["a key twice", "a: 1\nb: 2\na: 3\n"], ["at the first line's start", "a: 1\na: 2"],
  ["in a mapping in a mapping", "x:\n  a: 1\n  a: 2\n"], ["in a flow", "x: {a: 1, b: 2, a: 3}\n"], ["a flow's bare keys", "{a, b, a}"], ["in a key", "? {a: 1, a: 2}\n: 1\n"],
  ["two, the inner one first", "x:\n  a: 1\n  a: 2\nx: 3\n"], ["quoted and not", "a: 1\n'a': 2\n"], ["a number and its text", "1: a\n'1': b\n"], ["one number written twice over", "1: a\n0x1: b\n"], ["1 and 1.0", "1: a\n1.0: b\n"],
  ["zero and its negative", "0: a\n-0: b\n"], ["no number, twice", ".nan: a\n.nan: b\n"], ["null, twice", "~: a\nnull: b\n"], ["no key, twice", "? \n: a\n? \n: b\n"], ["true, twice", "true: a\nTrue: b\n"],
  ["anchored", "&x a: 1\n&y a: 2\n"], ["tagged", "!!str a: 1\n!!str a: 2\n"], ["an alias of a key", "&x a: 1\n*x : 2\n"], ["collections as keys", "[a]: 1\n[a]: 2\n"], ["what every object has", "__proto__: 1\nconstructor: 2\n"],
  ["twice, and another error after", "a: 1\na: 2\nb: [\n"], ["another error, and twice after", "b: ]\na: 1\na: 2\n"], ["twice in a second document", "a: 1\n---\na: 1\na: 2\n"], ["a merge", "%YAML 1.1\n---\nx: &x {a: 1}\ny:\n  <<: *x\n  a: 2\n"], ["two merges", "%YAML 1.1\n---\nx: &x {a: 1}\ny:\n  <<: *x\n  <<: *x\n"],
  ["a set", "%YAML 1.1\n---\nx: !!set {a, b, a}\n"], ["an ordered map", "%YAML 1.1\n---\nx: !!omap\n- a: 1\n- a: 2\n"], ["an alias of nothing", "a: *b\n"], ["aliases past the limit", `a: &a 1\nb: [${"*a, ".repeat(101)}]\n`], ["aliases at it", `a: &a 1\nb: [${"*a, ".repeat(100)}]\n`],
  ["nested", `${"[".repeat(200)}${"]".repeat(200)}`], ["a line of text that is long", `x: 1\n${"y".repeat(50)}: "${"z".repeat(90)}"\n${"y".repeat(50)}: 2\n`],
  ["windows' lines", "a: 1\r\nb: 2\r\na: 3\r\n"], ["bad indentation", "a: 1\n  b: 2\n"], ["a tab", "a:\n\t- 1\n"], ["a bad escape", 'a: "\\q"\n'],
  // Long enough that the words of the refusal are not the parser's own but the same.
  ["many keys", many(1200, (i) => `k${i}: 1\n`)], ["many keys, the last twice", `${many(1200, (i) => `k${i}: 1\n`)}k1199: 2\n`], ["many, indented, the first twice", `x:\n${many(1200, (i) => `    k${i}: 1\n`)}    k0: 2\n    k1: 2\n`],
  ["many in a flow, twice in the middle", `{${many(600, (i) => `k${i}, `)}k7, ${many(600, (i) => `m${i}, `)}}`], ["many, after a line that is long", `${many(1200, (i) => `k${i}: 1\n`)}l: ${"z".repeat(200)}\nk1: 2\n`],
  ["many, a long key", `${"y".repeat(100)}: 1\n${many(1200, (i) => `k${i}: 1\n`)}${"y".repeat(100)}: 2\n`], ["many, and an error before", `z: ]\n${many(1200, (i) => `k${i}: 1\n`)}k1: 2\n`],
  ["many, and a bad escape before", `z: "\\q"\n${many(1200, (i) => `k${i}: 1\n`)}k1: 2\n`], ["many, and a bad escape after", `${many(1200, (i) => `k${i}: 1\n`)}k1: 2\nz: "\\q"\n`], ["many, and no number twice", `.nan: 1\n${many(1200, (i) => `k${i}: 1\n`)}.nan: 2\n`],
])("%s: the same is read, or refused in the same words", (_name, text) => {
  expect(outcome(parseLinear, text)).toEqual(outcome((source) => parse(source, { logLevel: "error" }), text));
});

it("a mapping's keys are looked up, not held against each other", () => {
  const has = vi.spyOn(Set.prototype, "has");
  try {
    for (const n of [1000, 4000]) {
      has.mockClear();
      parseLinear(many(n, (i) => `k${i}: 1\n`));
      expect(has.mock.calls.length).toBeLessThan(3 * n);
      expect(has.mock.calls.length).toBeGreaterThanOrEqual(n);
    }
  } finally {
    has.mockRestore();
  }
});

it("a document's length is that of its JSON, each alias written out, and is worked out once for each thing", () => {
  for (const text of ["a: 1\nb: [x, true, null, 1.5]\nc: {d: {}}\n", "a: &a [x, y, z]\nb: [*a, *a, *a]\n", "[]", "x"]) {
    const doc: unknown = parse(text);
    expect(Math.abs(writtenLength(doc) - JSON.stringify(doc).length)).toBeLessThan(10);
  }
  expect(writtenLength(parse("a: 1\nmetadata: {b: 1}\nc: {metadata: 1}\n"), "metadata")).toBe(writtenLength({ a: 1, c: { metadata: 1 } }));
  expect(writtenLength(parse("a: &a [*a]\n"))).toBe(Infinity);
  // Twenty times ten times over: written out, more than there is room for anywhere.
  let doc: unknown = "x";
  for (let i = 0; i < 20; i++) doc = Array(10).fill(doc);
  expect(writtenLength(doc)).toBeGreaterThan(1e20);
});

it.each<[string, string]>([
  ["one mapping", "x: &x {a: 1}\ny: {<<: *x, b: 2}\n"], ["a list of them", "x: &x {a: 1}\nw: &w {a: 3, c: 4}\ny: {<<: [*x, *w], b: 2}\n"], ["a list by its name", "x: &x {a: 1}\nl: &l [*x, *x]\ny: {<<: *l}\n"], ["one that merges another", "x: &x {a: 1}\ny: &y {<<: *x, b: 2}\nz: {<<: *y}\n"],
  ["written in place", "y: {<<: {a: 1}, b: 2}\n"], ["what is no mapping", "x: &x 3\ny: {<<: *x}\n"], ["a name there is not", "y: {<<: *x}\n"], ["a name given again", "x: &x {a: 1}\nw: &x {a: 2}\ny: {<<: *x}\n"], ["the key as a text", 'x: &x {a: 1}\ny: {"<<": *x}\n'],
])("merges of YAML 1.1, %s: read, or refused in the same words", (_name, text) => {
  const whole = `%YAML 1.1\n---\n${text}`;
  expect(outcome(parseLinear, whole)).toEqual(outcome((source) => parse(source, { logLevel: "error" }), whole));
  expect(outcome(parseLinear, text)).toEqual(outcome((source) => parse(source, { logLevel: "error" }), text));
});

/** A mapping merged `times` times, as `line` writes one of them. */
const merged = (head: string, line: (i: number) => string, times = 600) => `${head}a: &a {${Array.from({ length: 900 }, (_, i) => `k${i}: 1`).join(", ")}}\n${Array.from({ length: times }, (_, i) => line(i)).join("")}`;

it.each<[string, string, (i: number) => string]>([
  ["the key of YAML 1.1", "%YAML 1.1\n---\n", (i) => `b${i}: {<<: *a}\n`], ["in a block", "%YAML 1.1\n---\n", (i) => `b${i}:\n  <<: *a\n  c: 1\n`], ["a list of names", "%YAML 1.1\n---\n", (i) => `b${i}: {<<: [*a]}\n`],
  ["a pair of a list", "%YAML 1.1\n---\n", (i) => `b${i}: [<<: *a]\n`], ["in !!pairs", "%YAML 1.1\n---\n", (i) => `b${i}: !!pairs [<<: *a]\n`], ["in a list of lists", "%YAML 1.1\n---\n", (i) => `b${i}: [[{<<: *a}]]\n`],
  ["its tag, in YAML 1.2", "", (i) => `b${i}: {!!merge <<: *a}\n`], ["its tag, in a block", "", (i) => `b${i}:\n  !!merge <<: *a\n`], ["its tag on another word", "", (i) => `b${i}: {!!merge x: *a}\n`], ["its tag on a text", "", (i) => `b${i}: {!!merge "<<": *a}\n`],
  ["its whole tag", "", (i) => `b${i}: {!<tag:yaml.org,2002:merge> <<: *a}\n`], ["a handle for it", "%TAG !m! tag:yaml.org,2002:\n---\n", (i) => `b${i}: {!m!merge <<: *a}\n`], ["the first handle made it", "%TAG ! tag:yaml.org,2002:\n---\n", (i) => `b${i}: {!merge <<: *a}\n`],
  ["a list named where it is first merged", "%YAML 1.1\n---\n", (i) => (i === 0 ? "b0: {<<: &l [*a]}\n" : `b${i}: {<<: *l}\n`)],
  ["its tag, a list by its name", "l: &l [1]\n", (i) => (i === 0 ? "m: &m [*a]\n" : `b${i}: {!!merge <<: *m}\n`)],
])("%s merges, and is counted: many are not built, and a few are read as the tools read them", (_name, head, line) => {
  const few = merged(head, line, 3);
  expect(outcome(parseLinear, few)).toEqual(outcome((source) => parse(source, { logLevel: "error" }), few));
  expect(outcome(parseLinear, few)).toHaveProperty("read");
  expect(() => parseLinear(merged(head, line))).toThrow(MergesTooMany);
});

it("a list is gone through as often, however many times it is named in a merge", () => {
  const steps = [2, 200].map((times) => {
    const doc = parseDocument(`%YAML 1.1\n---\na: &a {k: 1}\nl: &l [${"*a, ".repeat(50)}]\n${Array.from({ length: times }, (_, i) => `b${i}: {<<: *l}\n`).join("")}`);
    const list = isMap(doc.contents) ? doc.contents.get("l", true) : null;
    if (!isSeq(list)) throw new Error("the list is not there");
    // Each look at one of its fifty is counted.
    let looks = 0;
    list.items = new Proxy(list.items, { get: (items, key, self) => { if (typeof key === "string" && /^\d+$/.test(key)) looks += 1; return Reflect.get(items, key, self); } });
      const built = nodesBuilt(doc);
    return { looks, built };
  });
  expect(steps[0]!.looks).toBeGreaterThanOrEqual(50);
  expect(steps[1]!.looks).toBe(steps[0]!.looks);
  // And what each merge copies is counted all the same: fifty times a mapping of three nodes.
  expect(steps[1]!.built - steps[0]!.built).toBeGreaterThanOrEqual(198 * 150);
});

it("what only looks like a merge is none, however often it is there", () => {
  // Where the tag is used once, the bare word is still a word in YAML 1.2.
  for (const line of [(i: number) => (i === 0 ? "z: {!!merge <<: *a}\n" : i < 60 ? `b${i}: {<<: *a}\n` : `c${i}: {<<: x}\n`), (i: number) => `b${i}: {<<: {x: 1}}\n`]) {
    const text = merged("", line);
    expect(outcome(parseLinear, text)).toEqual(outcome((source) => parse(source, { logLevel: "error" }), text));
    expect(outcome(parseLinear, text)).toHaveProperty("read");
  }
});

it("the bare word of YAML 1.2 is not counted, though the text merges by the tag elsewhere", () => {
  // Eight mappings, each named as often as an alias may be: counted as merges, two million nodes.
  const text = `${Array.from({ length: 8 }, (_, m) => `m${m}: &m${m} {${Array.from({ length: 1000 }, (__, i) => `k${i}: 1`).join(", ")}}\n${Array.from({ length: 90 }, (__, i) => `b${m}x${i}: {<<: *m${m}}\n`).join("")}`).join("")}z: {!!merge <<: *m0}\n`;
  expect(parseLinear(text)).toEqual(parse(text));
});

it("merges are counted by what they copy, those in what is merged too, before anything is built", () => {
  const chain = (depth: number, tail: string) => `%YAML 1.1\n---\na0: &a0 {${Array.from({ length: 10 }, (_, i) => `k${i}: 1`).join(", ")}}\n${Array.from({ length: depth }, (_, i) => `a${i + 1}: &a${i + 1} {${Array.from({ length: 5 }, (_, j) => `m${j}: {<<: *a${i}}`).join(", ")}}\n`).join("")}${tail}`;
  expect(() => parseLinear(chain(12, "z: {<<: *a12}\n"))).toThrow(MergesTooMany);
  expect(parseLinear(chain(2, "z: {<<: *a2}\n"))).toEqual(parse(chain(2, "z: {<<: *a2}\n")));
  // A name inside a list stands for what had it there, whatever has it since.
  const renamed = `%YAML 1.1\n---\nx: &x {${Array.from({ length: 1200 }, (_, i) => `k${i}: 1`).join(", ")}}\nl: &l [*x]\ny: &x {a: 1}\n${Array.from({ length: 600 }, (_, i) => `b${i}: {<<: *l}\n`).join("")}`;
  expect(() => parseLinear(renamed)).toThrow(MergesTooMany);
  // Named in a list, each time counts.
  const listed = (times: number) => `%YAML 1.1\n---\na: &a {${Array.from({ length: 1200 }, (_, i) => `k${i}: 1`).join(", ")}}\n${Array.from({ length: times }, (_, i) => `b${i}: {<<: [${"*a, ".repeat(30)}]}\n`).join("")}`;
  expect(() => parseLinear(listed(20))).toThrow(MergesTooMany);
  expect(parseLinear(listed(1))).toMatchObject({ b0: { k1199: 1 } });
  // The same text of YAML 1.2, where nothing is merged, is read.
  const plain = chain(12, "").replace("%YAML 1.1\n---\n", "");
  expect(outcome(parseLinear, plain)).toEqual(outcome((source) => parse(source, { logLevel: "error" }), plain));
});
