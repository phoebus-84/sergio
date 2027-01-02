// ---------------------------------------------------------------------------
// .uiignore rules: defaults, then a layer per folder, the deeper one winning
// ---------------------------------------------------------------------------

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import * as fs from "node:fs/promises";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mostOf } from "@studio/contracts/src/held-files.mjs";
import { MOST_STEPS, type Cost } from "../src/workspace/ignore-rules.js";
import { DEFAULT_UIIGNORE, MOST_LAYERS, UiIgnore } from "../src/workspace/uiignore.js";

let ch: string;

beforeEach(async () => {
  ch = mkdtempSync(join(tmpdir(), "uiignore-"));
  await fs.mkdir(join(ch, "series", "s1", "episodes", "e1"), { recursive: true });
});

afterEach(async () => {
  await fs.rm(ch, { recursive: true, force: true });
});

describe("UiIgnore", () => {
  it("leaves out the defaults anywhere in the channel", async () => {
    const rules = await UiIgnore.forDirectory(ch, ch);
    for (const file of ["bun.lock", "package-lock.json", "pnpm-lock.yaml", "media.lock.jsonl", "series/s1/kits.lock.json", "x.tmp", "t.bak.json"]) {
      expect(await rules.isIgnored(join(ch, file), false), file).toBe(true);
    }
    for (const dir of ["node_modules", ".git", ".cache", "series/s1/node_modules"]) {
      expect(await rules.isIgnored(join(ch, dir), true), dir).toBe(true);
    }
    for (const file of ["channel.md", "pipeline.yaml", "series/s1/spec.json", ".uiignore", "locksmith.md"]) {
      expect(await rules.isIgnored(join(ch, file), false), file).toBe(false);
    }
  });

  it("matches a folder pattern only against folders", async () => {
    const rules = await UiIgnore.forDirectory(ch, ch);
    expect(await rules.isIgnored(join(ch, "node_modules"), false)).toBe(false);
    expect(await rules.isIgnored(join(ch, "node_modules"), true)).toBe(true);
  });

  it("reads each .uiignore from the channel down to the folder listed, the deeper one winning", async () => {
    await fs.writeFile(join(ch, ".uiignore"), "# the channel's\n*.psd\n!media.lock.jsonl\n");
    await fs.writeFile(join(ch, "series", "s1", ".uiignore"), "!*.psd\n/notes/\n");
    const atSeries = await UiIgnore.forDirectory(ch, join(ch, "series", "s1"));
    expect(await atSeries.isIgnored(join(ch, "series", "s1", "cover.psd"), false)).toBe(false);
    expect(await atSeries.isIgnored(join(ch, "series", "s1", "notes"), true)).toBe(true);
    // Anchored to the series: a notes/ deeper down is not the series' notes/.
    expect(await atSeries.isIgnored(join(ch, "series", "s1", "episodes", "notes"), true)).toBe(false);

    const atChannel = await UiIgnore.forDirectory(ch, ch);
    expect(await atChannel.isIgnored(join(ch, "cover.psd"), false)).toBe(true);
    expect(await atChannel.isIgnored(join(ch, "media.lock.jsonl"), false)).toBe(false);
  });

  it("leaves out everything below a folder that is itself left out", async () => {
    await fs.mkdir(join(ch, "node_modules", "pkg"), { recursive: true });
    const inside = await UiIgnore.forDirectory(ch, join(ch, "node_modules", "pkg"));
    expect(inside.inherited).toBe(true);
    expect(await inside.isIgnored(join(ch, "node_modules", "pkg", "README.md"), false)).toBe(true);
  });

  it("applies a file up to its longest, and one that is longer not at all, with those above it in force", async () => {
    const most = mostOf("ignore"), line = "a.md\n", s1 = join(ch, "series", "s1");
    await fs.writeFile(join(ch, ".uiignore"), "b.md\n");
    const leftOut = async () => {
      const rules = await UiIgnore.forDirectory(ch, s1);
      return [await rules.isIgnored(join(s1, "a.md"), false), await rules.isIgnored(join(s1, "b.md"), false)];
    };
    await fs.writeFile(join(s1, ".uiignore"), line.padEnd(most, "#"));
    expect(await leftOut()).toEqual([true, true]);
    await fs.writeFile(join(s1, ".uiignore"), line.padEnd(most + 1, "#"));
    expect(await leftOut()).toEqual([false, true]);
  });

  it("applies those of the folders on the way up to what they may be together, the nearest to the channel first", async () => {
    const most = mostOf("ignore"), e1 = join(ch, "series", "s1", "episodes", "e1");
    for (const [i, dir] of [ch, join(ch, "series"), join(ch, "series", "s1")].entries()) await fs.writeFile(join(dir, ".uiignore"), `${i}.md\n`.padEnd(most, "#"));
    const rules = await UiIgnore.forDirectory(ch, e1);
    expect([await rules.isIgnored(join(e1, "0.md"), false), await rules.isIgnored(join(e1, "1.md"), false), await rules.isIgnored(join(e1, "2.md"), false)]).toEqual([true, true, false]);
  });

  it("ends with the defaults alone where the rest cost more than they may in one listing", async () => {
    await fs.writeFile(join(ch, ".uiignore"), "b.md\na.md\n");
    const rules = await UiIgnore.forDirectory(ch, ch);
    expect([await rules.isIgnored(join(ch, "b.md"), false), await rules.isIgnored(join(ch, "x.tmp"), false)]).toEqual([true, true]);
    // One count for a listing, whatever folder of it has a file of its own.
    await fs.writeFile(join(ch, "series", ".uiignore"), "c.md\n");
    const before = await rules.enter(join(ch, "series"));
    (rules as unknown as { pace: { cost: Cost } }).pace.cost.steps = MOST_STEPS;
    expect(await before.isIgnored(join(ch, "series", "c.md"), false)).toBe(false);
    const below = await rules.enter(join(ch, "series"));
    expect([await rules.isIgnored(join(ch, "b.md"), false), await below.isIgnored(join(ch, "series", "b.md"), false), await below.isIgnored(join(ch, "series", "x.tmp"), false)]).toEqual([false, false, true]);
  });

  it("applies the files of so many folders on the way and no more, and counts none that says nothing", async () => {
    let dir = ch;
    const at: string[] = [];
    for (let i = 0; i <= MOST_LAYERS + 1; i += 1) {
      // Every other one says nothing.
      await fs.writeFile(join(dir, ".uiignore"), `${i}.md\n`);
      dir = join(dir, "d");
      await fs.mkdir(dir);
      await fs.writeFile(join(dir, ".uiignore"), "# nothing\n");
      at.push(dir = join(dir, "d"));
      await fs.mkdir(dir);
    }
    const rules = await UiIgnore.forDirectory(ch, dir);
    const said = await Promise.all(at.map((_dir, i) => rules.isIgnored(join(dir, `${i}.md`), false)));
    expect(said).toEqual(at.map((_dir, i) => i < MOST_LAYERS));
  });

  it("counts what it costs to ask each file of each folder on the way", async () => {
    const one = async (files: number): Promise<number> => {
      const rules = await UiIgnore.forDirectory(ch, join(ch, "series", "s1", "episodes", "e1"));
      for (let i = 0; i < files; i += 1) await rules.isIgnored(join(ch, "series", "s1", "episodes", "e1", `${i}.md`), false);
      return (rules as unknown as { pace: { cost: Cost } }).pace.cost.steps;
    };
    for (const dir of [[], ["series"], ["series", "s1"]]) await fs.writeFile(join(ch, ...dir, ".uiignore"), "q");
    expect(await one(100)).toBeGreaterThan(100 * 3 * ch.length);
  });

  it("lets whoever else asks be answered while its lines are gone through", async () => {
    const line = `*${"a".repeat(120)}b\n`;
    await fs.writeFile(join(ch, ".uiignore"), line.repeat(Math.floor(mostOf("ignore") / line.length)));
    const rules = await UiIgnore.forDirectory(ch, ch);
    let answered = 0, isOver = false;
    const asks = (): void => { if (!isOver) setImmediate(() => { answered += 1; asks(); }); };
    asks();
    for (let i = 0; i < 20; i += 1) expect(await rules.isIgnored(join(ch, `${"a".repeat(240)}${i}`), false)).toBe(false);
    isOver = true;
    expect(answered).toBeGreaterThan(1);
  });

  it("has defaults that are valid patterns with comments", () => {
    expect(DEFAULT_UIIGNORE.some((l) => l.startsWith("#"))).toBe(true);
    expect(DEFAULT_UIIGNORE).toContain("*.lock");
  });
});
