// What a person's approval proves (ADR-0102): every link of the evidence read
// from the production's own records, or no pairing and the reason. No provider
// is asked: the spends and the records are written as the tools write them.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readBudget, reserveSpend, settleSpend } from "@studio/contracts/src/budget.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal, type JournalEventType } from "@studio/contracts/src/journal.mjs";
import type { ModelBinding } from "@studio/contracts/src/model-choice.mjs";
import { readLibraryPairings, standingOf } from "@studio/contracts/src/model-pairings.mjs";
import { validateModelProfile } from "@studio/contracts/src/model-profile.mjs";
import { ExecutionService } from "../../../src/execution/service.js";
import { JournalReviewGate } from "../../../src/execution/journal-review-gate.js";
import { askingStages } from "../../../src/pipeline/models.js";
import { createDefaultLoader } from "../../../src/pipeline/fs-loader.js";
import { resolvePipeline } from "../../../src/pipeline/resolver.js";
import { planHashOf } from "@studio/contracts/src/receipt.mjs";
import { ok } from "../../../src/result.js";

/** What of the disk or the journal is to fail, by the test that says so. */
const failing = vi.hoisted(() => ({ append: 0, keep: "" }));
vi.mock("@studio/contracts/src/journal.mjs", async (original) => {
  const actual = await original<typeof import("@studio/contracts/src/journal.mjs")>();
  return { ...actual, appendJournalEvent: async (dir: string, input: Parameters<typeof actual.appendJournalEvent>[1]) => (input.type === "pairing-made" && failing.append-- > 0 ? null : actual.appendJournalEvent(dir, input)) };
});
vi.mock("@studio/contracts/src/model-pairings.mjs", async (original) => {
  const actual = await original<typeof import("@studio/contracts/src/model-pairings.mjs")>();
  return { ...actual, keepPairing: (root: string, pairing: Parameters<typeof actual.keepPairing>[1]) => {
    if (pairing.model === failing.keep) throw Object.assign(new Error("no space left on device"), { code: "ENOSPC" });
    return actual.keepPairing(root, pairing);
  } };
});
afterEach(() => { failing.append = 0; failing.keep = ""; });

const REF = { channel: "secret-channel", series: "secret-series", episode: "secret-episode" };
const KEY = "operator-key-for-tests";
const FAL: ModelBinding = { role: "still-from-prompt", rule: "default", provider: "fal", model: "fal:owner/pictures@v1", revision: "v1", declared: true, where: ["cloud"] };
const OWN: ModelBinding = { role: "still-from-prompt", rule: "call", from: "workflow", provider: "comfyui", model: "comfyui:z-image-turbo", revision: "c".repeat(64), declared: true, where: ["own-server"] };

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });
const temp = async (name: string) => { const root = await mkdtemp(join(tmpdir(), name)); roots.push(root); return root; };

const stage = (id: string, review: string, asks = "") => [`    - id: ${id}`, `      name: ${id}`, "      type: editorial", ...(asks ? [`      asks: [${asks}]`] : []),
  "      outputs:", "        - { contract: pictures/, version: 1.0.0 }", `      gates: { autopilot: true, review: ${review}, retry_on_failure: 2 }`, "      depends_on: []"];

async function pipelines(): Promise<string> {
  const dir = await temp("pairings-pipelines-");
  const write = (id: string, lines: string[]) => writeFile(join(dir, `${id}.yaml`), ["pipeline:", `  id: ${id}`, '  version: "1.0.0"', ...lines, ""].join("\n"));
  await write("base", ["  stages:", ...stage("pictures", "human", "still-from-prompt"), ...stage("silent", "human")]);
  await write("heir", ["  extends: { pipeline: base, version: 1.0.0 }", "  stages:", ...stage("extra", "none")]);
  await write("changed", ["  extends: { pipeline: base, version: 1.0.0 }", "  stages:", ...stage("pictures", "skill", "still-from-prompt")]);
  await write("my--pipe", ["  stages:", ...["still_frames", "Pictures", "scene.1", "a stage in words", "my--stage"].flatMap((id) => stage(id, "human", "still-from-prompt"))]);
  return dir;
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
type Picture = { name: string; binding?: ModelBinding; record?: Record<string, unknown>; reserveId?: string; bare?: true };

/** An episode whose stage has delivered these pictures, each with the record its tool leaves. */
async function delivered(pictures: (Picture | ((dir: string) => Promise<Picture>))[], { pipeline = "base", at = "pictures" } = {}) {
  const root = await temp("pairings-library-");
  const dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
  await mkdir(join(dir, "assets", "images"), { recursive: true });
  const made: string[] = [];
  for (const one of pictures) {
    const picture = typeof one === "function" ? await one(dir) : one;
    const file = `assets/images/${picture.name}.png`;
    await writeFile(join(dir, file), picture.name);
    made.push(join(dir, file));
    if (picture.bare) continue;
    const { binding, reserveId } = picture;
    await writeFile(join(dir, `assets/images/${picture.name}.provenance.json`), JSON.stringify({
      ...(binding ? { binding } : {}), ...(reserveId ? { reserveId } : {}), providerRequestId: "req-1", prompt: "secret-prompt",
      references: [{ path: "secret/path.png", sha256: "d".repeat(64) }], output: { path: file, sha256: sha256(picture.name) }, completedAt: "2026-12-20T10:00:00.000Z", ...picture.record,
    }));
  }
  const builtin = await pipelines();
  const service = new ExecutionService({
    libraryRoot: root, builtinPipelines: builtin, operatorKey: KEY, review: new JournalReviewGate(KEY),
    budget: { maySpend: async () => ok({ reserveId: "r", estimatedCost: 0 }) }, dispatcher: { dispatch: async () => made },
  });
  const ran = await service.run(REF, pipeline, { stage: at });
  expect(ran.ok && ran.value.status, JSON.stringify(ran)).toBe("awaiting_review");
  const decide = async (decision: "approved" | "rejected", principal: "operator" | "agent" = "operator") => {
    const out = await service.review(REF, pipeline, at, { decision, principal, ...(decision === "rejected" ? { note: "no" } : {}) });
    if (!out.ok) throw new Error(out.error.message);
    return out.value;
  };
  const lines = async (type: JournalEventType) => parseJournal(await readFile(join(dir, JOURNAL_RELATIVE_PATH), "utf-8"), { type });
  return { root, dir, builtin, service, decide, lines, pairings: () => readLibraryPairings(root).pairings };
}

/** A picture paid for on the unit's ledger, as paidCall does. */
const paid = (name: string, { binding = FAL, settled = binding, priced = true, settle = true }: { binding?: ModelBinding; settled?: ModelBinding; priced?: boolean; settle?: boolean } = {}) => async (dir: string): Promise<Picture> => {
  const reserved = await reserveSpend(dir, { episode: REF, capability: "image.generate", provider: "fal", estimate: { currency: "USD", micros: 30_000 }, priced });
  if (!reserved.ok) throw new Error(reserved.reason);
  if (settle) await settleSpend(dir, { episode: REF, reserveId: reserved.reserveId, cost: { currency: "USD", micros: 25_000 }, basis: priced ? "provider" : "estimate", binding: settled });
  return { name, binding, reserveId: reserved.reserveId };
};

describe("a person's approval of what a model made", () => {
  it("proves the model in the stage, with the whole evidence and no name", async () => {
    const { decide, pairings, lines, dir, root } = await delivered([paid("one"), paid("two")]);
    const outcome = await decide("approved");
    expect(outcome).toMatchObject({ status: "approved", pairings: { made: ["fal:owner/pictures@v1 is now proven for still-from-prompt in base's pictures"], missing: [] } });
    const [granted] = await lines("approval-granted");
    expect(pairings()).toEqual([{
      apiVersion: "studio.video/v1alpha1", kind: "ModelPairing", pipeline: "base", stage: "pictures", stagePlan: expect.stringMatching(/^[a-f0-9]{64}$/),
      role: "still-from-prompt", model: "fal:owner/pictures@v1", revision: "v1",
      evidence: {
        ranAt: "2026-12-20T10:00:00.000Z", approvedAt: granted!.at, approvedBy: "human", requestId: "req-1",
        spend: { basis: "provider", currency: "USD", micros: 25_000 }, inputs: ["d".repeat(64)], outputs: [sha256("one")],
      },
    }]);
    const [file] = await readdir(join(root, ".pairings"));
    expect(await readFile(join(root, ".pairings", file!), "utf-8")).not.toMatch(/secret/);
    // The person's line, after the approval's, in the unit's journal: which the event stream says as any.
    const all = parseJournal(await readFile(join(dir, JOURNAL_RELATIVE_PATH), "utf-8"));
    const [line] = await lines("pairing-made");
    expect(line).toMatchObject({ actor: "human", data: { origin: "human", stageId: "pictures", pairing: file!.replace(".json", ""), model: "fal:owner/pictures@v1" } });
    expect(all.findIndex((e) => e.id === line!.id)).toBeGreaterThan(all.findIndex((e) => e.id === granted!.id));
  });

  it("proves one on the person's own machine without a spend, with its seconds", async () => {
    const { decide, pairings } = await delivered([{ name: "one", binding: OWN, record: { gpu: { executionSeconds: 12.5 } } }]);
    expect((await decide("approved")).pairings).toMatchObject({ missing: [] });
    expect(pairings()[0]!.evidence.spend).toEqual({ basis: "own-machine", seconds: 12.5 });
  });

  it("makes no second pairing of what is proven, and says it was", async () => {
    const { decide, pairings, lines } = await delivered([paid("one")]);
    await decide("approved");
    const before = pairings();
    expect((await decide("approved")).pairings!.made).toEqual(["fal:owner/pictures@v1 was already proven for still-from-prompt in base's pictures"]);
    expect(pairings()).toEqual(before);
    expect(await lines("pairing-made")).toHaveLength(1);
  });

  it("stays when the person later rejects the result: the run happened, and was approved", async () => {
    const { decide, pairings } = await delivered([paid("one")]);
    await decide("approved");
    const before = pairings();
    expect((await decide("rejected")).pairings).toBeUndefined();
    expect(pairings()).toEqual(before);
    expect(before).toHaveLength(1);
  });
});

describe("no pairing, and why", () => {
  const { revision: _none, ...unrevised } = FAL;
  const cases: [string, Parameters<typeof delivered>[0][number], RegExp][] = [
    ["a record from before there were revisions", { name: "one", binding: unrevised }, /does not say at which revision it ran/],
    ["a record that names no spend", { name: "one", binding: FAL }, /does not name the spend that paid for it/],
    ["a spend nothing settled", paid("one", { settle: false }), /no line that settles what it cost/],
    ["a spend settled for another model", paid("one", { settled: { ...FAL, model: "fal:owner/other@v1" } }), /of another model's run/],
    ["a spend settled for another revision", paid("one", { settled: { ...FAL, revision: "v2" } }), /of another model's run/],
    ["a spend settled for other work", paid("one", { settled: { ...FAL, role: "still-from-references" } }), /of another model's run/],
    ["a metered model whose record says another runs it", { name: "one", binding: { ...FAL, provider: "comfyui", where: ["own-server"] } }, /says that comfyui ran it, and the model is fal's/],
    ["a metered model said to have run on the person's machine", { name: "one", binding: { ...FAL, where: ["own-server"] } }, /does not name the spend/],
    ["an own model whose record does not say it ran on the person's machine", { name: "one", binding: { ...OWN, where: ["cloud"] } }, /does not say that it ran on the person's own machine/],
    ["a price nobody knows", paid("one", { priced: false }), /nobody knows what it cost/],
    ["the voice worker's own model", { name: "one", binding: { ...FAL, model: undefined, provider: "local", declared: false, note: "the worker does not say which it loaded: update it" } as unknown as ModelBinding }, /the voice worker for .* is not proven: no profile declares the model that did it: the worker does not say which it loaded: update it/],
    ["a rented machine", { name: "one", binding: { ...OWN, where: ["rented"] } }, /rented machine/],
    ["work the stage does not ask", { name: "one", binding: { ...OWN, role: "picture-edited" } }, /did picture-edited, which this stage does not ask/],
    ["a record with no model", { name: "one" }, /does not say which model made it/],
    ["a file no model's record is of", { name: "one", bare: true }, /no file the approval names by its hash has a record of a model/],
    ["a record of other bytes", { name: "one", binding: OWN, record: { output: { sha256: "e".repeat(64) } } }, /no file the approval names by its hash has a record of a model/],
  ];
  it.each(cases)("%s", async (_name, picture, why) => {
    const { decide, pairings, lines } = await delivered([picture]);
    const outcome = await decide("approved");
    expect(outcome.status).toBe("approved");
    expect(outcome.pairings!.made).toEqual([]);
    expect(outcome.pairings!.missing).toEqual([expect.stringMatching(why)]);
    expect(pairings()).toEqual([]);
    expect(await lines("pairing-made")).toEqual([]);
    expect(await lines("approval-granted")).toHaveLength(1);
  });

  it("an agent's approval, asked or allowed by the stage, proves nothing", async () => {
    const human = await delivered([paid("one")]);
    expect(await human.decide("approved", "agent")).toMatchObject({ status: "requested" });
    expect(human.pairings()).toEqual([]);
    const skill = await delivered([paid("one")], { pipeline: "changed" });
    const outcome = await skill.decide("approved", "agent");
    expect(outcome.status).toBe("approved");
    expect(outcome.pairings).toBeUndefined();
    expect(skill.pairings()).toEqual([]);
  });

  it("a stage that asks no model has nothing to say of one", async () => {
    const { decide } = await delivered([paid("one")], { at: "silent" });
    expect(await decide("approved")).not.toHaveProperty("pairings");
  });

  it("a .pairings that is a link: the approval stands, and nothing is written through it", async () => {
    const { decide, root, lines } = await delivered([paid("one")]);
    const elsewhere = await temp("pairings-elsewhere-");
    await symlink(elsewhere, join(root, ".pairings"));
    const outcome = await decide("approved");
    expect(outcome).toMatchObject({ status: "approved", pairings: { made: [], missing: [expect.stringMatching(/is a link, or no folder, and is not followed/)] } });
    expect(await readdir(elsewhere)).toEqual([]);
    expect(await lines("pairing-made")).toEqual([]);
  });
});

describe("a take, by the hash takes.json has of it", () => {
  it("is proven through its synthesis record, though its audio is a copy", async () => {
    const root = await temp("pairings-takes-");
    const dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
    const { provenBy } = await import("../../../src/execution/pairings.js");
    const binding: ModelBinding = { ...OWN, role: "speech-from-text", model: "comfyui:speech/speaker" };
    await mkdir(join(dir, "artifacts", "narration"), { recursive: true });
    await writeFile(join(dir, "artifacts/narration/s1.synthesis.json"), JSON.stringify({ provider: "comfyui", binding, wavSha256: "a".repeat(64), elapsedSeconds: 3, createdAt: "2026-12-20T10:00:00.000Z" }));
    await writeFile(join(dir, "artifacts/narration/takes.json"), JSON.stringify({
      apiVersion: "studio.video/v1alpha1", kind: "NarrationTakes", units: [{ id: "u", sequence: [{ take: "t1" }] }],
      takes: [{ id: "t1", audio: { path: "assets/takes/t1.wav", hash: `sha256:${"a".repeat(64)}`, durationSeconds: 1 }, text: "one", voice: { provider: "comfyui" } }],
    }));
    const resolved = await resolvePipeline(createDefaultLoader(root, join(import.meta.dirname, "../../../../pipelines/pipelines")), "series-production");
    const said = await provenBy({
      libraryRoot: root, ref: REF, episodeDir: dir, stage: resolved.stages.find((s) => s.definition.id === "takes")!,
      outputs: [{ path: "artifacts/narration/takes.json", sha256: "b".repeat(64) }], approvedAt: "2026-12-20T11:00:00.000Z",
    });
    expect(said).toEqual({ made: ["comfyui:speech/speaker is now proven for speech-from-text in series-production's takes"], missing: [] });
    expect(readLibraryPairings(root).pairings[0]!.evidence).toMatchObject({ spend: { basis: "own-machine", seconds: 3 }, outputs: ["a".repeat(64)] });
  });
});

describe("the stage a pairing is of", () => {
  it("is shared by a pipeline that inherits it unchanged, and not by one that overrides it", async () => {
    const { decide, pairings, root, builtin } = await delivered([paid("one")], { pipeline: "heir" });
    await decide("approved");
    const [pairing] = pairings();
    expect(pairing!.pipeline).toBe("base");
    const standing = (pipeline: string) => standingOf({
      role: "still-from-prompt", model: pairing!.model, revision: "v1", shipped: [], library: pairings(), stages: askingStages(root, { pipeline, builtin })!.asking,
    }).standing;
    expect([standing("base"), standing("heir"), standing("changed")]).toEqual(["proven", "proven", "on-trial"]);
  });

  it("is hashed as an approval signs it, for every stage of the built-in pipelines that asks a model", async () => {
    const builtin = join(import.meta.dirname, "../../../../pipelines/pipelines");
    const loader = createDefaultLoader("/no-library", builtin);
    let [slots, declared] = [0, 0];
    for (const file of (await readdir(builtin)).filter((name) => name.endsWith(".yaml"))) {
      const pipeline = file.replace(".yaml", "");
      const resolved = await resolvePipeline(loader, pipeline);
      const asking = resolved.stages.filter((s) => s.definition.asks?.length).map((s) => ({ pipeline: s.source, stage: s.definition.id, stagePlan: planHashOf(s.definition), asks: s.definition.asks }));
      const read = askingStages("/no-library", { pipeline, builtin })!;
      expect([...read.asking].sort((a, b) => a.stage.localeCompare(b.stage))).toEqual(asking.sort((a, b) => a.stage.localeCompare(b.stage)));
      expect(read.stages.sort()).toEqual(resolved.stages.map((s) => s.definition.id).sort());
      slots += read.asking.reduce((sum, one) => sum + one.asks.length, 0);
      declared += read.asking.filter((one) => one.pipeline === pipeline).reduce((sum, one) => sum + one.asks.length, 0);
    }
    expect({ slots, declared }).toEqual({ slots: 41, declared: 25 });
  });

  it("keeps only what is a pairing", async () => {
    const { decide, pairings } = await delivered([paid("one")]);
    await decide("approved");
    for (const pairing of pairings()) expect(validateModelProfile("ModelPairing", pairing)).toEqual([]);
  });
});

describe("each pairing stands or falls alone", () => {
  const OTHER: ModelBinding = { ...FAL, model: "fal:owner/other@v1" };

  it("one that cannot be kept takes none of the others, and the answer says what was kept", async () => {
    failing.keep = OTHER.model!;
    const { decide, pairings, lines } = await delivered([paid("one"), paid("two", { binding: OTHER }), { name: "three", binding: OWN }]);
    const { made, missing } = (await decide("approved")).pairings!;
    expect(made).toEqual([expect.stringContaining("fal:owner/pictures@v1 is now proven"), expect.stringContaining("comfyui:z-image-turbo is now proven")]);
    expect(missing).toEqual([expect.stringMatching(/^fal:owner\/other@v1 for still-from-prompt is not proven: the library's \.pairings could not be written$/)]);
    expect(pairings().map(({ model }) => model).sort()).toEqual(["comfyui:z-image-turbo", "fal:owner/pictures@v1"]);
    expect(await lines("pairing-made")).toHaveLength(2);
  });

  it("one whose line cannot be written is not kept, and the next approval makes both, once", async () => {
    failing.append = 1;
    const { decide, pairings, lines } = await delivered([paid("one")]);
    const first = (await decide("approved")).pairings!;
    expect(first).toEqual({ made: [], missing: [expect.stringMatching(/its line could not be written in the journal/)] });
    expect(pairings()).toEqual([]);
    expect((await decide("approved")).pairings!.made).toEqual([expect.stringContaining("is now proven")]);
    await decide("approved");
    expect(pairings()).toHaveLength(1);
    expect(await lines("pairing-made")).toHaveLength(1);
  });

  it("one kept by a process that died before its line has it at the next approval, once", async () => {
    const { decide, dir, lines } = await delivered([paid("one")]);
    await decide("approved");
    const journal = join(dir, JOURNAL_RELATIVE_PATH);
    await writeFile(journal, (await readFile(journal, "utf-8")).split("\n").filter((line) => !line.includes('"pairing-made"')).join("\n"));
    expect(await lines("pairing-made")).toHaveLength(0);
    await decide("approved");
    await decide("approved");
    expect(await lines("pairing-made")).toHaveLength(1);
  });
});

describe("whatever name a manifest may give", () => {
  it.each(["still_frames", "Pictures", "scene.1", "a stage in words", "my--stage"])("a stage called %s is proven", async (at) => {
    const { decide, pairings, lines } = await delivered([paid("one")], { pipeline: "my--pipe", at });
    expect((await decide("approved")).pairings).toEqual({ made: [`fal:owner/pictures@v1 is now proven for still-from-prompt in my--pipe's ${at}`], missing: [] });
    expect(pairings()).toMatchObject([{ pipeline: "my--pipe", stage: at }]);
    expect(await lines("pairing-made")).toHaveLength(1);
  });
});

describe("a journal and records from before pairings", () => {
  it("are read as they were by the status, the takes and the budget, and so are they beside a pairing's line", async () => {
    const { revision: _none, ...unrevised } = FAL;
    const { service, decide, dir, lines } = await delivered([paid("old", { binding: unrevised }), paid("new")]);
    const read = async () => {
      const [status, takes, budget] = [await service.status(REF, "base"), await service.takes(REF, "base"), await readBudget(dir)];
      return { state: status.ok && status.value.stages.find((s) => s.stageId === "pictures")!.state, take: takes.ok && takes.value.stages.find((s) => s.stageId === "pictures")!.selected?.attemptNumber, spent: budget.spentMicros, malformed: budget.open.length };
    };
    const before = await read();
    expect(before).toMatchObject({ state: "awaiting_review", take: 1, spent: 50_000, malformed: 0 });
    await decide("approved");
    expect(await lines("pairing-made")).toHaveLength(1);
    expect(await read()).toEqual({ ...before, state: "completed" });
  });
});
