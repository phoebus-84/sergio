import { describe, expect, it } from "vitest";
import {
  cleanAndClone, cleanVoice, loadWorkflow, modelProfiles, placeholdersOf, speakWithClonedVoice, speakWithDesignedVoice, speakWithSavedVoice, speakWithSpeaker, WORKFLOW_NAMES,
  type ComfyUiClient, type ComfyUiPrompt,
} from "../src/index.js";

/** What speech.ts fills by itself: where files go, and two flags it reads from the rest. */
const ITS_OWN = ["outputPrefix", "cleanedPrefix", "timbreOnly"];

describe("the speech workflows read as models", () => {
  it("are every workflow, each with the placeholders of its graph", () => {
    expect(modelProfiles().map((m) => m.runs.name)).toEqual(WORKFLOW_NAMES.map((name) => `speech/${name}`));
    for (const [i, name] of WORKFLOW_NAMES.entries()) {
      const { inputs, parameters } = modelProfiles()[i]!;
      const asked = placeholdersOf(loadWorkflow(name)).filter((p) => !ITS_OWN.includes(p));
      expect([...inputs.map((input) => input.name), ...Object.keys(parameters.properties)].sort(), name).toEqual([...asked].sort());
    }
  });

  it("say what each file they save is, and only the one that ran says so", () => {
    const of = (name: string) => modelProfiles().find((m) => m.runs.name === `speech/${name}`)!;
    expect(of("clean-clone").outputs).toEqual([{ kind: "audio", role: "speech", formats: ["flac"] }, { kind: "audio", role: "cleaned-reference", formats: ["flac"] }]);
    expect(of("clone").inputs.find((i) => i.name === "referenceAudio")).toMatchObject({ role: "voice-sample", required: true });
    expect(modelProfiles().filter((m) => "verifiedOn" in m).map((m) => m.runs.name)).toEqual(["speech/design"]);
  });
});

describe("what a speech workflow is said to take", () => {
  /** Each operation, given every input and setting its profile names, a value no other has. */
  const base = { text: "TEXT", language: "italian", seed: 41, temperature: 0.7, repetitionPenalty: 1.3, settings: { model: "MODEL", device: "DEVICE", precision: "PRECISION", attention: "ATTENTION", unloadModelAfterGenerate: false } };
  const spoken = { text: "TEXT", language: "Italian", seed: 41, temperature: 0.7, repetitionPenalty: 1.3, model: "MODEL", device: "DEVICE", precision: "PRECISION", attention: "ATTENTION", unloadModel: false };
  const recording = { reference: { inputName: "REFERENCE" }, referenceText: "SAID" };
  const cases: Record<string, { run: (client: ComfyUiClient) => Promise<unknown>; sent: Record<string, unknown> }> = {
    speaker: { run: (client) => speakWithSpeaker({ client, ...base, speaker: "ryan", instruct: "HOW" }), sent: { ...spoken, speaker: "Ryan", instruct: "HOW" } },
    clone: { run: (client) => speakWithClonedVoice({ client, ...base, ...recording }), sent: { ...spoken, referenceAudio: "REFERENCE", referenceText: "SAID" } },
    "saved-voice": { run: (client) => speakWithSavedVoice({ client, ...base, voice: "anna" }), sent: { ...spoken, savedVoice: "Anna.wav" } },
    "clean-clone": {
      run: (client) => cleanAndClone({ client, ...base, ...recording, referenceStart: 2.5, referenceDuration: 12.5, saveVoiceAs: "KEPT" }),
      sent: { ...spoken, referenceAudio: "REFERENCE", referenceText: "SAID", referenceStart: 2.5, referenceDuration: 12.5, saveVoiceAs: "KEPT" },
    },
    clean: { run: (client) => cleanVoice({ client, input: { inputName: "RECORDING" }, start: 2.5, duration: 12.5 }), sent: { inputAudio: "RECORDING", start: 2.5, duration: 12.5 } },
    design: { run: (client) => speakWithDesignedVoice({ client, ...base, voiceDescription: "WHO", saveVoiceAs: "KEPT" }), sent: { ...spoken, voiceDescription: "WHO", saveVoiceAs: "KEPT" } },
  };

  it.each(WORKFLOW_NAMES)("%s: is what its operation puts in the graph it queues, each where its placeholder is", async (name) => {
    let queued: ComfyUiPrompt | undefined;
    const client = {
      nodeInfo: async () => ({ input: { required: { filename: [["Anna.wav"]] } } }),
      queuePrompt: async (prompt: ComfyUiPrompt) => { queued = prompt; throw new Error("queued"); },
    } as unknown as ComfyUiClient;
    const { run, sent } = cases[name]!;
    await expect(run(client)).rejects.toThrow("queued");
    const { inputs, parameters } = modelProfiles().find((m) => m.runs.name === `speech/${name}`)!;
    expect(Object.keys(sent).sort()).toEqual([...inputs.map((i) => i.name), ...Object.keys(parameters.properties)].sort());
    for (const [node, { inputs: slots }] of Object.entries(loadWorkflow(name).prompt)) {
      for (const [slot, value] of Object.entries(slots)) {
        const placeholder = typeof value === "string" ? /^\{\{(\w+)\}\}$/.exec(value)?.[1] : undefined;
        if (placeholder !== undefined && placeholder in sent) expect(queued![node]!.inputs[slot], `${placeholder} in node ${node}`).toEqual(sent[placeholder]);
      }
    }
  });
});
