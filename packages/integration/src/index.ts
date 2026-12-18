// ---------------------------------------------------------------------------
// What an integration is, and what the studio hands it (ADR-0074)
// ---------------------------------------------------------------------------
// An integration lives in its own folder (integrations/<id>/) and exports one
// description: its id, its version and the tools it adds. It never imports
// the studio. What it needs of the studio (the unit it works in, and later
// money, rented machines, results with their receipts, keys by name) it is
// handed as an argument of each call: `execute(params, services, call)`.
//
// This package is the studio's side of that contract, and so it is the one
// package that names the studio's unit (a channel, an episode, a source). It
// imports nothing of the studio and nothing of the harness: studio/agent
// implements the services and turns a description into the harness's tools.
//
// Step 1 of ADR-0074: the interface is written from the integrations moved
// onto it and may change freely until the third is done. The services hold
// only what those integrations use.
// ---------------------------------------------------------------------------

import { Type } from "typebox";

// ── The unit ────────────────────────────────────────────────────────────────

/**
 * The parameters that name the unit a tool works in: an episode (series and
 * episode), a channel source, or a film's scene or shot. Spread them into a
 * tool's parameters; `services.unit.of(params)` resolves them.
 */
export const UNIT_PARAMS = {
  channel: Type.String({ description: "Channel slug; or a film's slug" }),
  series: Type.Optional(Type.String({ description: "Series slug, with episode; in a film, the scene, or _ for the film itself" })),
  episode: Type.Optional(Type.String({ description: "Episode slug, with series; in a film, the shot, or _ for the scene itself" })),
  source: Type.Optional(Type.String({ description: "Instead of series and episode: a channel source's name (library/<channel>/sources/<name>)" })),
};

export interface UnitParams {
  channel: string;
  series?: string;
  episode?: string;
  source?: string;
}

/** A unit: where a tool reads and writes. `dir` is its folder; `label` names it to a person. */
export type Unit =
  | { kind: "episode"; dir: string; label: string; channel: string; series: string; episode: string }
  | { kind: "source"; dir: string; label: string; channel: string; source: string };

// ── The services ────────────────────────────────────────────────────────────

/** What the studio hands every call of an integration's tool. */
export interface StudioServices {
  /** The unit a tool works in. */
  unit: {
    /**
     * The unit the parameters name. Throws, saying what is wrong, when a name
     * is not a slug, when they name no unit or two, or when a source does not
     * exist.
     */
    of(params: UnitParams): Unit;
  };
}

// ── A tool ──────────────────────────────────────────────────────────────────

/** A tool's parameters: a JSON Schema object (a TypeBox `Type.Object` is one). */
export interface ObjectSchema {
  type: "object";
  properties: Record<string, unknown>;
}

/** One call, as the harness makes it. */
export interface ToolCall {
  toolCallId: string;
  signal?: AbortSignal | undefined;
  onUpdate?: ((update: unknown) => void) | undefined;
}

export type ToolContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

/**
 * What a tool returns. A failure is thrown. `isError` is how the tools
 * written before this interface say a failure, and stays only so that they
 * can move here unchanged; a new tool does not set it.
 */
export interface ToolResult {
  content: ToolContent[];
  details: unknown;
  isError?: boolean;
}

export interface IntegrationTool<P = any> {
  /** The name the agent calls it by: `pva_<what>`. */
  name: string;
  label: string;
  description: string;
  parameters: ObjectSchema;
  execute(params: P, services: StudioServices, call: ToolCall): Promise<ToolResult>;
}

/** What an integration says of itself. */
export interface Integration {
  /** Its folder's name: integrations/<id>/, npm name @integration/<id>. */
  id: string;
  /** Semantic version. */
  version: string;
  tools: readonly IntegrationTool[];
}

// ── The check ───────────────────────────────────────────────────────────────

const ID = /^[a-z0-9][a-z0-9-]*$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const TOOL_NAME = /^pva_[a-z0-9_]+$/;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const isText = (value: unknown): value is string => typeof value === "string" && value.trim().length > 0;

/** What is wrong with a description; empty when nothing is. */
export function checkIntegration(value: unknown): string[] {
  if (!isObject(value)) return ["an integration is an object with id, version and tools"];
  const problems: string[] = [];
  const id = typeof value.id === "string" ? value.id : undefined;
  const where = id ?? "the integration";
  if (id === undefined || !ID.test(id)) problems.push(`${where}: id must be a slug (lower case letters, digits, -), not ${JSON.stringify(value.id)}`);
  if (typeof value.version !== "string" || !SEMVER.test(value.version)) problems.push(`${where}: version must be semver (1.2.3), not ${JSON.stringify(value.version)}`);
  if (!Array.isArray(value.tools)) {
    problems.push(`${where}: tools must be a list`);
    return problems;
  }
  const seen = new Set<string>();
  value.tools.forEach((tool: unknown, index: number) => {
    if (!isObject(tool)) {
      problems.push(`${where}: tool ${index} is not an object`);
      return;
    }
    const name = typeof tool.name === "string" ? tool.name : undefined;
    const at = `${where}: ${name ?? `tool ${index}`}`;
    if (name === undefined || !TOOL_NAME.test(name)) problems.push(`${at}: name must be pva_ and lower case letters, digits, _`);
    else if (seen.has(name)) problems.push(`${at}: name used twice`);
    else seen.add(name);
    if (!isText(tool.label)) problems.push(`${at}: label is missing`);
    if (!isText(tool.description)) problems.push(`${at}: description is missing`);
    const schema = tool.parameters;
    if (!isObject(schema) || schema.type !== "object" || !isObject(schema.properties)) {
      problems.push(`${at}: parameters must be a JSON Schema object (type "object", with properties)`);
    }
    if (typeof tool.execute !== "function") problems.push(`${at}: execute must be a function`);
  });
  return problems;
}

/** A description, checked: throws with every problem when it is not valid. */
export function defineIntegration<T extends Integration>(integration: T): T {
  const problems = checkIntegration(integration);
  if (problems.length > 0) throw new Error(`invalid integration:\n${problems.map((p) => `- ${p}`).join("\n")}`);
  return integration;
}
