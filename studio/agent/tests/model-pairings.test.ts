// Proven pairings (ADR-0102), from the records the tools themselves write:
// what a person's approval of each proves, what a window is told of a stage,
// who chose a model, and what the rule would refuse once it is turned on.
// Every provider is a recorded answer (fixtures/every-ask.ts).
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { revisionOf } from "@studio/contracts/src/file-history.mjs";
import { appendJournalEvent } from "@studio/contracts/src/journal.mjs";
import type { ModelBinding } from "@studio/contracts/src/model-choice.mjs";
import { keepPairing, readLibraryPairings, type ModelPairing } from "@studio/contracts/src/model-pairings.mjs";
import { validateModelProfile } from "@studio/contracts/src/model-profile.mjs";
import { provenBy } from "@studio/runtime";
import { askingStages } from "@studio/runtime/models";
import { MODEL_DEFAULTS } from "../src/model-choice.js";
import { gatherModels } from "../src/model-list.js";
import { badPairings, builtInPipelines, chosenBy, heldToPairings, shippedPairings } from "../src/model-pairings.js";
import { describeModels } from "../src/model-profile-tools.js";
import { readModels } from "../src/model-profiles.js";
import { withRunContext } from "../src/run-context.js";
import { ASKS, canAsk, closeStudio, make, openStudio } from "./fixtures/every-ask.js";

const roots: string[] = [];
const temp = () => { const root = mkdtempSync(join(tmpdir(), "pva-pairings-")); roots.push(root); return root; };
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

describe.runIf(canAsk)("the records the tools write are enough to prove a model", () => {
  beforeAll(openStudio, 60_000);
  afterAll(closeStudio);

  const CHARGED = { basis: expect.stringMatching(/^(provider|estimate)$/), currency: "USD", micros: expect.any(Number) };
  const OWN = { basis: "own-machine", seconds: expect.any(Number) };
  const PROVEN: [ask: string, role: string, model: string, revision: string, spend: object][] = [
    ["a picture", "still-from-prompt", "fal:fal-ai/flux/dev@v1", "v1", CHARGED],
    ["a picture by the plan, from others", "still-from-references", "codex:gpt-6.1-sol", "", { basis: "provider", currency: "USD", micros: 0 }],
    ["a clip, H3", "clip-from-first-frame", "fal:minimax/h3/image-to-video@v1", "v1", CHARGED],
    ["a clip to a last frame, FLUX 3", "clip-between-frames", "fal:blackforestlabs/flux-3-max/image-to-video@v1", "v1", CHARGED],
    ["a clip, Wan", "clip-from-first-frame", "fal:wan/v2.2-a14b/image-to-video/turbo@v1", "v1", CHARGED],
    ["a workflow, a picture", "still-from-prompt", "comfyui:z-image-turbo", "", OWN],
    ["a line by ComfyUI", "speech-from-text", "comfyui:speech/speaker", "", OWN],
    ["a line by ElevenLabs", "speech-from-text", "elevenlabs:text-to-speech", "", CHARGED],
  ];

  /** The approval of every medium the ask left, by a person, in a stage that asks its work. */
  const approve = async (ask: string, role: string) => {
    const { dir, failed, said } = await make(ask, ASKS[ask]!);
    expect(failed, said).toBe(false);
    const libraryRoot = process.env.AVG_LIBRARY_ROOT!;
    const [channel] = dir.slice(libraryRoot.length + 1).split("/");
    const outputs = (readdirSync(dir, { recursive: true }) as string[]).filter((file) => /\.(png|jpg|mp4|wav|flac)$/.test(file) && statSync(join(dir, file)).isFile())
      .map((file) => ({ path: file, sha256: sha(readFileSync(join(dir, file))) }));
    const definition = { id: "made", name: "Made", type: "editorial" as const, capabilities: [], dependsOn: [], produces: [], consumes: [], asks: [role], gates: { autopilot: false, review: "human", retryOnFailure: 0 } };
    return { libraryRoot, dir, answer: await provenBy({ libraryRoot, ref: { channel: channel!, series: "basics", episode: "one" }, episodeDir: dir, stage: { definition, source: "a-pipeline", topoIndex: 0 } as never, outputs, approvedAt: "2026-12-20T11:00:00.000Z" }) };
  };

  it.each(PROVEN)("%s", async (ask, role, model, revision, spend) => {
    const { libraryRoot, answer } = await approve(ask, role);
    expect(answer).toEqual({ made: [expect.stringContaining(`${model} is now proven for ${role}`)], missing: [] });
    const { pairings, problems } = readLibraryPairings(libraryRoot);
    expect(problems).toEqual([]);
    const pairing = pairings.find((one) => one.model === model && one.role === role)!;
    expect(pairing.evidence.spend).toEqual(spend);
    const profile = gatherModels(libraryRoot).models.find((one) => one.id === model)!;
    expect(pairing.revision).toBe(profile.revision);
    if (revision) expect(pairing.revision).toBe(revision);
    rmSync(join(libraryRoot, ".pairings"), { recursive: true });
  }, 60_000);

  it("a line by the voice worker, which has not said its model, proves none and says so", async () => {
    const { libraryRoot, answer } = await approve("a line, the worker by another name", "speech-from-text");
    expect(answer!.made).toEqual([]);
    expect(answer!.missing).toEqual([expect.stringMatching(/no profile declares the model that did it/)]);
    expect(readLibraryPairings(libraryRoot).pairings).toEqual([]);
  }, 60_000);

  it("a take's timing by ElevenLabs is proven from the timing itself", async () => {
    const { dir, failed, said } = await make("words timed by ElevenLabs", ASKS["words timed by ElevenLabs"]!);
    expect(failed, said).toBe(false);
    const libraryRoot = process.env.AVG_LIBRARY_ROOT!;
    const [channel] = dir.slice(libraryRoot.length + 1).split("/");
    const takes = "artifacts/narration/takes.json";
    const definition = { id: "takes", name: "Takes", type: "editorial", capabilities: [], dependsOn: [], produces: [], consumes: [], asks: ["words-timed"], gates: { autopilot: false, review: "human", retryOnFailure: 0 } };
    const answer = await provenBy({ libraryRoot, ref: { channel: channel!, series: "basics", episode: "one" }, episodeDir: dir, stage: { definition, source: "a-pipeline", topoIndex: 0 } as never, outputs: [{ path: takes, sha256: sha(readFileSync(join(dir, takes))) }], approvedAt: "2026-12-20T11:00:00.000Z" });
    expect(answer).toEqual({ made: [expect.stringContaining("elevenlabs:forced-alignment is now proven for words-timed")], missing: [] });
  }, 60_000);
});

// ── A library with one model proven in a stage ──────────────────────────────

const [PIPELINE, STAGE, ROLE] = ["series-production", "pictures", "still-from-prompt"];
const FLUX = "fal:fal-ai/flux/dev@v1", NANO = "fal:fal-ai/nano-banana-pro@v1";
const stagePlanOf = (pipeline: string, stage: string) => askingStages("/no-library", { pipeline, builtin: builtInPipelines() })!.asking.find((one) => one.stage === stage)!.stagePlan;
const pairingOf = (model: string, more: Partial<ModelPairing> = {}): ModelPairing => ({
  apiVersion: "studio.video/v1alpha1", kind: "ModelPairing", pipeline: PIPELINE, stage: STAGE, stagePlan: stagePlanOf(PIPELINE, STAGE), role: ROLE, model, revision: "v1",
  evidence: { ranAt: "2026-12-20T10:00:00.000Z", approvedAt: "2026-12-20T11:00:00.000Z", approvedBy: "human", spend: { basis: "provider", currency: "USD", micros: 25_000 }, inputs: [], outputs: ["a".repeat(64)] },
  ...more,
});
const UNIT = { channel: "a-channel", series: "a-series", episode: "ep001" };
function library(files: Record<string, string> = {}) {
  const root = temp();
  const dir = join(root, UNIT.channel, "series", UNIT.series, "episodes", UNIT.episode);
  mkdirSync(join(dir, "journal"), { recursive: true });
  for (const [path, text] of Object.entries({ [`${UNIT.channel}/series/${UNIT.series}/episodes/${UNIT.episode}/pipeline.yaml`]: `pipeline: ${PIPELINE}\n`, ...files })) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return { root, dir };
}

describe("what is said of a stage's models", () => {
  it("proven, with when and whose evidence, or on trial, for each model and for the choice", async () => {
    const { root } = library();
    keepPairing(root, pairingOf(NANO));
    const answer = await readModels(root, { ...UNIT, role: ROLE, pipeline: PIPELINE, stage: STAGE });
    expect(validateModelProfile("ModelList", answer)).toEqual([]);
    const said = Object.fromEntries(answer.models.map((model) => [model.id, model.standing]));
    expect(said[NANO]).toEqual({ standing: "proven", from: "library", on: "2026-12-20T11:00:00.000Z" });
    expect(Object.entries(said).filter(([id]) => id !== NANO).every(([, standing]) => standing!.standing === "on-trial")).toBe(true);
    expect(answer.choice).toMatchObject({ binding: { rule: "default", model: FLUX, revision: "v1" }, standing: { standing: "on-trial" } });
    expect(answer.choice).not.toHaveProperty("chosenBy");
    expect(describeModels(answer)).toContain("proven in this stage on 2026-12-20, in this library");
    expect(describeModels(answer)).toContain("on trial in this stage");
  }, 60_000);

  it("without a unit too; and nothing where no stage is asked about", async () => {
    const { root } = library();
    keepPairing(root, pairingOf(NANO));
    const asked = await readModels(root, { role: ROLE, pipeline: PIPELINE, stage: STAGE });
    expect(asked.models.find(({ id }) => id === NANO)!.standing).toMatchObject({ standing: "proven" });
    expect(JSON.stringify((await readModels(root, { ...UNIT, role: ROLE })))).not.toContain("standing");
  }, 60_000);

  it("a library's workflow in place of a built-in one is on trial: it is another revision", async () => {
    const { root } = library();
    const builtIn = gatherModels(root).models.find(({ id }) => id === "comfyui:z-image-turbo")!;
    keepPairing(root, pairingOf(builtIn.id, { revision: builtIn.revision! }));
    const at = () => readModels(root, { ...UNIT, role: ROLE, pipeline: PIPELINE, stage: STAGE }).then(({ models }) => models.find(({ id }) => id === builtIn.id)!.standing!.standing);
    expect(await at()).toBe("proven");
    mkdirSync(join(root, UNIT.channel, "comfyui", "workflows"), { recursive: true });
    writeFileSync(join(root, UNIT.channel, "comfyui", "workflows", "z-image-turbo.json"), JSON.stringify({
      description: "Its own", kind: "image", inputs: { prompt: { type: "text" } }, outputs: { "9": "image" }, prompt: { "9": { class_type: "SaveImage", inputs: { text: "{{prompt}}", filename_prefix: "{{outputPrefix}}" } } },
    }));
    expect(await at()).toBe("on-trial");
  }, 60_000);

  it("refuses a pipeline or a stage that is not there, and one that does not ask the work; and says a file that is no pairing", async () => {
    const { root } = library({ ".pairings/0000000000000000.json": "a secret" });
    const ask = (pipeline: string, stage: string) => readModels(root, { role: ROLE, pipeline, stage });
    await expect(ask("nowhere", STAGE)).rejects.toMatchObject({ code: "none" });
    await expect(ask(PIPELINE, "nowhere")).rejects.toMatchObject({ code: "none", message: expect.stringContaining("it has spec") });
    await expect(ask(PIPELINE, "takes")).rejects.toMatchObject({ code: "not-asked" });
    const { unusable } = await ask(PIPELINE, STAGE);
    expect(unusable).toEqual([{ id: ".pairings", origin: "library", file: ".pairings/0000000000000000.json", problems: ["it cannot be read, or is not JSON: it proves nothing"] }]);
  }, 60_000);
});

describe("who chose a model", () => {
  const file = `${UNIT.channel}/series/${UNIT.series}/episodes/${UNIT.episode}/pipeline.yaml`;
  const text = `pipeline: ${PIPELINE}\nmodels:\n  ${ROLE}: ${NANO}\n`;
  const said = (dir: string, origin: string, body = text) => appendJournalEvent(dir, { type: "file-changed", actor: "human", episode: UNIT, data: { change: "written", path: "pipeline.yaml", kind: "yaml", previous: null, origin, revision: revisionOf(Buffer.from(body)) } });

  it("a call is of whoever runs it", () => {
    const { root } = library();
    for (const rule of ["call", "tool"] as const) {
      expect(chosenBy(root, { rule })).toBe("agent");
      expect(withRunContext({ origin: "human", actor: "human", correlationId: "run-1" }, () => chosenBy(root, { rule }))).toBe("person");
      expect(withRunContext({ origin: "agent", actor: "gateway", correlationId: "run-1" }, () => chosenBy(root, { rule }))).toBe("agent");
    }
  });

  it("a unit's file is of whom its journal says, while it is as that one left it", async () => {
    const { root, dir } = library({ [file]: text });
    const by = () => chosenBy(root, { rule: "unit", from: file });
    expect(by()).toBe("unknown");
    await said(dir, "human");
    expect(by()).toBe("person");
    expect((await readModels(root, { ...UNIT, role: ROLE })).choice).toMatchObject({ chosenBy: "person", binding: { model: NANO } });
    await said(dir, "agent");
    expect(by()).toBe("agent");
    await said(dir, "unknown");
    expect(by()).toBe("unknown");
    await said(dir, "human");
    writeFileSync(join(root, file), `${text}# changed in a shell\n`);
    expect(by()).toBe("unknown");
  }, 60_000);

  it("a channel's file and a pipeline have no journal: unknown", () => {
    const { root } = library({ [`${UNIT.channel}/pipeline.yaml`]: `models:\n  ${ROLE}: ${NANO}\n` });
    expect(chosenBy(root, { rule: "unit", from: `${UNIT.channel}/pipeline.yaml` })).toBe("unknown");
    expect(chosenBy(root, { rule: "pipeline", from: PIPELINE })).toBe("unknown");
    expect(chosenBy(root, { rule: "default" })).toBeUndefined();
  });
});

describe("the rule, which nothing applies yet", () => {
  const named = (model: string, role = ROLE): ModelBinding => ({ role, rule: "call", from: "model", provider: "fal", model, revision: "v1", declared: true });

  it("refuses the agent's own choice of a model on trial, and neither a person's nor a proven one", () => {
    const { root } = library();
    expect(heldToPairings(root, UNIT, named(NANO))).toMatchObject({ code: "on-trial", model: NANO });
    expect(withRunContext({ origin: "human", actor: "human", correlationId: "run-1" }, () => heldToPairings(root, UNIT, named(NANO)))).toBeNull();
    keepPairing(root, pairingOf(NANO));
    expect(heldToPairings(root, UNIT, named(NANO))).toBeNull();
    // Work no stage of the unit's pipeline asks is of no stage, and is not held.
    expect(heldToPairings(root, UNIT, named("fal:hyper3d/rigging@v1", "rig-for-a-model"))).toBeNull();
    expect(heldToPairings(root, undefined, named(FLUX))).toBeNull();
  });

  it("with no pairing, an agent could do no work a stage asks that has no default", () => {
    const { root } = library();
    const { models } = gatherModels(root);
    const asked = new Set(readdirSync(builtInPipelines()).filter((name) => name.endsWith(".yaml"))
      .flatMap((name) => askingStages(root, { pipeline: name.replace(".yaml", ""), builtin: builtInPipelines() })!.asking.flatMap((one) => one.asks)));
    const stopped = [...asked].filter((role) => MODEL_DEFAULTS[role] === null).sort();
    expect(stopped).toEqual(["clip-between-frames", "clip-from-first-frame", "clip-from-prompt", "music-from-words", "still-from-references"]);
    // Each in a pipeline that asks it: whatever model the agent names is refused.
    for (const [pipeline, roles] of [["film-shot", stopped.filter((role) => role !== "music-from-words")], ["film-scene", ["music-from-words"]]] as const) {
      writeFileSync(join(root, UNIT.channel, "series", UNIT.series, "episodes", UNIT.episode, "pipeline.yaml"), `pipeline: ${pipeline}\n`);
      for (const role of roles) for (const { id, revision } of models.filter((one) => one.roles!.includes(role))) {
        expect(heldToPairings(root, UNIT, { ...named(id, role), revision: revision! }), `${id} for ${role}`).toMatchObject({ code: "on-trial" });
      }
    }
  });
});

describe("the pairings Sergio ships", () => {
  it("are none yet, and each would be held to what there is", () => {
    expect(shippedPairings()).toEqual([]);
    expect(badPairings([pairingOf(NANO)])).toEqual([]);
    const wrong = (more: Partial<ModelPairing>, why: RegExp) => expect(badPairings([pairingOf(NANO, more)]).join("; ")).toMatch(why);
    wrong({ model: "comfyui:a-series-own-workflow" }, /no such model/);
    wrong({ revision: "v0" }, /another revision/);
    wrong({ role: "speech-from-text" }, /types do not fit speech-from-text.*does not ask speech-from-text/);
    wrong({ pipeline: "a-series-own-pipeline" }, /no such stage/);
    wrong({ stage: "spec" }, /no such stage/);
    wrong({ stagePlan: "0".repeat(64) }, /changed since it was proven/);
    wrong({ pipeline: "fairy-tale-adaptation", stage: "illustrations", stagePlan: stagePlanOf("narrated-illustrated-video", "illustrations") }, /declared in narrated-illustrated-video/);
    wrong({ evidence: { ...pairingOf(NANO).evidence, outputs: [] } }, /is not whole/);
    expect(badPairings([pairingOf(NANO), pairingOf(NANO)])).toEqual([expect.stringMatching(/in the list already/)]);
  });
});
