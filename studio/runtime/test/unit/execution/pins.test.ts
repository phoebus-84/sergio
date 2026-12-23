// ---------------------------------------------------------------------------
// Source pins: a changed source makes the stages that read it stale
// (avg-7zp.5, ADR-0035)
// ---------------------------------------------------------------------------
// The episode pins a channel source, library/<channel>/sources/<name>, used by
// `upstream`. Editing the source makes `upstream` and everything downstream of
// it stale, with a reason naming the files; status writes nothing. Renewing
// the pin journals a `staleness-marked` that keeps them stale until they run
// again.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { chmod, mkdtemp, mkdir, readFile, rm, truncate, writeFile } from "node:fs/promises";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { inventory, sourceState } from "@studio/contracts/src/source-pins.mjs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ExecutionService } from "../../../src/execution/service.js";
import type { ReviewGate, StageDispatcher } from "../../../src/execution/types.js";
import { parseJournal, JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { ok } from "../../../src/result.js";
import { reviewChainPipeline } from "./helpers/review-chain.js";

const REF = { channel: "dentro-i-versi", series: "long", episode: "il-lampo" };

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

const budget = { maySpend: async () => ok({ reserveId: "r", estimatedCost: 0 }) };
const permissive: ReviewGate = { isOutstanding: async () => ({ state: "approved" as const }) };

async function setup() {
  const root = await mkdtemp(join(tmpdir(), "exec-pins-"));
  roots.push(root);
  const dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
  await mkdir(join(dir, "artifacts"), { recursive: true });
  const source = join(root, REF.channel, "sources", "il-lampo");
  await mkdir(join(source, "timing"), { recursive: true });
  await writeFile(join(source, "takes.json"), "{}");
  await writeFile(join(source, "timing", "recitazione.json"), '{"words":[]}');
  const dispatcher: StageDispatcher = {
    dispatch: async (stage) => {
      const file = join(dir, "artifacts", `${stage.definition.id}.md`);
      await writeFile(file, "output");
      return [file];
    },
  };
  const svc = new ExecutionService({
    libraryRoot: root, builtinPipelines: await reviewChainPipeline(roots),
    dispatcher, budget, review: permissive, operatorKey: null,
  });
  return { root, dir, source, svc };
}

async function runChain(svc: ExecutionService) {
  // Run again on a chain that ran: a rerun, asked for (#235).
  for (const stage of ["upstream", "gated", "downstream"]) await svc.run(REF, "review-chain", { stage, rerun: true });
}

async function states(svc: ExecutionService) {
  const st = await svc.status(REF, "review-chain");
  if (!st.ok) throw new Error(st.error.message);
  return Object.fromEntries(st.value.stages.map((s) => [s.stageId, { state: s.state, reason: s.stateReason }]));
}

const channelSource = { kind: "channel-source" as const, name: "il-lampo" };

describe("pinning a source", () => {
  it("writes an inventory and leaves the stages as they were", async () => {
    const { dir, svc } = await setup();
    const added = await svc.addPin(REF, "review-chain", { id: "poesia", source: channelSource, usedBy: ["upstream"] });
    expect(added.ok && added.value.ok).toBe(true);
    const pin = JSON.parse(await readFile(join(dir, "source", "pins", "poesia.json"), "utf-8"));
    expect(Object.keys(pin.files)).toEqual(["takes.json", "timing/recitazione.json"]);

    await runChain(svc);
    const s = await states(svc);
    expect(s.upstream!.state).toBe("completed");
    expect(s.downstream!.state).toBe("completed");
  });

  it("refuses a missing source, an unknown stage, itself, and a pin that exists", async () => {
    const { svc } = await setup();
    const refusal = async (input: Parameters<ExecutionService["addPin"]>[2]) => {
      const out = await svc.addPin(REF, "review-chain", input);
      return out.ok && !out.value.ok ? out.value.refusal.code : "accepted";
    };
    expect(await refusal({ id: "a", source: { kind: "channel-source", name: "nope" }, usedBy: ["upstream"] })).toBe("unknown-source");
    expect(await refusal({ id: "a", source: channelSource, usedBy: ["compile"] })).toBe("unknown-stage");
    expect(await refusal({ id: "a", source: { kind: "episode", series: "long", episode: "il-lampo" }, usedBy: ["upstream"] })).toBe("self-pin");
    expect(await refusal({ id: "poesia", source: channelSource, usedBy: ["upstream"] })).toBe("accepted");
    expect(await refusal({ id: "poesia", source: channelSource, usedBy: ["upstream"] })).toBe("pin-exists");
  });
});

describe("a changed source", () => {
  it("makes its readers and their downstream stale, naming the files", async () => {
    const { source, svc } = await setup();
    await svc.addPin(REF, "review-chain", { id: "poesia", source: channelSource, usedBy: ["upstream"] });
    await runChain(svc);

    await writeFile(join(source, "timing", "recitazione.json"), '{"words":[1]}');
    const s = await states(svc);
    expect(s.upstream!.state).toBe("stale");
    expect(s.upstream!.reason).toBe(
      '"upstream" is stale: source "il-lampo" changed since it was pinned: timing/recitazione.json (modified) — renew the pin to accept the new version',
    );
    expect(s.gated!.state).toBe("stale");
    expect(s.downstream!.state).toBe("stale");
  });

  it("stays stale when the stage is re-run without renewing the pin", async () => {
    const { source, svc } = await setup();
    await svc.addPin(REF, "review-chain", { id: "poesia", source: channelSource, usedBy: ["upstream"] });
    await runChain(svc);
    await writeFile(join(source, "takes.json"), '{"takes":[]}');

    await svc.run(REF, "review-chain", { stage: "upstream", rerun: true });
    expect((await states(svc)).upstream!.state).toBe("stale");
  });

  it("holds the dependents of a reader until the pin is renewed and the reader has run again", async () => {
    const { source, svc } = await setup();
    await svc.addPin(REF, "review-chain", { id: "poesia", source: channelSource, usedBy: ["upstream"] });
    await runChain(svc);
    await writeFile(join(source, "takes.json"), '{"takes":[]}');

    const held = await svc.run(REF, "review-chain", { stage: "gated" });
    expect(held.ok && held.value.status).toBe("blocked");
    expect(held.ok && held.value.reason).toMatch(/"gated" cannot run: "upstream" is stale: .*renew the pin to accept the new version; run "upstream" again first/);

    await svc.renewPin(REF, "review-chain", "poesia", "human");
    await svc.run(REF, "review-chain", { stage: "upstream", rerun: true });
    const freed = await svc.run(REF, "review-chain", { stage: "gated", rerun: true });
    expect(freed.ok && freed.value.status).not.toBe("blocked");
  });

  it("writes nothing while reporting it", async () => {
    const { dir, source, svc } = await setup();
    await svc.addPin(REF, "review-chain", { id: "poesia", source: channelSource, usedBy: ["upstream"] });
    await runChain(svc);
    const pinBefore = await readFile(join(dir, "source", "pins", "poesia.json"), "utf-8");
    const journalBefore = await readFile(join(dir, JOURNAL_RELATIVE_PATH), "utf-8");
    await writeFile(join(source, "takes.json"), '{"takes":[]}');

    await states(svc);
    expect(await readFile(join(dir, "source", "pins", "poesia.json"), "utf-8")).toBe(pinBefore);
    expect(await readFile(join(dir, JOURNAL_RELATIVE_PATH), "utf-8")).toBe(journalBefore);
  });

  it("reports a source that disappeared and a pin that is not valid", async () => {
    const { dir, source, svc } = await setup();
    await svc.addPin(REF, "review-chain", { id: "poesia", source: channelSource, usedBy: ["upstream"] });
    await runChain(svc);
    await rm(source, { recursive: true, force: true });
    expect((await states(svc)).upstream!.reason).toBe('"upstream" is stale: source "il-lampo" pinned as "poesia" no longer exists');

    await writeFile(join(dir, "source", "pins", "poesia.json"), '{"usedBy":["gated"]}');
    const s = await states(svc);
    expect(s.upstream!.state).toBe("completed");
    expect(s.gated!.state).toBe("stale");
    expect(s.gated!.reason).toMatch(/^"gated" is stale: pin "poesia.json" is not valid/);
  });
});

describe("pins that cannot be checked", () => {
  it("keeps status working and reports the readers when a source cannot be read", async () => {
    const { source, svc } = await setup();
    await svc.addPin(REF, "review-chain", { id: "poesia", source: channelSource, usedBy: ["upstream"] });
    await runChain(svc);
    await chmod(join(source, "timing"), 0o000);
    try {
      const s = await states(svc);
      expect(s.upstream!.state).toBe("stale");
      expect(s.upstream!.reason).toMatch(/^"upstream" is stale: pin "poesia" cannot be checked: /);
    } finally {
      await chmod(join(source, "timing"), 0o755);
    }
  });

  it("reports every stage when a pin names no stage the pipeline still has", async () => {
    const { dir, source, svc } = await setup();
    await svc.addPin(REF, "review-chain", { id: "poesia", source: channelSource, usedBy: ["upstream"] });
    await runChain(svc);
    const file = join(dir, "source", "pins", "poesia.json");
    const pin = JSON.parse(await readFile(file, "utf-8"));
    await writeFile(file, JSON.stringify({ ...pin, usedBy: ["renamed-stage"] }));
    await writeFile(join(source, "takes.json"), '{"takes":[]}');
    const s = await states(svc);
    expect(s.upstream!.state).toBe("stale");
    expect(s.downstream!.state).toBe("stale");
    expect(s.upstream!.reason).toMatch(/pin "poesia" names no stage of this pipeline \(renamed-stage\)/);
  });

  it("refuses to pin a path that does not exist", async () => {
    const { svc } = await setup();
    const out = await svc.addPin(REF, "review-chain", { id: "poesia", source: channelSource, usedBy: ["upstream"], paths: ["nope"] });
    expect(out.ok && !out.value.ok && out.value.refusal.code).toBe("invalid-pin");
  });

  it("refuses a pin id that is not a plain name, before touching the filesystem", async () => {
    const { svc } = await setup();
    const renew = await svc.renewPin(REF, "review-chain", "../../x", "human");
    expect(renew.ok && !renew.value.ok && renew.value.refusal.code).toBe("invalid-pin");
    const add = await svc.addPin(REF, "review-chain", { id: "../x", source: channelSource, usedBy: ["upstream"] });
    expect(add.ok && !add.value.ok && add.value.refusal.code).toBe("invalid-pin");
  });
});

describe("renewing a pin", () => {
  it("journals what changed and keeps its readers stale until they run again", async () => {
    const { dir, source, svc } = await setup();
    await svc.addPin(REF, "review-chain", { id: "poesia", source: channelSource, usedBy: ["upstream"] });
    await runChain(svc);
    await writeFile(join(source, "takes.json"), '{"takes":[]}');

    const renewed = await svc.renewPin(REF, "review-chain", "poesia", "pi");
    expect(renewed.ok && renewed.value.ok && renewed.value.changed).toEqual([{ path: "takes.json", change: "modified" }]);
    // upstream and everything downstream of it, in pipeline order (skilled and attended also depend on upstream)
    expect(renewed.ok && renewed.value.ok && renewed.value.affected).toEqual(["upstream", "gated", "skilled", "attended", "downstream"]);

    const events = parseJournal(await readFile(join(dir, JOURNAL_RELATIVE_PATH), "utf-8"), { strict: true });
    const marked = events.filter((e) => e.type === "staleness-marked").at(-1)!;
    expect(marked.actor).toBe("pi");
    const data = marked.data as { trigger?: string; changed?: unknown };
    expect(data.trigger).toBe("pin:poesia");
    expect(data.changed).toEqual([{ path: "takes.json", change: "modified" }]);

    const s = await states(svc);
    expect(s.upstream!.state).toBe("stale");
    expect(s.upstream!.reason).toBe('"upstream" is stale: source pin "poesia" was renewed after it ran');

    await runChain(svc);
    const after = await states(svc);
    expect([after.upstream!.state, after.gated!.state, after.downstream!.state]).toEqual(["completed", "completed", "completed"]);
  });

  it("journals and writes nothing when the source did not change (avg-d5h)", async () => {
    const { dir, svc } = await setup();
    await svc.addPin(REF, "review-chain", { id: "poesia", source: channelSource, usedBy: ["upstream"] });
    await runChain(svc);
    const file = join(dir, "source", "pins", "poesia.json");
    const before = await readFile(file, "utf-8");
    await new Promise((resolve) => setTimeout(resolve, 5)); // a rewrite would carry a later pinnedAt
    const renewed = await svc.renewPin(REF, "review-chain", "poesia", "human");
    expect(await readFile(file, "utf-8")).toBe(before);
    expect(renewed.ok && renewed.value.ok && renewed.value.affected).toEqual([]);
    const events = parseJournal(await readFile(join(dir, JOURNAL_RELATIVE_PATH), "utf-8"), { strict: true });
    expect(events.some((e) => e.type === "staleness-marked")).toBe(false);
  });

  it("leaves the pin as it was when the journal cannot be written", async () => {
    const { dir, source, svc } = await setup();
    await svc.addPin(REF, "review-chain", { id: "poesia", source: channelSource, usedBy: ["upstream"] });
    await runChain(svc);
    await writeFile(join(source, "takes.json"), '{"takes":[]}');
    const file = join(dir, "source", "pins", "poesia.json");
    const before = await readFile(file, "utf-8");
    await rm(join(dir, "journal"), { recursive: true, force: true });
    await writeFile(join(dir, "journal"), "not a directory"); // appending to journal/events.jsonl now fails

    const out = await svc.renewPin(REF, "review-chain", "poesia", "human");
    expect(out.ok && !out.value.ok && out.value.refusal.code).toBe("journal-unwritable");
    expect(await readFile(file, "utf-8")).toBe(before);
  });

  it("refuses a pin that does not exist", async () => {
    const { dir, svc } = await setup();
    const out = await svc.renewPin(REF, "review-chain", "nope", "human");
    expect(out.ok && !out.value.ok && out.value.refusal.code).toBe("unknown-pin");
    expect(existsSync(join(dir, "source", "pins"))).toBe(false);
  });
});

describe("the style a unit reads (ADR-0054)", () => {
  it("is pinned like a source: a changed palette makes its readers and their downstream stale until renewed", async () => {
    const { root, svc } = await setup();
    const style = join(root, REF.channel, "series", REF.series, "style");
    await mkdir(join(style, "params"), { recursive: true });
    await writeFile(join(style, "STYLE.md"), "Print in {{palette}}.\n");
    await writeFile(join(style, "params", "palette.json"), '{"kind":"palette","title":"P","colors":[{"id":"ink","name":"Ink","value":"#000000"}]}');
    const added = await svc.addPin(REF, "review-chain", { id: "style", source: { kind: "style", series: REF.series }, usedBy: ["upstream"] });
    expect(added.ok && added.value.ok).toBe(true);
    await runChain(svc);
    expect((await states(svc)).downstream!.state).toBe("completed");

    await writeFile(join(style, "params", "palette.json"), '{"kind":"palette","title":"P","colors":[{"id":"ink","name":"Ink","value":"#112233"}]}');
    const s = await states(svc);
    expect(s.upstream!.reason).toBe(
      `"upstream" is stale: the style of "${REF.series}" changed since it was pinned: params/palette.json (modified) — renew the pin to accept the new version`,
    );
    expect(s.downstream!.state).toBe("stale");

    const renewed = await svc.renewPin(REF, "review-chain", "style", "human");
    const affected = renewed.ok && renewed.value.ok ? renewed.value.affected : [];
    expect(affected).toEqual(expect.arrayContaining(["upstream", "gated", "downstream"]));
    await runChain(svc);
    expect((await states(svc)).downstream!.state).toBe("completed");
  });
});

describe("removing a pin (ADR-0099)", () => {
  it("leaves the stages that read it stale until they run again, and says it was removed", async () => {
    const { svc, source } = await setup();
    await svc.addPin(REF, "review-chain", { id: "poesia", source: channelSource, usedBy: ["upstream"] });
    await runChain(svc);
    await writeFile(join(source, "takes.json"), '{"moved":true}');
    const removed = await svc.removePin(REF, "review-chain", "poesia", "human", { by: { origin: "human" } });
    expect(removed.ok && removed.value).toEqual({ ok: true, affected: ["upstream", "gated", "skilled", "attended", "downstream"] });
    expect((await states(svc)).upstream).toEqual({ state: "stale", reason: '"upstream" is stale: source pin "poesia" was removed after it ran' });
    await runChain(svc);
    expect((await states(svc)).upstream!.state).toBe("completed");
  });
});

describe("a source that changes while it is pinned (ADR-0099)", () => {
  it("is not pinned: what was shown is asked again once its files are hashed", async () => {
    const { svc, dir, source } = await setup();
    const file = join(source, "original.mov");
    await writeFile(file, "");
    await truncate(file, 2 ** 29);
    const expectedSource = (await sourceState(source)).hash;
    // The first question is answered of the source as it was; the new file arrives while the large one is hashed.
    const asked = svc.addPin(REF, "review-chain", { id: "poesia", source: channelSource, usedBy: ["upstream"], expectedSource, by: { origin: "human" } });
    await new Promise((resolve) => setTimeout(resolve, 60));
    await writeFile(join(source, "arrived.txt"), "new");
    const out = await asked;
    expect(out.ok && !out.value.ok && out.value.refusal.code).toBe("source-changed");
    expect(existsSync(join(dir, "source", "pins"))).toBe(false);
  });
});

describe("a source of many files (ADR-0099)", () => {
  it("is told and checked without holding the process much longer than parsing its pin takes", { timeout: 120_000 }, async () => {
    const { svc, dir, source } = await setup();
    for (let d = 0; d < 50; d++) {
      mkdirSync(join(source, `d${d}`));
      for (let i = 0; i < 1000; i++) writeFileSync(join(source, `d${d}`, `${i}.txt`), "x");
    }
    // Its hashes are not looked at, as nothing moves: made up, not to read fifty thousand files.
    const pin = {
      apiVersion: "studio.video/v1alpha1", kind: "SourcePin", id: "poesia", source: channelSource, usedBy: ["upstream"], pinnedAt: "2026-12-10T10:00:00.000Z",
      files: await inventory(source, undefined, { hash: async () => `sha256:${"a".repeat(64)}` }),
    };
    const text = `${JSON.stringify(pin, null, 2)}\n`;
    mkdirSync(join(dir, "source", "pins"), { recursive: true });
    writeFileSync(join(dir, "source", "pins", "poesia.json"), text);
    /**
     * What this process has worked, in milliseconds. Not the clock: on a machine busy with something else a hold
     * lasts for as long as the system leaves the process waiting, which is none of its doing.
     */
    const worked = () => { const { user, system } = process.cpuUsage(); return (user + system) / 1000; };
    const BOUND = 2.5;
    // The quiet measure, of this run: the pin parsed, which is one step whatever is done around it.
    const quiet = Math.min(...[1, 2, 3, 4, 5].map(() => {
      const from = worked();
      JSON.parse(text);
      return worked() - from;
    }));
    /** The most worked between two turns of the loop, the least of three runs. */
    const held = async (work: () => Promise<unknown>) => {
      const runs = [];
      for (let n = 0; n < 3; n++) {
        let last = worked();
        let longest = 0;
        const beat = setInterval(() => { const now = worked(); longest = Math.max(longest, now - last); last = now; }, 1);
        await work();
        longest = Math.max(longest, worked() - last);
        clearInterval(beat);
        runs.push(longest);
      }
      return Math.min(...runs);
    };
    const [report] = await svc.describePins(REF);
    expect(report).toMatchObject({ id: "poesia", changed: [] });
    const ratios = {
      state: await held(() => sourceState(source)) / quiet,
      describe: await held(() => svc.describePins(REF)) / quiet,
      status: await held(() => svc.status(REF, "review-chain")) / quiet,
    };
    for (const [what, ratio] of Object.entries(ratios)) expect(ratio, what).toBeLessThan(BOUND);
  });
});
