import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { PLAN_KEYS, UNPLANNED_KEYS, planHashOf } from "@studio/contracts/src/receipt.mjs";
import { createDefaultLoader } from "../../../src/pipeline/fs-loader.js";
import { resolvePipeline } from "../../../src/pipeline/resolver.js";

/**
 * A person's approval is signed with the hash of what the stage was
 * (planHashOf). A key that enters a stage's definition moves that hash, and
 * every approval given before is then asked again of whoever updates. So each
 * key is decided on: part of what an approval is of, or not. A failure here
 * asks for that decision, in contracts' receipt.mjs and in ADR-0096; it is not
 * mended by adding the key to a list to have it pass.
 */

const TYPES = readFileSync(fileURLToPath(new URL("../../../src/pipeline/types.ts", import.meta.url)), "utf-8");
/** The keys an interface of a stage's definition declares, optional ones too. */
function declared(name: string): string[] {
  const body = new RegExp(`^export interface ${name} \\{\\n([\\s\\S]*?)^\\}`, "m").exec(TYPES)?.[1];
  if (!body) throw new Error(`types.ts declares no ${name}`);
  return [...body.matchAll(/^ {2}(\w+)\??:/gm)].map(([, key]) => key!).sort();
}

describe("what an approval is an approval of", () => {
  it("is decided for every key of a stage's definition", () => {
    expect(declared("StageDefinition")).toEqual([...PLAN_KEYS, ...UNPLANNED_KEYS].sort());
  });

  it("takes whole what those keys hold: a key that enters one of them moves the hash too", () => {
    expect(declared("CapabilityRequest")).toEqual(["capability", "params", "prefer"]);
    expect(declared("ArtifactRef")).toEqual(["kind", "label"]);
    expect(declared("StageGates")).toEqual(["autopilot", "retryOnFailure", "review"]);
  });

  it("hashes a manifest's stage as v0.8.0 did, whatever else the loader has learnt to read since", async () => {
    const dir = await mkdtemp(join(tmpdir(), "plan-keys-"));
    try {
      // film-shot's takes, as v0.8.0 shipped them, with what a manifest may say now.
      await writeFile(join(dir, "p.yaml"), `pipeline:
  id: a-shot
  version: "1.0.0"
  stages:
    - { id: plan, name: Plan, type: editorial, outputs: [{ contract: shot-plan.md, version: "1.0.0" }] }
    - id: media
      name: Takes
      type: editorial
      asks: [still-from-prompt, clip-from-first-frame]
      inputs: [{ contract: shot-plan.md, version: "1.0.0" }]
      outputs: [{ contract: shot-takes.json, version: "1.0.0" }]
      gates: { autopilot: false, review: human, retry_on_failure: 2 }
      depends_on: [plan]
`);
      const { stages } = await resolvePipeline(createDefaultLoader(dir, dir), "a-shot");
      const { definition } = stages.find((stage) => stage.definition.id === "media")!;
      expect(definition.asks).toHaveLength(2);
      expect(planHashOf(definition)).toBe("b165896e06fbdf9d8881167019d4ab04f2935e752b7051396c128296e17a6834");
    } finally { await rm(dir, { recursive: true, force: true }); }
  });

  it("is said by no key the built-in pipelines have and nobody decided on", async () => {
    const loader = createDefaultLoader("/nowhere", fileURLToPath(new URL("../../../../pipelines/pipelines", import.meta.url)));
    const keys = new Set<string>();
    for (const name of await loader.list()) for (const { definition } of (await resolvePipeline(loader, name)).stages) Object.keys(definition).forEach((key) => keys.add(key));
    expect([...keys].sort()).toEqual([...PLAN_KEYS, ...UNPLANNED_KEYS].sort());
  });
});
