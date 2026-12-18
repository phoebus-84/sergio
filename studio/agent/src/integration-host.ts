// ---------------------------------------------------------------------------
// The studio's side of an integration (ADR-0074, step 1)
// ---------------------------------------------------------------------------
// An integration (integrations/<id>/) describes itself and never imports the
// studio. This module hands it the studio's services and turns its
// description into Pi tools, so that it is registered, and served over MCP,
// exactly as a tool written here is. Each service is a thin face over the
// module that already keeps the promise: it does not do the work again.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { checkIntegration, type Integration, type StudioServices } from "@av/integration";
import { workspaceOf } from "./workspace-target.js";
import { INTEGRATIONS } from "./integrations.generated.js";

/** The services every call of an integration's tool receives, for one library. */
export function studioServices(libraryRoot: string): StudioServices {
  return {
    unit: {
      of: (params) => workspaceOf(libraryRoot, params),
    },
  };
}

/**
 * Register every integration's tools with Pi. A description that is not valid,
 * or a tool name two integrations claim, stops the extension from loading:
 * nothing is registered half.
 */
export function registerIntegrations(
  pi: ExtensionAPI,
  integrations: readonly unknown[] = INTEGRATIONS,
  services: StudioServices = studioServices(process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library")),
): void {
  const problems: string[] = [];
  const claimed = new Map<string, string>();
  for (const integration of integrations) {
    const found = checkIntegration(integration);
    problems.push(...found);
    if (found.length > 0) continue;
    for (const tool of (integration as Integration).tools) {
      const other = claimed.get(tool.name);
      if (other !== undefined) problems.push(`${tool.name} is claimed by ${other} and ${(integration as Integration).id}`);
      claimed.set(tool.name, (integration as Integration).id);
    }
  }
  if (problems.length > 0) throw new Error(`integrations not registered:\n${problems.map((p) => `- ${p}`).join("\n")}`);

  for (const integration of integrations as readonly Integration[]) {
    for (const tool of integration.tools) {
      pi.registerTool({
        name: tool.name,
        label: tool.label,
        description: tool.description,
        parameters: tool.parameters as never,
        execute: (toolCallId, params, signal, onUpdate) =>
          tool.execute(params, services, { toolCallId, signal, onUpdate: onUpdate as ((update: unknown) => void) | undefined }) as never,
      });
    }
  }
}
