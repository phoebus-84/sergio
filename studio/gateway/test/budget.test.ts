import { describe, it, expect, beforeEach, afterAll, vi } from "vitest";
import * as fs from "node:fs/promises";
import { resolve, join } from "node:path";
import Fastify from "fastify";
import { buildBudgetReport, registerBudgetRoutes } from "../src/routes/budget.js";
import { reserveSpend, settleSpend } from "@studio/contracts/src/budget.mjs";
import { validateGatewayError } from "@studio/contracts/src/gateway-error.mjs";

const TMP = resolve(".test-tmp/budget");
const REF = { channel: "acme", series: "s1", episode: "ep-01" };

const episodeDir = join(TMP, "acme", "series", "s1", "episodes", "ep-01");
const seriesDir = join(TMP, "acme", "series", "s1");
const channelDir = join(TMP, "acme");

/**
 * This endpoint used to answer with a fixed $5 limit and zero spend for every
 * episode, whatever had been generated. In a system whose premise is that
 * nothing is fabricated, an invented spend figure is the worst thing to make
 * up: it is the number someone would trust to decide whether to keep going.
 */
describe("budget", () => {
  const writeManifest = (attempts: Array<Record<string, unknown>>) =>
    fs.writeFile(
      join(episodeDir, "assets", "manifest.json"),
      JSON.stringify({ assets: [{ sceneId: "s1", sceneTitle: "One", attempts }] }),
    );

  const writeSettings = (dir: string, budget: unknown) =>
    fs.writeFile(join(dir, "settings.yaml"), `budget:\n${
      Object.entries(budget as Record<string, unknown>)
        .map(([k, v]) => `  ${k}: ${typeof v === "string" ? `"${v}"` : v}`)
        .join("\n")
    }\n`);

  beforeEach(async () => {
    await fs.rm(TMP, { recursive: true, force: true });
    await fs.mkdir(join(episodeDir, "assets"), { recursive: true });
  });

  afterAll(async () => {
    await fs.rm(TMP, { recursive: true, force: true });
  });

  it("reports no budget rather than inventing one", async () => {
    const report = await buildBudgetReport(TMP, REF);
    expect(report.limitMicros).toBeNull();
    expect(report.remainingMicros).toBeNull();
    expect(report.sources.limitFrom).toBeNull();
    expect(report.exhausted).toBe(false);
  });

  it("sums recorded spend from the asset manifest", async () => {
    await writeManifest([
      { id: "a", cost: { currency: "USD", micros: 4000 } },
      { id: "b", cost: { currency: "USD", micros: 3500 } },
    ]);

    const report = await buildBudgetReport(TMP, REF);
    expect(report.consumedMicros).toBe(7500);
    expect(report.sources.costedAttempts).toBe(2);
    expect(report.currency).toBe("USD");
  });

  it("counts attempts with no recorded cost separately, because unknown is not zero", async () => {
    await writeManifest([
      { id: "a", cost: { currency: "USD", micros: 4000 } },
      { id: "b" },
      { id: "c" },
    ]);

    const report = await buildBudgetReport(TMP, REF);
    expect(report.consumedMicros).toBe(4000);
    expect(report.sources.costedAttempts).toBe(1);
    expect(report.sources.uncostedAttempts).toBe(2);
  });

  it("takes the limit from the episode when it sets one", async () => {
    await writeSettings(episodeDir, { currency: "USD", limitMicros: 2_000_000 });
    await writeManifest([{ id: "a", cost: { currency: "USD", micros: 500_000 } }]);

    const report = await buildBudgetReport(TMP, REF);
    expect(report.limitMicros).toBe(2_000_000);
    expect(report.remainingMicros).toBe(1_500_000);
    expect(report.sources.limitFrom).toBe("episode");
  });

  it("inherits the limit from the series, then the channel", async () => {
    await fs.mkdir(seriesDir, { recursive: true });
    await writeSettings(seriesDir, { currency: "USD", limitMicros: 9_000_000 });

    let report = await buildBudgetReport(TMP, REF);
    expect(report.limitMicros).toBe(9_000_000);
    expect(report.sources.limitFrom).toBe("series");

    await fs.rm(join(seriesDir, "settings.yaml"));
    await fs.mkdir(channelDir, { recursive: true });
    await writeSettings(channelDir, { currency: "USD", limitMicros: 1_000_000 });

    report = await buildBudgetReport(TMP, REF);
    expect(report.limitMicros).toBe(1_000_000);
    expect(report.sources.limitFrom).toBe("channel");
  });

  it("the nearest declaration wins", async () => {
    await fs.mkdir(channelDir, { recursive: true });
    await writeSettings(channelDir, { currency: "USD", limitMicros: 9_000_000 });
    await writeSettings(episodeDir, { currency: "USD", limitMicros: 100_000 });

    const report = await buildBudgetReport(TMP, REF);
    expect(report.limitMicros).toBe(100_000);
    expect(report.sources.limitFrom).toBe("episode");
  });

  it("flags a warning threshold and exhaustion", async () => {
    await writeSettings(episodeDir, {
      currency: "USD",
      limitMicros: 1_000_000,
      warnAtMicros: 500_000,
    });
    await writeManifest([{ id: "a", cost: { currency: "USD", micros: 600_000 } }]);

    let report = await buildBudgetReport(TMP, REF);
    expect(report.warn).toBe(true);
    expect(report.exhausted).toBe(false);

    // What was spent before the ledger is the journal's from the first look (ADR-0115): another unit.
    await fs.rm(join(episodeDir, "journal"), { recursive: true });
    await writeManifest([{ id: "a", cost: { currency: "USD", micros: 1_200_000 } }]);
    report = await buildBudgetReport(TMP, REF);
    expect(report.exhausted).toBe(true);
    // Overspend is reported as negative, not clamped: hiding it would be the
    // same class of lie as inventing the figure.
    expect(report.remainingMicros).toBe(-200_000);
  });

  it("reports mixed currencies instead of summing meaningless totals", async () => {
    await writeManifest([
      { id: "a", cost: { currency: "USD", micros: 4000 } },
      { id: "b", cost: { currency: "EUR", micros: 4000 } },
    ]);

    const report = await buildBudgetReport(TMP, REF);
    expect(report.sources.mixedCurrencies).toEqual(expect.arrayContaining(["USD", "EUR"]));
  });

  it("reports zero spend for an episode that has generated nothing", async () => {
    const report = await buildBudgetReport(TMP, REF);
    expect(report.consumedMicros).toBe(0);
    expect(report.sources.costedAttempts).toBe(0);
  });

  // ── The ledger (avg-91o) ──────────────────────────────────────────────────

  const USD = (micros: number) => ({ currency: "USD", micros });
  const reserve = async (micros: number) => {
    const r = await reserveSpend(episodeDir, {
      episode: REF, capability: "image.generate", provider: "fal", estimate: USD(micros),
    });
    if (!r.ok) throw new Error(r.reason);
    return r.reserveId;
  };

  it("counts what Pi's paid tools reserved and settled in the journal", async () => {
    await writeSettings(seriesDir, { currency: "USD", limitMicros: 1_000_000 });
    const settled = await reserve(300_000);
    await settleSpend(episodeDir, { episode: REF, reserveId: settled, cost: USD(280_000), basis: "provider" });
    await reserve(100_000);

    const report = await buildBudgetReport(TMP, REF);
    expect(report).toMatchObject({
      limitMicros: 1_000_000, consumedMicros: 280_000, reservedMicros: 100_000,
      committedMicros: 380_000, remainingMicros: 620_000,
    });
    expect(report.sources).toMatchObject({ settledCalls: 1, estimatedCalls: 0, openCalls: 1 });
    expect(report.open).toHaveLength(1);
  });

  describe("releasing a reservation", () => {
    async function app(principal: "operator" | "agent") {
      const instance = Fastify();
      instance.addHook("preHandler", async (req) => {
        (req as { principal?: string }).principal = principal;
      });
      registerBudgetRoutes(instance, TMP);
      await instance.ready();
      return instance;
    }
    const url = (id: string) =>
      `/api/channels/${REF.channel}/series/${REF.series}/episodes/${REF.episode}/budget/reservations/${id}/release`;

    it("is the operator's, and frees the estimate", async () => {
      const id = await reserve(250_000);
      const server = await app("operator");
      const res = await server.inject({ method: "POST", url: url(id), payload: { note: "no charge on fal" } });
      await server.close();
      expect(res.statusCode).toBe(200);
      expect(res.json().budget.reservedMicros).toBe(0);
    });

    it("is refused to an agent, which would otherwise have no cap", async () => {
      const id = await reserve(250_000);
      const server = await app("agent");
      const res = await server.inject({ method: "POST", url: url(id), payload: {} });
      await server.close();
      expect(res.statusCode).toBe(403);
      expect((await buildBudgetReport(TMP, REF)).reservedMicros).toBe(250_000);
    });

    const LEVELS = [["episode", "acme/series/s1/episodes/ep-01/settings.yaml"], ["series", "acme/series/s1/settings.yaml"], ["channel", "acme/settings.yaml"]] as const;
    it.each(LEVELS)("the %s's settings that cannot be read are one code, with the file, from the budget and from a release", async (level, file) => {
      const id = await reserve(250_000);
      await fs.writeFile(join(TMP, file), "budget: 5\n");
      const before = await fs.readFile(join(episodeDir, "journal/events.jsonl"), "utf-8");
      const server = await app("operator");
      const asked = await server.inject({ method: "GET", url: url(id).replace(/\/reservations.*/, "") });
      const release = await server.inject({ method: "POST", url: url(id), payload: {} });
      await server.close();
      for (const res of [asked, release]) {
        expect([res.statusCode, validateGatewayError(res.json())]).toEqual([500, []]);
        expect(res.json()).toMatchObject({ error: "BUDGET_UNREADABLE", details: { level, file }, message: expect.stringContaining(file) });
        expect(res.json().retryable).toBeUndefined();
        expect(res.body).not.toContain(TMP);
      }
      expect(await fs.readFile(join(episodeDir, "journal/events.jsonl"), "utf-8")).toBe(before);
    });

    it("a ledger that cannot be read is the same code, and one that is busy another, which may be asked again", async () => {
      const id = await reserve(250_000);
      const journal = join(episodeDir, "journal/events.jsonl");
      const held = await fs.readFile(journal, "utf-8");
      const server = await app("operator");
      const release = async () => (await server.inject({ method: "POST", url: url(id), payload: {} }));
      await fs.appendFile(journal, "{\n");
      const broken = await release();
      expect([broken.statusCode, broken.json().error, broken.json().details, broken.json().retryable]).toEqual([500, "BUDGET_UNREADABLE", { level: "episode", file: "acme/series/s1/episodes/ep-01/journal/events.jsonl" }, undefined]);
      await fs.writeFile(journal, held);
      const lock = join(episodeDir, ".locks", `${Buffer.from("budget").toString("base64url")}.lock`);
      await fs.mkdir(join(episodeDir, ".locks"), { recursive: true });
      await fs.writeFile(lock, JSON.stringify({ token: "another", resource: "budget", expiresAt: new Date(Date.now() + 600_000).toISOString() }));
      // Its wait passes at once: each look at the clock is a second later.
      let now = Date.now();
      const clock = vi.spyOn(Date, "now").mockImplementation(() => (now += 1000));
      const busy = await release().finally(() => clock.mockRestore());
      await server.close();
      expect([busy.statusCode, busy.json().error, busy.json().retryable, busy.json().details]).toEqual([503, "BUDGET_UNAVAILABLE", true, undefined]);
      expect(await fs.readFile(journal, "utf-8")).toBe(held);
    });

    it("refuses a reservation that is already closed", async () => {
      const id = await reserve(250_000);
      await settleSpend(episodeDir, { episode: REF, reserveId: id, cost: USD(250_000), basis: "estimate" });
      const server = await app("operator");
      const res = await server.inject({ method: "POST", url: url(id), payload: {} });
      await server.close();
      expect(res.statusCode).toBe(409);
    });
  });
});
