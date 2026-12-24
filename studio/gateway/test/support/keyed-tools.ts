// The fake tools, for the tests of a request's key (ADR-0103), with three
// changes: the picture is of the scene it names, as the real one's, and waits
// to be stopped when asked to; and a person may probe a file.
import fakeTools from "./fake-tools.js";
import { paidCall } from "@studio/agent/src/spend.ts";

const text = (value: string) => [{ type: "text", text: value }];
const UNIT = { channel: { type: "string" }, series: { type: "string" }, episode: { type: "string" } };

export default function (pi: Parameters<typeof fakeTools>[0]): void {
  const mine = new Set(["pva_generate_image", "pva_probe_media"]);
  fakeTools({ on: (event, handler) => pi.on(event, handler), registerTool: (tool) => { if (!mine.has((tool as { name: string }).name)) pi.registerTool(tool); } });
  pi.registerTool({
    name: "pva_generate_image", label: "Fake image", description: "Spends.",
    parameters: { type: "object", required: ["channel", "series", "episode", "prompt"], properties: { ...UNIT, prompt: { type: "string" }, sceneId: { type: "string" }, holds: { type: "boolean" } } },
    async execute(_id: string, params: { channel: string; series: string; episode: string; holds?: boolean }, signal: AbortSignal) {
      await paidCall({ libraryRoot: process.env.AVG_LIBRARY_ROOT!, ...params }, {
        capability: "image.generate", provider: "fake", model: "fake", purpose: "image s1",
        estimate: { estimate: { currency: "USD", micros: 5_000 }, priced: true, profile: "fake@v1" },
      }, async (spend) => {
        spend.sending();
        if (params.holds) await new Promise<void>((resolve) => { signal.addEventListener("abort", () => resolve(), { once: true }); });
        return { value: null, cost: { currency: "USD", micros: 4_000 } };
      });
      return { content: text("drawn") };
    },
  });
  let probed = 0;
  pi.registerTool({
    name: "pva_probe_media", label: "Fake probe", description: "Reads.",
    parameters: { type: "object", required: ["channel", "series", "episode", "assetPath"], properties: { ...UNIT, assetPath: { type: "string" } } },
    async execute() { return { content: text(`probed ${(probed += 1)}`) }; },
  });
}
