// ---------------------------------------------------------------------------
// A call the operator's subscription covers is on the ledger at no cost
// ---------------------------------------------------------------------------
// `pva_generate_image` through openai-codex draws on the operator's ChatGPT
// plan: nothing is charged per picture. It left no record at all, so an
// episode's ledger could not say how many pictures were made that way, and a
// reader could not tell "free" from "unrecorded". The real tool, with the
// image client stubbed, and the episode's journal read back.
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseJournal, JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { readBudget } from "@studio/contracts/src/budget.mjs";

let generated = 0;
let failNext: Error | null = null;
vi.mock("@av/codex-image", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@av/codex-image")>();
  class CodexImageClient {
    async generate() {
      if (failNext) { const error = failNext; failNext = null; throw error; }
      generated++;
      return { data: Buffer.from("png bytes"), model: "gpt-image", provider: "openai-codex" };
    }
  }
  return { ...actual, CodexImageClient };
});

const { registerCapabilityTools } = await import("../src/capability-tools.js");

const CHANNEL = "childrens";
const SERIES = "fairy-tales";
const EPISODE = "ep";

interface Tool {
  name: string;
  execute: (...args: unknown[]) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
}

describe("pva_generate_image through the operator's subscription", () => {
  let root: string;
  let dir: string;
  let previous: string | undefined;
  let tool: Tool;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pva-spend-included-"));
    dir = join(root, CHANNEL, "series", SERIES, "episodes", EPISODE);
    mkdirSync(join(dir, "journal"), { recursive: true });
    writeFileSync(join(root, CHANNEL, "series", SERIES, "pipeline.yaml"), "pipeline: series-production\nimage:\n  provider: openai-codex\n");
    previous = process.env.AVG_LIBRARY_ROOT;
    process.env.AVG_LIBRARY_ROOT = root;
    generated = 0;
    failNext = null;
    const tools: Tool[] = [];
    registerCapabilityTools({ registerTool: (t: Tool) => tools.push(t) } as never);
    tool = tools.find((t) => t.name === "pva_generate_image")!;
  });

  afterEach(() => {
    if (previous === undefined) delete process.env.AVG_LIBRARY_ROOT; else process.env.AVG_LIBRARY_ROOT = previous;
    rmSync(root, { recursive: true, force: true });
  });

  const budget = (limitMicros: number, currency = "USD") => writeFileSync(
    join(root, CHANNEL, "series", SERIES, "settings.yaml"),
    `budget:\n  currency: ${currency}\n  limitMicros: ${limitMicros}\n`,
  );
  const generate = (sceneId = "s1") => tool.execute("call-1", {
    channel: CHANNEL, series: SERIES, episode: EPISODE, sceneId, prompt: "a wolf at the door",
  }, undefined, undefined, { modelRegistry: { getApiKeyForProvider: async () => "a-subscription-token" } });
  it("is drawn though the settings cannot be read, which stops only what is paid", async () => {
    writeFileSync(join(root, CHANNEL, "series", SERIES, "settings.yaml"), "budget: [");
    const warned = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    expect((await generate()).isError).toBeFalsy();
    expect(generated).toBe(1);
    expect(warned.mock.calls.flat().join()).toMatch(/settings\.yaml/);
    warned.mockRestore();
  });

  const journal = () => existsSync(join(dir, JOURNAL_RELATIVE_PATH))
    ? parseJournal(readFileSync(join(dir, JOURNAL_RELATIVE_PATH), "utf-8"))
    : [];

  it("is recorded as a call that cost nothing, named as the subscription's", async () => {
    await generate();
    expect(existsSync(join(dir, "assets", "images", "s1.png"))).toBe(true);
    const events = journal().filter((e) => e.type.startsWith("spend-"));
    expect(events.map((e) => e.type)).toEqual(["spend-reserved", "spend-settled"]);
    expect(events[0]!.data).toMatchObject({
      capability: "image.generate", provider: "openai-codex", purpose: "image s1",
      estimate: { currency: "USD", micros: 0 },
    });
    expect((events[0]!.data as { profile: string }).profile).toMatch(/subscription/);
    expect(events[1]!.data).toMatchObject({ basis: "provider", cost: { micros: 0 } });
    expect((await readBudget(dir)).spentMicros).toBe(0);
  });

  it("is not held to the budget: a spent budget, or one in another currency, does not stop it", async () => {
    budget(0);
    await generate("s1");
    budget(1_000_000, "EUR");
    await generate("s2");
    expect(generated).toBe(2);
    expect(journal().filter((e) => e.type === "spend-settled")).toHaveLength(2);
  });

  it("leaves nothing open when the picture could not be made", async () => {
    failNext = new Error("the plan's image quota is used up");
    await expect(generate()).rejects.toThrow(/quota/);
    expect(journal().filter((e) => e.type.startsWith("spend-")).map((e) => e.type)).toEqual(["spend-reserved", "spend-released"]);
    expect((await readBudget(dir)).open).toEqual([]);
  });

  it("still makes the picture when the ledger cannot be written", async () => {
    // The journal's place taken by a directory: no event can be appended.
    mkdirSync(join(dir, JOURNAL_RELATIVE_PATH), { recursive: true });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    try {
      await generate();
      expect(generated).toBe(1);
      expect(existsSync(join(dir, "assets", "images", "s1.png"))).toBe(true);
      expect(warn).toHaveBeenCalledWith(expect.stringMatching(/spend ledger/));
    } finally {
      warn.mockRestore();
    }
  });
});
