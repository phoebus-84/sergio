import { describe, expect, it } from "vitest";
import { loadWorkflow, modelProfiles, placeholdersOf, WORKFLOW_NAMES } from "../src/index.js";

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
