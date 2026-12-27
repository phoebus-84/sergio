// ---------------------------------------------------------------------------
// Paid tools go through the spend ledger (avg-91o)
// ---------------------------------------------------------------------------
// `pva_generate_image` used to POST to fal.run with nothing recorded and
// nothing to stop it. These run the real tool against a stubbed `fetch` and
// read the episode's journal: the call is reserved before the request and
// settled after, and a call the budget cannot cover never reaches fal.
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { registerCapabilityTools } from "../src/capability-tools.js";
import { fluxDevV1 } from "@av/fal-media";
import { falCall, falEstimate, paidCall, providerCost } from "../src/spend.js";
import { costOf } from "../src/cost-tools.js";
import { runHostedTool } from "../mcp/host.js";
import { stepPerCall } from "../src/run-context.js";
import { parseJournal, JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";

const CHANNEL = "childrens";
const SERIES = "fairy-tales";
const EPISODE = "ep";

interface Tool {
  name: string;
  execute: (...args: unknown[]) => Promise<{ content: Array<{ text: string }>; isError?: boolean }>;
}

describe("falEstimate", () => {
  it("prices a model from its profile, by endpoint or profile id", () => {
    expect(falEstimate("fal-ai/flux/dev")).toEqual({
      estimate: { currency: "USD", micros: 25_000 }, priced: true, profile: "fal-ai/flux/dev@v1", note: expect.stringMatching(/are not on its pages/),
    });
    expect(falEstimate("minimax/h3/image-to-video@v1").estimate.micros).toBe(650_000);
    expect(falEstimate("fal-ai/wan/v2.2-a14b/image-to-video/turbo")).toMatchObject({ priced: true, estimate: { micros: 100_000 }, profile: "wan/v2.2-a14b/image-to-video/turbo@v1" });
  });

  it("prices the request it is given, not the model's default one", () => {
    expect(falEstimate("fal-ai/flux/dev", { image_size: "square_hd" }).estimate.micros).toBe(50_000);
    expect(falEstimate("minimax/h3/image-to-video@v1", { resolution: "480P", duration: 4 }).estimate.micros).toBe(200_000);
  });

  it("says when nobody knows what a model costs, and why", () => {
    expect(falEstimate("fal-ai/someone-elses-model")).toMatchObject({ priced: false, estimate: { micros: 0 }, note: expect.stringMatching(/no profile of this model/) });
    expect(falEstimate("fal-ai/flux/dev", { image_size: "poster" })).toMatchObject({ priced: false, estimate: { micros: 0 }, note: expect.stringMatching(/no price for image_size poster/) });
  });
});

describe("providerCost", () => {
  it("turns fal's amount into ledger money, and nothing into null", () => {
    expect(providerCost({ amount: 0.48, currency: "USD" })).toEqual({ currency: "USD", micros: 480_000 });
    expect(providerCost(null)).toBeNull();
  });
});

describe("pva_generate_image on the ledger", () => {
  let root: string;
  let dir: string;
  let previous: { root?: string; fal?: string };
  let fetchMock: ReturnType<typeof vi.fn>;
  let tool: Tool;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pva-spend-"));
    dir = join(root, CHANNEL, "series", SERIES, "episodes", EPISODE);
    mkdirSync(join(dir, "journal"), { recursive: true });
    previous = { root: process.env.AVG_LIBRARY_ROOT, fal: process.env.FAL_KEY };
    process.env.AVG_LIBRARY_ROOT = root;
    process.env.FAL_KEY = "fal-key-for-tests";

    fetchMock = vi.fn(async (url: string) => {
      if (url.startsWith("https://fal.run/")) {
        return new Response(JSON.stringify({ images: [{ url: "https://cdn.example/s1.jpg" }], seed: 7 }), { status: 200 });
      }
      return new Response(Buffer.from("jpeg bytes"), { status: 200 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const tools: Tool[] = [];
    registerCapabilityTools({ registerTool: (t: Tool) => tools.push(t) } as never);
    tool = tools.find((t) => t.name === "pva_generate_image")!;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    if (previous.root === undefined) delete process.env.AVG_LIBRARY_ROOT; else process.env.AVG_LIBRARY_ROOT = previous.root;
    if (previous.fal === undefined) delete process.env.FAL_KEY; else process.env.FAL_KEY = previous.fal;
    rmSync(root, { recursive: true, force: true });
  });

  const budget = (limitMicros: number) => writeFileSync(
    join(root, CHANNEL, "series", SERIES, "settings.yaml"),
    `budget:\n  currency: USD\n  limitMicros: ${limitMicros}\n`,
  );
  const generate = () => tool.execute("call-1", {
    channel: CHANNEL, series: SERIES, episode: EPISODE, sceneId: "s1", prompt: "a wolf at the door",
  }, undefined, undefined, {});
  const journal = () => existsSync(join(dir, JOURNAL_RELATIVE_PATH))
    ? parseJournal(readFileSync(join(dir, JOURNAL_RELATIVE_PATH), "utf-8"))
    : [];

  it("reserves before the request and settles at the estimate after", async () => {
    budget(1_000_000);
    const result = await generate();
    expect(result.isError).toBeFalsy();
    expect(existsSync(join(dir, "assets", "images", "s1.jpg"))).toBe(true);

    const events = journal().filter((e) => e.type.startsWith("spend-"));
    expect(events.map((e) => e.type)).toEqual(["spend-reserved", "spend-settled"]);
    expect(events[0]!.data).toMatchObject({
      capability: "image.generate", provider: "fal", profile: "fal-ai/flux/dev@v1",
      purpose: "image s1", estimate: { currency: "USD", micros: 25_000 },
    });
    // fal.run's synchronous answer carries no cost, so the estimate stands.
    expect(events[1]!.data).toMatchObject({ basis: "estimate", cost: { micros: 25_000 } });
  });

  // fal charges $0.025 a megapixel for the first and $0.15 a picture for the second (#310): the ledger let 200 and 333 through.
  it.each([
    ["fal-ai/flux/dev", "16:9", 25_000, 40],
    ["fal-ai/flux/dev", "1:1", 50_000, 20],
    ["fal-ai/nano-banana-pro", "16:9", 150_000, 6],
  ])("a budget of one dollar draws as many pictures as fal's price allows: %s at %s", async (model, aspectRatio, each, allowed) => {
    budget(1_000_000);
    const draw = (n: number) => tool.execute("call", { channel: CHANNEL, series: SERIES, episode: EPISODE, sceneId: `s${n}`, prompt: "a wolf", model, aspectRatio }, undefined, undefined, {});
    for (let n = 1; n <= allowed; n++) await draw(n);
    await expect(draw(allowed + 1)).rejects.toThrow(/past its \$1\.00 budget/);
    const settled = journal().filter((e) => e.type === "spend-settled");
    expect(settled.map((e) => (e.data as { cost: { micros: number } }).cost.micros)).toEqual(Array(allowed).fill(each));
    expect(fetchMock.mock.calls.filter(([url]) => String(url).startsWith("https://fal.run/"))).toHaveLength(allowed);
    expect(JSON.parse(readFileSync(join(dir, "assets", "images", "s1.provenance.json"), "utf-8")).cost).toMatchObject({ basis: "estimate", amount: each / 1_000_000 });
  });

  it("a film's scene is held to the same price as an episode", async () => {
    const film = join(root, "the-film");
    const scene = join(film, "scenes", "sc01");
    mkdirSync(join(scene, "journal"), { recursive: true });
    writeFileSync(join(film, "film.yaml"), "title: A film\n");
    writeFileSync(join(film, "settings.yaml"), "budget:\n  currency: USD\n  limitMicros: 30000\n");
    const draw = (sceneId: string) => tool.execute("call", { channel: "the-film", series: "sc01", episode: "_", sceneId, prompt: "a wolf" }, undefined, undefined, {});
    await draw("a");
    await expect(draw("b")).rejects.toThrow(/about \$0\.025\) would take .* past its \$0\.03 budget/);
  });

  describe("a model paid by the token", () => {
    const byTokens = (reserve?: number) => falCall("image.generate", {
      ...fluxDevV1, profileId: "someone/by-tokens@v1", pricing: { currency: "USD", source: { readOn: "2026-01-01", from: "this test" }, rule: { per: "token", ...(reserve === undefined ? {} : { reserve }) } },
    }, {});
    const target = () => ({ libraryRoot: root, channel: CHANNEL, series: SERIES, episode: EPISODE });
    const perform = vi.fn(async () => ({ value: "made" }));
    beforeEach(() => perform.mockClear());

    it("is refused under a budget as a model with no price is, and the refusal says why", async () => {
      budget(1_000_000);
      await expect(paidCall(target(), { ...byTokens(), purpose: "image s1" }, perform)).rejects.toMatchObject({
        code: "BUDGET_UNPRICED", message: expect.stringMatching(/No price is known for someone\/by-tokens@v1 \(.*paid by the token.*\), so it cannot be checked/),
      });
      await expect(tool.execute("call", { channel: CHANNEL, series: SERIES, episode: EPISODE, sceneId: "s1", prompt: "p", model: "someone/elses-model" }, undefined, undefined, {}))
        .rejects.toThrow(/No price is known for someone\/elses-model \(the studio has no profile of this model/);
      expect(perform).not.toHaveBeenCalled();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(journal()).toEqual([]);
      expect(costOf([byTokens()])).toMatchObject({ answer: "not-known", reason: expect.stringMatching(/paid by the token/), calls: [{ amount: null }] });
    });

    it("is recorded as unpriced without one", async () => {
      await paidCall(target(), { ...byTokens(), purpose: "image s1" }, perform);
      expect(journal()[0]!.data).toMatchObject({ priced: false, estimate: { micros: 0 } });
    });

    it("is held at the amount its profile declares, when it declares one", async () => {
      budget(1_000_000);
      await paidCall(target(), { ...byTokens(0.2), purpose: "image s1" }, perform);
      expect(journal()[0]!.data).toMatchObject({ estimate: { micros: 200_000 } });
      expect(costOf([byTokens(0.2)])).toMatchObject({ answer: "priced", amount: { micros: 200_000 }, calls: [{ note: expect.stringMatching(/paid by the token/) }] });
    });
  });

  it("never calls fal when the budget cannot cover the image", async () => {
    budget(4_000);
    // Thrown, as a Pi tool failure must be (docs/contributing.md).
    await expect(generate()).rejects.toThrow(/past its \$0\.004 budget/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(journal()).toEqual([]);
  });

  describe("a budget that cannot be told", () => {
    const at = `${CHANNEL}/series/${SERIES}/episodes/${EPISODE}`;
    /** The tool as each host runs it: a run of its own, a failure folded into its answer. */
    const asked = async (name = "pva_generate_image", more: Record<string, unknown> = { sceneId: "s1", prompt: "a wolf" }) => {
      const tools = new Map<string, unknown>();
      registerCapabilityTools(stepPerCall({ registerTool: (t: Tool) => void tools.set(t.name, t) }, () => root) as never);
      return runHostedTool({ tools, ctx: {} } as never, name, { channel: CHANNEL, series: SERIES, episode: EPISODE, ...more });
    };

    it.each([["episode", `${at}/settings.yaml`], ["series", `${CHANNEL}/series/${SERIES}/settings.yaml`], ["channel", `${CHANNEL}/settings.yaml`]])(
      "for the %s's settings, is one code with the file, in the words and beside them, and nothing is asked of a provider", async (level, file) => {
        writeFileSync(join(root, file), "budget:\n  limitMicros: lots\n");
        for (const answer of [await asked(), await asked("pva_generate_images", { images: [{ sceneId: "s1", prompt: "a wolf" }, { sceneId: "s2", prompt: "a door" }] })]) {
          expect(answer).toMatchObject({ isError: true, details: { code: "BUDGET_UNREADABLE", level, file } });
          const text = String(answer.content?.[0]?.text);
          expect([text.startsWith("BUDGET_UNREADABLE: "), text.includes(file), text.includes(root)]).toEqual([true, true, false]);
        }
        expect(fetchMock).not.toHaveBeenCalled();
        expect(journal()).toEqual([]);
      });

    it("for a ledger another writer holds, is the other code", async () => {
      mkdirSync(join(dir, ".locks"));
      writeFileSync(join(dir, ".locks", `${Buffer.from("budget").toString("base64url")}.lock`), JSON.stringify({ token: "another", resource: "budget", expiresAt: new Date(Date.now() + 600_000).toISOString() }));
      // Its wait passes at once: each look at the clock is a second later.
      let now = Date.now();
      const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 1000));
      const answer = await asked().finally(() => clock.mockRestore());
      expect(answer).toMatchObject({ isError: true, details: { code: "BUDGET_UNAVAILABLE" }, content: [{ text: expect.stringMatching(/^BUDGET_UNAVAILABLE: .+ try again in a moment\. Nothing was spent/) }] });
      expect(fetchMock).not.toHaveBeenCalled();
      expect(journal()).toEqual([]);
    });
  });

  it("releases a call fal refused, so a bad request costs nothing", async () => {
    budget(1_000_000);
    fetchMock.mockImplementationOnce(async () => new Response(JSON.stringify({ detail: "bad prompt" }), { status: 422 }));
    await expect(generate()).rejects.toThrow();
    expect(journal().filter((e) => e.type.startsWith("spend-")).map((e) => e.type)).toEqual(["spend-reserved", "spend-released"]);
  });

  it("keeps a call whose result could not be downloaded: fal did the work", async () => {
    budget(1_000_000);
    fetchMock.mockImplementation(async (url: string) => url.startsWith("https://fal.run/")
      ? new Response(JSON.stringify({ images: [{ url: "https://cdn.example/s1.jpg" }] }), { status: 200 })
      : new Response("gone", { status: 404 }));
    await expect(generate()).rejects.toThrow();
    expect(journal().filter((e) => e.type.startsWith("spend-")).map((e) => e.type)).toEqual(["spend-reserved", "spend-settled"]);
  });

  it("refuses before spending when the image's name, or the MiniMax clip's folder, leads out of the episode through a link (#280)", async () => {
    budget(100_000_000);
    const outside = mkdtempSync(join(tmpdir(), "pva-spend-out-"));
    try {
      mkdirSync(join(dir, "assets", "images"), { recursive: true });
      symlinkSync(join(outside, "s1.jpg"), join(dir, "assets", "images", "s1.jpg"));
      await expect(generate()).rejects.toThrow(/outside|link/i);

      writeFileSync(join(dir, "assets", "images", "first.png"), "a keyframe");
      symlinkSync(outside, join(dir, "assets", "video"));
      const tools: Tool[] = [];
      registerCapabilityTools({ registerTool: (t: Tool) => tools.push(t) } as never);
      const clip = await tools.find((t) => t.name === "pva_generate_minimax_h3_video")!.execute("call-2", {
        channel: CHANNEL, series: SERIES, episode: EPISODE, shotId: "shot-1", prompt: "a wolf turns", firstFramePath: "assets/images/first.png", durationSeconds: 5,
      }, undefined, undefined, {});
      expect(clip.isError).toBe(true);
      expect(JSON.stringify(clip.content)).toMatch(/outside|link/i);
      expect(fetchMock).not.toHaveBeenCalled();
      expect(journal()).toEqual([]);
      expect(readdirSync(outside)).toEqual([]);
    } finally { rmSync(outside, { recursive: true, force: true }); }
  });

  it("records every call, uncapped, on an episode with no budget", async () => {
    const result = await generate();
    expect(result.isError).toBeFalsy();
    expect(journal().filter((e) => e.type.startsWith("spend-")).map((e) => e.type)).toEqual(["spend-reserved", "spend-settled"]);
  });
});
