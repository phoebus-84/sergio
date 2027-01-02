// What the lines of a .uiignore say of a path: what the package `ignore`, which
// keeps to git's rules, says of it; and at a cost that grows with the line, not
// with the ways it could be read.

import { describe, expect, it } from "vitest";
import ignore from "ignore";
import { IgnoreRules, MOST_RULE, MOST_STEPS, type Cost } from "../src/workspace/ignore-rules.js";

const ask = async (lines: string[], rel: string, isFolder = false, cost: Cost = { steps: 0 }) => new IgnoreRules(lines).of(rel, isFolder, cost, () => null);
const asGit = (lines: string[], rel: string, isFolder = false) => {
  const { ignored, unignored } = ignore().add(lines).test(isFolder ? `${rel}/` : rel);
  return ignored ? "left out" : unignored ? "brought back" : null;
};

describe("the lines of a .uiignore", () => {
  it.each<[string, string[], string[]]>([
    ["a", ["a", "A", "x/a", "a/b"], ["ab", "x/ab"]],
    ["/a", ["a", "a/b"], ["x/a"]],
    ["a/b", ["a/b"], ["x/a/b", "a/x/b"]],
    ["*.psd", [".psd", "x.PSD", "x/y.psd"], ["psd", "a.psdx"]],
    ["a*b*c", ["abc", "a1b2c", "abcbc"], ["ab", "abcd"]],
    ["a?c", ["abc"], ["ac", "abbc"]],
    ["[a-c0-9_]x", ["bx", "7x", "_x"], ["dx", "x"]],
    ["**/b", ["b", "a/b", "a/a/b"], ["a/bb"]],
    ["a/**", ["a/b", "a/b/c"], ["a", "b"]],
    ["**/**/b", ["b", "a/b"], ["a/bb"]],
    ["/**", ["a", "a/b"], []],
    ["a/**/b", ["a/b", "a/x/b", "a/x/y/b"], ["a", "x/a/b"]],
    ["\\!a", ["!a"], ["a"]],
    ["\\#a", ["#a"], ["a"]],
    ["#a", [], ["#a", "a"]],
    ["a\\*", ["a*"], ["ab"]],
    ["a\\?", ["a?"], ["ab"]],
    ["a  ", ["a"], ["a  "]],
    ["a\\ ", ["a "], ["a"]],
    ["é", ["É"], ["e"]],
    ["[a", [], ["a", "[a"]],
    ["[z-a]", [], ["z", "-"]],
    ["a\\", [], ["a", "a\\"]],
    ["a//b", [], ["a/b"]],
    ["/", [], ["a"]],
  ])("%s", async (line, out, not) => {
    for (const rel of out) expect([rel, await ask([line], rel)]).toEqual([rel, "left out"]);
    for (const rel of not) expect([rel, await ask([line], rel)]).toEqual([rel, null]);
  });

  it("say of any path what they say as git reads them", async () => {
    let state = 7;
    const pick = <T,>(of: readonly T[]): T => {
      state = (Math.imul(state, 1103515245) + 12345) >>> 0;
      return of[(state >>> 8) % of.length]!;
    };
    const many = (most: number) => Array.from({ length: 1 + pick([...Array(most).keys()]) });
    const SIGNS = ["a", "b", "A", ".", "*", "*", "?", "**", "[ab]", "[a-c]", "+", "(", "$", "é", "-"];
    const word = (signs: readonly string[], most: number) => many(most).map(() => pick(signs)).join("");
    let said = 0;
    for (let round = 0; round < 20_000; round += 1) {
      const lines = many(4).map(() => `${pick(["", "", "!"])}${pick(["", "", "/"])}${many(4).map(() => pick(["**", "*", word(SIGNS, 4)])).join("/")}${pick(["", "", "/"])}`)
        // The package reads these three otherwise than git does.
        .filter((line) => !/\*{3}|\*\*\/\*\*|^!?\/\*\*\/?$/.test(line));
      const rel = many(5).map(() => `${pick(["a", "b"])}${word(["a", "b", "c", "B", ".", "é", "+", "$"], 3)}`).join("/");
      const isFolder = pick([true, false]);
      const verdict = await ask(lines, rel, isFolder);
      if (verdict !== null) said += 1;
      if (verdict !== asGit(lines, rel, isFolder)) expect([lines, rel, isFolder, verdict]).toEqual([lines, rel, isFolder, asGit(lines, rel, isFolder)]);
    }
    expect(said).toBeGreaterThan(2_000);
  });

  it("are applied up to their longest, and one that is longer is passed over alone", async () => {
    const long = "a".repeat(MOST_RULE);
    expect([await ask([long], long), await ask([`${long}a`, "b"], `${long}a`), await ask([`${long}a`, "b"], "b")]).toEqual(["left out", null, "left out"]);
    // Counted in bytes.
    expect(await ask(["é".repeat(MOST_RULE / 2 + 1)], "é".repeat(MOST_RULE / 2 + 1))).toBeNull();
  });

  it("cost no more than a line's length for each letter of a path, however many stars it has", async () => {
    const name = "a".repeat(255), deep = `${"a/".repeat(2_000)}c`;
    for (const [line, rel] of [["a*".repeat(MOST_RULE / 2 - 1) + "b", name], ["*a".repeat(MOST_RULE / 2 - 1) + "b", name], [`${"**/a/".repeat(200)}b`, deep], [`x${"/**/a".repeat(200)}/b`, `x/${deep}`], [`${"**/*a*a/".repeat(100)}b`, deep]] as const) {
      const cost: Cost = { steps: 0 };
      const rules = new IgnoreRules([line]);
      // Of the path alone: what is above it is asked once for all that is in it.
      await rules.of(rel, false, { steps: 0 }, () => null);
      expect(await rules.of(rel, false, cost, () => null), line.slice(0, 20)).toBeNull();
      expect(cost.steps, line.slice(0, 20)).toBeLessThan(2 * line.length * rel.length);
    }
  });

  it("count each sign of a bracket", async () => {
    const cost: Cost = { steps: 0 };
    await ask([`*[${"bcdefgh".repeat(20)}]x`], "a".repeat(100), false, cost);
    expect(cost.steps).toBeGreaterThan(100 * 140);
  });

  it("are applied no more once they have cost what they may", async () => {
    expect([await ask(["b", "a"], "b", false, { steps: MOST_STEPS - 1 }), await ask(["b", "a"], "b", false, { steps: MOST_STEPS })]).toEqual(["left out", null]);
  });

  it("give way while they are gone through", async () => {
    let asked = 0;
    await new IgnoreRules(Array.from({ length: 1_000 }, (_, i) => `q${i}`)).of("a", false, { steps: 0 }, () => { asked += 1; return null; });
    expect(asked).toBe(1_000);
  });
});
