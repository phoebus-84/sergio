// Fake tools for the tests of the operator's runs (ADR-0085), under names the
// allowlist has: what matters is what the gateway does around them. None
// reaches a provider, a network or a real tool.

import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { reportWrite } from "@studio/contracts/src/write-ledger.mjs";
import { paidCall } from "@studio/agent/src/spend.ts";
import { answeringFor, owe } from "@studio/agent/src/paid-work.ts";
import { runBy, runContext } from "@studio/agent/src/run-context.ts";
import { placeOutputs } from "@studio/contracts/src/unit-outputs.mjs";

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
    name: "pva_synthesize_nonverbal_audio", label: "Fake sound", description: "Says two things and ends.",
    parameters: unitTool({ soundId: { type: "string", minLength: 1 }, big: { type: "boolean" }, durationSeconds: { type: "number", minimum: 0.1 }, source: { type: "string" } }, ["soundId"]),
    async execute(id: string, params: Record<string, unknown>, _signal: AbortSignal, onUpdate: Update) {
      if (params.big) {
        for (let i = 0; i < 600; i++) onUpdate({ content: text("u".repeat(8_000)), details: { padding: "d".repeat(40_000) } });
        return { content: [...text("r".repeat(3_000_000)), { type: "image", data: "i".repeat(3_000_000), mimeType: "image/png" }], details: { padding: "p".repeat(3_000_000) } };
      }
      // Writes in the unit as a tool places what it makes, and through a writer that reports what it writes.
      if (params.soundId === "writes") {
        const unit = join(library, String(params.channel), "series", String(params.series), "episodes", String(params.episode));
        await placeOutputs(unit, [{ path: "placed.md", content: "the tool's" }], runBy());
        reportWrite(join(unit, "reported.md"), () => writeFileSync(join(unit, "reported.md"), "the tool's"));
      }
      onUpdate({ content: text("one"), details: { done: 1 } });
      await tick();
      onUpdate({ message: "two" });
      return { content: text(`wrote ${join(library, "kitchen", "surf.wav")}`), details: { id, params, context: runContext() } };
    },
  });

  // Fails, by throwing or by answering that it did.
  pi.registerTool({
    name: "pva_edit_audio", label: "Fake edit", description: "Fails.",
    parameters: unitTool({ answers: { type: "boolean" }, puts: { type: "integer" }, breaks: { type: "boolean" }, under: { type: "string" }, loses: { type: "boolean" }, asks: { type: "boolean" } }),
    async execute(_id: string, params: { asks?: boolean; loses?: boolean; under?: string; answers?: boolean; puts?: number; breaks?: boolean; channel: string; series: string; episode: string }) {
      if (params.loses) return answeringFor(async () => {
        owe({ dir: join(library, params.channel, "series", params.series, "episodes", params.episode), what: "clip c1", requestId: "req-1", files: [{ name: "c1.mp4", address: "https://cdn.example/c1.mp4" }] });
        owe({ dir: join(library, params.channel, "series", params.series, "episodes", params.episode), what: "clip c2", files: [{ name: "c2.mp4", address: "https://cdn.example/c2.mp4?Signature=5ecre7" }] });
        throw new Error("the address did not answer");
      });
      if (params.puts) {
        const by = runBy();
        await placeOutputs(join(library, params.channel, "series", params.series, "episodes", params.episode), Array.from({ length: params.puts }, (_, i) => ({ path: `${params.under ?? by.correlationId}/${i}.txt`, content: `${i}` })), by, { rescue: true });
        if (params.breaks) throw new Error("it broke after");
        return { content: text("put") };
      }
      if (params.asks) return { content: text("{}"), details: { started: false, approval: "needed", next: "Nothing was reserved or started: tell the operator" } };
      if (params.answers) return { content: text("refused"), details: { code: "no" }, isError: true };
      throw new Error(`no recipe in ${join(library, "kitchen")}`);
    },
  });

  // Waits for the signal, then stops; or gives its result all the same.
  pi.registerTool({
    name: "pva_render_cut", label: "Fake render", description: "Waits.",
    parameters: { type: "object", required: ["film"], properties: { film: { type: "string" }, scene: { type: "string" }, shot: { type: "string" }, deaf: { type: "boolean" }, breaks: { type: "boolean" }, says: { type: "boolean" } } },
    async execute(_id: string, params: { deaf?: boolean; breaks?: boolean; says?: boolean }, signal: AbortSignal) {
      await new Promise<void>((resolve) => signal.addEventListener("abort", () => resolve(), { once: true }));
      if (params.breaks) throw new Error("the disk is full");
      if (params.says) return { content: text("❌ cancelled: nothing was kept"), details: { code: "cancelled" }, isError: true };
      if (!params.deaf) throw signal.reason;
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
    parameters: unitTool({ prompt: { type: "string" }, sceneId: { type: "string" } }, ["prompt"]),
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

  // Spreads each item over the unit, as pva_generate_images does.
  pi.registerTool({
    name: "pva_generate_images", label: "Fake images", description: "Spreads.",
    parameters: unitTool({ images: { type: "array", items: { type: "object", required: ["sceneId"], properties: { sceneId: { type: "string" } } } } }, ["images"]),
    async execute(_id: string, params: { images: Record<string, string>[] }) {
      const { images, ...unit } = params;
      for (const image of images) mkdirSync(join(library, "kitchen", "series", "basics", "episodes", ({ ...unit, ...image } as Record<string, string>).episode!, "drawn"), { recursive: true });
      return { content: text("drawn") };
    },
  });

  // Registered, and left out of the list: see LEFT_OUT.
  for (const name of ["pva_register_take", "pva_render_terminal"]) {
    pi.registerTool({ name, label: name, description: "Left out.", parameters: unitTool({}), async execute() { throw new Error("a person's run reached a tool that is left out"); } });
  }

  // Registered, and not a person's to run.
  pi.registerTool({
    name: "pva_claim_stage", label: "Fake claim", description: "Not listed.", parameters: unitTool({}),
    async execute() { throw new Error("a person's run reached a tool that is not on the list"); },
  });
}
