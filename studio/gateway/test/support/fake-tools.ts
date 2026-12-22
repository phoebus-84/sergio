// Fake tools for the tests of the operator's runs (ADR-0085), under names the
// allowlist has: what matters is what the gateway does around them. None
// reaches a provider, a network or a real tool.

import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { paidCall } from "@studio/agent/src/spend.ts";
import { runContext } from "@studio/agent/src/run-context.ts";

type Update = (update: unknown) => void;
interface Api { registerTool(tool: unknown): void; on(event: string, handler: () => void): void }

const text = (value: string) => [{ type: "text", text: value }];
const UNIT = { channel: { type: "string" }, series: { type: "string" }, episode: { type: "string" } };
const unitTool = (properties: Record<string, unknown>, required: string[] = []) =>
  ({ type: "object", required: ["channel", "series", "episode", ...required], properties: { ...UNIT, ...properties } });

const tick = () => new Promise((resolve) => setTimeout(resolve, 1));

export default function (pi: Api): void {
  const library = process.env.AVG_LIBRARY_ROOT!;
  pi.on("session_shutdown", () => appendFileSync(join(library, "..", "shutdowns.log"), `${library}\n`));

  // Reports progress and completes, and says what it was called with, by whom, and where the library is.
  pi.registerTool({
    name: "pva_synthesize_sound", label: "Fake sound", description: "Says two things and ends.",
    parameters: unitTool({ soundId: { type: "string", minLength: 1 }, durationSeconds: { type: "number", minimum: 0.1 }, source: { type: "string" } }, ["soundId"]),
    async execute(id: string, params: Record<string, unknown>, _signal: AbortSignal, onUpdate: Update) {
      onUpdate({ content: text("one"), details: { done: 1 } });
      await tick();
      onUpdate({ message: "two" });
      return { content: text(`wrote ${join(library, "kitchen", "surf.wav")}`), details: { id, params, context: runContext() } };
    },
  });

  // Fails, by throwing or by answering that it did.
  pi.registerTool({
    name: "pva_edit_audio", label: "Fake edit", description: "Fails.",
    parameters: unitTool({ answers: { type: "boolean" } }),
    async execute(_id: string, params: { answers?: boolean }) {
      if (params.answers) return { content: text("refused"), details: { code: "no" }, isError: true };
      throw new Error(`no recipe in ${join(library, "kitchen")}`);
    },
  });

  // Waits for the signal, then stops; or gives its result all the same.
  pi.registerTool({
    name: "pva_render_cut", label: "Fake render", description: "Waits.",
    parameters: { type: "object", required: ["film"], properties: { film: { type: "string" }, scene: { type: "string" }, shot: { type: "string" }, deaf: { type: "boolean" } } },
    async execute(_id: string, params: { deaf?: boolean }, signal: AbortSignal) {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      if (!params.deaf) throw new Error("the render was stopped");
      return { content: text("rendered"), details: { params } };
    },
  });

  // Works on a film itself.
  pi.registerTool({
    name: "pva_location_mesh", label: "Fake mesh", description: "On the film.",
    parameters: { type: "object", required: ["film", "location"], properties: { film: { type: "string" }, location: { type: "string" } } },
    async execute() { return { content: text("meshed") }; },
  });

  // Read-only.
  pi.registerTool({
    name: "pva_voices", label: "Fake voices", description: "Lists.", parameters: { type: "object", properties: {} },
    async execute(_id: string, params: unknown) { return { content: text("anna"), details: { params } }; },
  });

  // "Spends", on the unit's ledger and nowhere else.
  pi.registerTool({
    name: "pva_generate_image", label: "Fake image", description: "Spends.",
    parameters: unitTool({ prompt: { type: "string" } }, ["prompt"]),
    async execute(_id: string, params: { channel: string; series: string; episode: string }) {
      await paidCall({ libraryRoot: library, ...params }, {
        capability: "image.generate", provider: "fake", model: "fake", purpose: "image s1",
        estimate: { estimate: { currency: "USD", micros: 5_000 }, priced: true, profile: "fake@v1" },
      }, async (spend) => {
        spend.sending();
        return { value: null, cost: { currency: "USD", micros: 4_000 } };
      });
      return { content: text("drawn") };
    },
  });

  // Registered, and not a person's to run.
  pi.registerTool({
    name: "pva_claim_stage", label: "Fake claim", description: "Not listed.", parameters: unitTool({}),
    async execute() { throw new Error("a person's run reached a tool that is not on the list"); },
  });
}
