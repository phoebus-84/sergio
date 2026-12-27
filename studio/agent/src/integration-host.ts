// ---------------------------------------------------------------------------
// The studio's side of an integration (ADR-0074, step 1)
// ---------------------------------------------------------------------------
// An integration (integrations/<id>/) describes itself and never imports the
// studio. This module turns its description into Pi tools, so that it is
// registered, and served over MCP, exactly as a tool written here is, and
// builds what each call receives: the unit when the tool works in one, the
// services, the call's signal, onUpdate and id.
//
// The integration never sees the studio's words. For a tool that works in a
// unit, the unit's parameters are added to its schema here (WORKSPACE_PARAMS
// for `unit: true`, EPISODE_PARAMS for `unit: "budgeted"`), resolved here
// (workspaceOf: names are slugs, one unit and only one), and taken out of
// what the tool receives: it gets the unit's folder and label.
//
// The services are the studio's own modules, bound to the call: money is
// spend.ts's paidCall on the unit's ledger (the integration speaks in amounts,
// converted to the ledger's micros here), a path is guarded inside the unit
// by trust-guards' guard, on its real place, and read with its
// readCheckedFile, a key is read as config.ts reads it, by a name the
// integration declared, and a rented machine is runRented's, paid from the
// unit (rented-service.ts). Nothing is reimplemented here. A run that waits
// for the operator's approved cap is answered as the studio's own tools
// answer it (approvalAnswer), whatever the integration does with the error.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { join } from "node:path";
import { Type } from "typebox";
import {
  checkIntegration,
  type Integration, type IntegrationTool, type KeyService, type ModelService, type MoneyService, type ObjectSchema, type PathService, type FileService, type PriceRequest,
  type StudioServices, type ToolCall, type Unit, type UnitKind, type UnitServices, type UnitToolCall,
} from "@av/integration";
import { toMicros } from "@studio/contracts/src/budget.mjs";
import { withNameHeld } from "@studio/contracts/src/file-locks.mjs";
import type { Apart } from "./apart.js";
import { EPISODE_PARAMS, WORKSPACE_PARAMS, episodeOf, guardWorkspacePath, workspaceOf, type Workspace, type WorkspaceParams } from "./workspace-target.js";
import { paidCall, providerCost, type PaidPrice } from "./spend.js";
import { readCheckedFile } from "./trust-guards.js";
import { readEnv } from "./config.js";
import { approvalAnswer } from "./rented.js";
import { rentedService } from "./rented-service.js";
import { INTEGRATIONS } from "./integrations.generated.js";
import { fetchOwed } from "./paid-work.js";
import { runBy } from "./run-context.js";
import { keptElsewhere, putInUnit, withStaging } from "./unit-writes.js";
import { modelFor, unitOf } from "./model-choice.js";

/** The parameters the studio adds for each kind of unit, and which of them are required. */
const UNIT_PARAMS = new Map<UnitKind, { params: Record<string, unknown>; keys: string[]; required: string[] }>(
  ([[true, WORKSPACE_PARAMS], ["budgeted", EPISODE_PARAMS]] as const).map(([kind, params]) => [
    kind,
    // Required is read from TypeBox here, once: a plain JSON Schema's properties carry no TypeBox marks.
    { params, keys: Object.keys(params), required: Type.Object(params).required ?? [] },
  ]),
);
const unitParams = (kind: UnitKind) => UNIT_PARAMS.get(kind)!;

/** Where the library is, read at each call. */
export const libraryRootNow = (): string => process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");

/**
 * The keys an integration declared; any other name is refused. Read as
 * config.ts reads them: the environment first, then the studio's .env, but
 * the .env only for the names config.ts reads there (ENV_FILE_KEY_NAMES).
 * That list is not widened for a declared key: the gateway reads the same
 * file for the same names to say which keys the engine has (GET /api/keys),
 * and a key read from it under another name would be one it says nothing of.
 */
export function keyService(integration: Pick<Integration, "id" | "keys">): KeyService {
  const declared = new Set(integration.keys ?? []);
  return {
    async get(name: string): Promise<string> {
      if (!declared.has(name)) throw new Error(`${integration.id} did not declare the key ${name}: name it in its description's keys`);
      const env = (await readEnv()) as Record<string, string | undefined>;
      const value = env[name] ?? process.env[name];
      if (!value) throw new Error(`${name} env var not set`);
      return value;
    },
  };
}

/** An integration's price as the ledger reserves it, and as pva_estimate_cost says it. */
export function integrationPrice(request: PriceRequest): PaidPrice {
  const { capability, provider, model, estimate: { amount, currency } } = request;
  return { capability, provider, model, estimate: { estimate: { currency, micros: toMicros(amount) }, priced: true, profile: model } };
}

/** Money on the unit's ledger: paidCall, for the unit the call names and no other. */
export function moneyService(libraryRoot: string, workspace: () => Workspace, toolName: string): MoneyService {
  return {
    fetch: fetchOwed,
    async paid(request, perform) {
      const target = { libraryRoot, ...episodeOf(workspace(), toolName) };
      return paidCall(target, { ...integrationPrice(request), purpose: request.purpose, binding: request.binding }, async (spend) => {
        const out = await perform({ reserveId: spend.reserveId, sending: () => spend.sending(), refused: () => spend.refused() });
        return { value: out.value, cost: providerCost(out.cost), ...(out.providerRequestId ? { providerRequestId: out.providerRequestId } : {}) };
      });
    },
  };
}

/**
 * Paths inside the unit: the studio's guard, in its own words, on the path's
 * real place (#280). `inside` gives the place checked, not the path as asked;
 * `read` reads it with readCheckedFile, so a link swapped in after the check
 * is refused.
 */
export function pathService(libraryRoot: string, workspace: () => Workspace): PathService {
  const inside = async (relative: string): Promise<string> => {
    const guard = await guardWorkspacePath(libraryRoot, workspace(), relative);
    if (!guard.allowed || !guard.resolved) throw new Error(guard.reason ?? `Path rejected: ${relative}`);
    return guard.resolved;
  };
  return {
    inside,
    async read(relative: string): Promise<Buffer> {
      return readCheckedFile(workspace().dir, await inside(relative));
    },
  };
}

/** Files put in the unit as every tool's are: kept, placed and journaled, one step a call (ADR-0088). */
export function fileService(libraryRoot: string, workspace: () => Workspace): FileService {
  const by = runBy();
  return {
    async put(files) {
      const inside = pathService(libraryRoot, workspace).inside;
      const outputs = [];
      try {
        for (const file of files) outputs.push({ ...file, path: await inside(file.path) });
      } catch (error) {
        throw await keptElsewhere(workspace().dir, files, by, error);
      }
      await putInUnit(libraryRoot, workspace().dir, outputs, { by });
    },
    async alone(relative, work) {
      const at = await pathService(libraryRoot, workspace).inside(relative);
      return withNameHeld(libraryRoot, at, work, () => new Error(`${relative} is being made by another call: wait for it, or pick another name`));
    },
    making: (work) => withStaging(workspace().dir, work),
  };
}

/** How a tool's model was chosen, for its record: the tool is that model's (ADR-0096). */
export function modelService(libraryRoot: string, workspace: () => Workspace, tool: Pick<IntegrationTool, "name" | "modelRoles">): ModelService {
  return {
    own(when, model) {
      const ask = tool.modelRoles?.asks[when];
      if (!ask) throw new Error(`${tool.name} does not say that it asks a model "${when}": its modelRoles say ${Object.keys(tool.modelRoles?.asks ?? {}).join(", ") || "nothing"}`);
      return { ...modelFor(libraryRoot, { role: ask.role, unit: unitOf(workspace()), own: { tool: tool.name, model } }).binding };
    },
  };
}

/** A tool's schema as the harness sees it: for a unit tool, the unit's parameters first, then its own. */
export function publishedSchema(tool: IntegrationTool): ObjectSchema {
  if (!tool.unit) return tool.parameters;
  const unit = unitParams(tool.unit);
  const { type: _type, properties, required, ...options } = tool.parameters;
  const schema = Type.Object({ ...unit.params, ...properties } as never, options as never) as unknown as ObjectSchema;
  const all = [...unit.required, ...(required ?? [])];
  if (all.length > 0) schema.required = all;
  else delete schema.required;
  return schema;
}

/** What one call of a tool receives; built anew for every call. */
export function callFor(
  integration: Pick<Integration, "id" | "keys">,
  tool: IntegrationTool,
  params: Record<string, unknown>,
  call: { toolCallId: string; signal: AbortSignal | undefined; onUpdate: ((update: unknown) => void) | undefined },
  libraryRoot: string,
): { params: Record<string, unknown>; call: ToolCall | UnitToolCall } {
  const services: StudioServices = { keys: keyService(integration) };
  const base: ToolCall = { toolCallId: call.toolCallId, signal: call.signal, onUpdate: call.onUpdate, services };
  if (!tool.unit) return { params, call: base };
  const unitKeys = unitParams(tool.unit).keys;
  const own: Record<string, unknown> = {};
  const names: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(params ?? {})) (unitKeys.includes(key) ? names : own)[key] = value;
  let ws: Workspace | undefined;
  let unit: Unit | undefined;
  // Resolved when the tool first reads it (its unit, or a service of the unit), so that a unit that cannot be named fails inside the tool, as before.
  // Only from the parameters of its kind: a unit with a budget is never resolved to a source.
  const workspace = (): Workspace => (ws ??= workspaceOf(libraryRoot, names as unknown as WorkspaceParams));
  const unitServices: UnitServices = {
    ...services, money: moneyService(libraryRoot, workspace, tool.name), paths: pathService(libraryRoot, workspace), files: fileService(libraryRoot, workspace),
    rented: rentedService(libraryRoot, workspace, call.signal ? { signal: call.signal } : {}),
    models: modelService(libraryRoot, workspace, tool),
  };
  base.services = unitServices;
  const withUnit = Object.defineProperty(base, "unit", {
    enumerable: true,
    get(): Unit {
      if (!unit) {
        const { dir, label } = workspace();
        unit = { dir, label };
      }
      return unit;
    },
  }) as UnitToolCall;
  return { params: own, call: withUnit };
}

/**
 * Register every integration's tools with Pi. A description that is not valid,
 * a unit tool whose parameters name the unit's own, or a tool name claimed
 * twice (by two integrations, or by an integration and a tool written here:
 * `taken`) stops the extension from loading: nothing is registered half.
 */
export function registerIntegrations(
  pi: ExtensionAPI,
  integrations: readonly unknown[] = INTEGRATIONS,
  options: { taken?: ReadonlySet<string>; libraryRoot?: () => string } = {},
): void {
  const problems: string[] = [];
  const claimed = new Map<string, string>();
  for (const integration of integrations) {
    const found = checkIntegration(integration);
    problems.push(...found);
    if (found.length > 0) continue;
    const { id, tools } = integration as Integration;
    for (const tool of tools) {
      const other = claimed.get(tool.name) ?? (options.taken?.has(tool.name) ? "a tool of studio/agent" : undefined);
      if (other !== undefined) problems.push(`${tool.name} is claimed by ${other} and ${id}`);
      claimed.set(tool.name, id);
      if (tool.unit) {
        const clash = unitParams(tool.unit).keys.filter((key) => key in tool.parameters.properties);
        if (clash.length > 0) problems.push(`${id}: ${tool.name} works in a unit, so its parameters may not name ${clash.join(", ")}: the studio adds them`);
      }
    }
  }
  if (problems.length > 0) throw new Error(`integrations not registered:\n${problems.map((p) => `- ${p}`).join("\n")}`);

  const libraryRoot = options.libraryRoot ?? libraryRootNow;
  for (const integration of integrations as readonly Integration[]) {
    for (const tool of integration.tools) {
      pi.registerTool({
        name: tool.name,
        label: tool.label,
        description: tool.description,
        parameters: publishedSchema(tool) as never,
        ...(tool.apart ? { apart: { ...tool.apart, ...(integration.keys ? { keys: integration.keys } : {}) } satisfies Apart } : {}),
        execute: (toolCallId, params, signal, onUpdate) => {
          const made = callFor(integration, tool, params as Record<string, unknown>, { toolCallId, signal, onUpdate: onUpdate as ((update: unknown) => void) | undefined }, libraryRoot());
          // a rented run that waits for the operator's approved cap: the estimate and the cap to ask for, not a failure
          return tool.execute(made.params, made.call as UnitToolCall).catch((e: unknown) => {
            const waiting = approvalAnswer(e);
            if (waiting) return waiting;
            throw e;
          }) as never;
        },
      });
    }
  }
}

/**
 * Pi's API as the tools written here see it, noting each name they register,
 * so that an integration cannot take one: Pi would keep one of the two in
 * silence, and the MCP server would refuse to start.
 */
export function noteToolNames(pi: ExtensionAPI, names: Set<string>): ExtensionAPI {
  return new Proxy(pi, {
    get(target, key, receiver) {
      if (key === "registerTool") {
        return (tool: { name: string }) => {
          names.add(tool.name);
          return (target.registerTool as (tool: unknown) => unknown)(tool);
        };
      }
      const value = Reflect.get(target, key, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
