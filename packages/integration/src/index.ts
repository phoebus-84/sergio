// ---------------------------------------------------------------------------
// What an integration is, and what the studio hands it (ADR-0074)
// ---------------------------------------------------------------------------
// An integration lives in its own folder (integrations/<id>/) and exports one
// description: its id, its version and the tools it adds. It never imports
// the studio. What it needs of the studio (the unit it works in, and later
// money, rented machines, results with their receipts, keys by name) it is
// handed with each call: `execute(params, call)`.
//
// This package is the studio's side of that contract. It names none of the
// studio's things: a tool that works in one of the studio's units says so
// (`unit: true`); the studio adds the parameters that name
// one to the tool's schema, resolves them, and hands the tool only the unit's
// folder and label. It imports nothing of the studio and nothing of the
// harness: studio/agent implements the services and turns a description into
// the harness's tools.
//
// Step 1 of ADR-0074: the interface is written from the integrations moved
// onto it and may change freely until the third is done.
// ---------------------------------------------------------------------------

// ── What a call receives ────────────────────────────────────────────────────

/** Where a tool reads and writes: a folder the studio guards, and its name for a person. */
export interface Unit {
  dir: string;
  label: string;
}

/**
 * What the studio does for an integration. Empty in this first version: the
 * one thing the moved integration needs, its unit, comes with the call. It
 * grows with the integrations that move (money, rented machines, results with
 * their receipts, keys by name).
 */
export interface StudioServices {}

/** One call of a tool, built for that call: never kept from one call to the next. */
export interface ToolCall {
  toolCallId: string;
  signal: AbortSignal | undefined;
  /** Sends a partial result while the tool works (Pi's onUpdate; MCP progress). */
  onUpdate: ((update: unknown) => void) | undefined;
  services: StudioServices;
}

/**
 * A call of a tool that declared `unit: true`. `unit` is resolved when it is
 * first read, and throws there, saying what is wrong, when the parameters name
 * no unit, or two, or a name is not a slug.
 */
export interface UnitToolCall extends ToolCall {
  readonly unit: Unit;
}

// ── A tool ──────────────────────────────────────────────────────────────────

/** A tool's parameters: a JSON Schema object (a TypeBox `Type.Object` is one). */
export interface ObjectSchema {
  type: "object";
  properties: Record<string, unknown>;
  required?: string[];
}

export type ToolContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };

/**
 * What a tool returns: the work done, or an answer that is neither the work
 * nor a failure (an approval that is needed, a question, with what the agent
 * needs in `details`). A failure is thrown. `isError` is how the tools written
 * before this interface say a failure, and stays only so that they can move
 * here unchanged; a new tool does not set it.
 */
export interface ToolResult {
  content: ToolContent[];
  details: unknown;
  isError?: boolean;
}

interface ToolBase {
  /** The name the agent calls it by: `pva_<what>`. */
  name: string;
  label: string;
  description: string;
  /** Its own parameters; for a unit tool, without those that name the unit, which the studio adds. */
  parameters: ObjectSchema;
}

/** A tool that works in a unit: the studio adds the unit's parameters and hands it `call.unit`. */
export interface UnitTool<P = any> extends ToolBase {
  unit: true;
  execute(params: P, call: UnitToolCall): Promise<ToolResult>;
}

/** A tool that works in no unit. */
export interface PlainTool<P = any> extends ToolBase {
  unit?: false;
  execute(params: P, call: ToolCall): Promise<ToolResult>;
}

export type IntegrationTool<P = any> = UnitTool<P> | PlainTool<P>;

/** What an integration says of itself. */
export interface Integration {
  /** Its folder's name: integrations/<id>/, npm name @integration/<id>. */
  id: string;
  /** Semantic version, the one in its package.json. */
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
    if (tool.unit !== undefined && typeof tool.unit !== "boolean") problems.push(`${at}: unit must be true or false`);
  });
  return problems;
}

/** A description, checked: throws with every problem when it is not valid. */
export function defineIntegration<T extends Integration>(integration: T): T {
  const problems = checkIntegration(integration);
  if (problems.length > 0) throw new Error(`invalid integration:\n${problems.map((p) => `- ${p}`).join("\n")}`);
  return integration;
}
