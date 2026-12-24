// A read-only tool, under a name the allowlist has, that never ends: see hanging-gateway.ts.
import { noteKeys } from "./note-keys.js";

export default function (pi: { registerTool(tool: unknown): void; on(event: string, handler: () => void): void }): void {
  pi.registerTool({
    name: "pva_voices", label: "Hangs", description: "Never ends.", parameters: { type: "object", properties: {} },
    execute: () => {
      noteKeys("tool");
      return new Promise(() => {});
    },
  });
}
