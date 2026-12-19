// ---------------------------------------------------------------------------
// What an integration is, and what the studio hands it (ADR-0074)
// ---------------------------------------------------------------------------
// An integration lives in its own folder (integrations/<id>/) and exports one
// description: its id, its version, the keys it reads and the tools it adds.
// It never imports the studio. What it needs of the studio (the unit it works
// in, money on the unit's ledger, paths inside the unit, the keys it declared;
// later rented machines and results with their receipts) it is handed with
// each call: `execute(params, call)`.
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

/** An amount of money as a provider says it: `{ amount: 0.1, currency: "USD" }`. The studio does the ledger's arithmetic. */
export interface Amount {
  amount: number;
  currency: string;
}

/** What a paid call is, for the unit's ledger: what it is held against the budget at, and what it is for. */
export interface PaidRequest {
  /** What is bought: "video.generate". */
  capability: string;
  /** Who is paid: "fal". */
  provider: string;
  /** The model or profile called; the ledger names the call by it. */
  model: string;
  /** What the call is for, in a few words: "clip shot-2". */
  purpose: string;
  /** What it is expected to cost: reserved on the unit's budget before the request leaves, and refused over it. */
  estimate: Amount;
}

/** How far a paid call got: said by the integration while it performs it. */
export interface Spend {
  /** The request is about to leave: from here a failure may have been billed, and is settled at the estimate. */
  sending(): void;
  /** The provider answered with a refusal and did no work: the reservation is released. */
  refused(): void;
}

/** What a paid call brings back: its value and, when the provider said it, what it charged. */
export interface PaidOutcome<T> {
  value: T;
  /** What the provider reports it charged; without one, the estimate is what is settled. */
  cost?: Amount | null;
  providerRequestId?: string;
}

/** Money on the ledger of the call's unit: an integration cannot name another's. */
export interface MoneyService {
  /**
   * Reserve `request.estimate` on the unit's budget, perform, settle at the cost
   * reported (or the estimate). Over the budget it throws, saying so, and
   * `perform` is never called.
   */
  paid<T>(request: PaidRequest, perform: (spend: Spend) => Promise<PaidOutcome<T>>): Promise<T>;
}

/**
 * Paths inside the call's unit. A path is decided on where it really is: one
 * whose text stays in the unit but that goes through a symbolic link leading
 * out of it is refused, as one that climbs out with `..` is.
 */
export interface PathService {
  /**
   * The absolute path of `relative` inside the unit, at its real place (every
   * symbolic link below the unit's folder resolved, under `unit.dir` as
   * given): read and write this one. Throws the studio's reason when it
   * leaves the unit.
   */
  inside(relative: string): Promise<string>;
  /**
   * The bytes of the file at `relative` inside the unit, read so that what is
   * read is what was checked: a link swapped in after the check is refused.
   * The way to read a file the tool sends out (to a provider, a model).
   */
  read(relative: string): Promise<Buffer>;
}

/**
 * The keys the integration declared (`Integration.keys`), by name. The studio
 * reads a key from its environment; it reads the studio's `.env` too only for
 * the keys it already reads there for its own tools (the contracts'
 * ENV_FILE_KEY_NAMES: fal's, the archives', World Labs'), because the gateway
 * reads the same file for the same names to say which keys the engine has.
 * Any other declared key must be in the environment.
 */
export interface KeyService {
  /** The value of a declared key; throws when the name was not declared, or the key is not set where it is read. */
  get(name: string): Promise<string>;
}

/** What the studio does for any call of an integration's tools. */
export interface StudioServices {
  keys: KeyService;
}

/** What it does, besides, for a call in a unit: money on its ledger, and paths inside it. */
export interface UnitServices extends StudioServices {
  money: MoneyService;
  paths: PathService;
}

/** One call of a tool, built for that call: never kept from one call to the next. */
export interface ToolCall {
  toolCallId: string;
  signal: AbortSignal | undefined;
  /** Sends a partial result while the tool works (Pi's onUpdate; MCP progress). */
  onUpdate: ((update: unknown) => void) | undefined;
  services: StudioServices;
}

/**
 * A call of a tool that works in a unit. `unit` is resolved when it is first
 * read (and so is the unit of `services.money` and `services.paths`), and
 * throws there, saying what is wrong, when the parameters name no unit, or
 * two, or a name is not a slug.
 */
export interface UnitToolCall extends ToolCall {
  readonly unit: Unit;
  services: UnitServices;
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

/**
 * Which units a tool works in. `true`: any unit the studio has, a source among
 * them. `"budgeted"`: only a unit with a budget, named by the parameters the
 * studio's paid tools have always taken. The studio adds the parameters, never
 * the tool.
 */
export type UnitKind = true | "budgeted";
export const UNIT_KINDS: readonly UnitKind[] = [true, "budgeted"];

/** A tool that works in a unit: the studio adds the unit's parameters and hands it `call.unit`. */
export interface UnitTool<P = any> extends ToolBase {
  unit: UnitKind;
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
  /** The keys its tools read, by name (FAL_KEY); `call.services.keys` refuses any other. */
  keys?: readonly string[];
  tools: readonly IntegrationTool[];
}

// ── The check ───────────────────────────────────────────────────────────────

const ID = /^[a-z0-9][a-z0-9-]*$/;
const SEMVER = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;
const TOOL_NAME = /^pva_[a-z0-9_]+$/;
const KEY_NAME = /^[A-Z][A-Z0-9_]*$/;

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
  if (value.keys !== undefined) {
    if (!Array.isArray(value.keys)) problems.push(`${where}: keys must be a list of names`);
    else for (const key of value.keys) if (typeof key !== "string" || !KEY_NAME.test(key)) problems.push(`${where}: a key is named in upper case letters, digits and _ (FAL_KEY), not ${JSON.stringify(key)}`);
  }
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
    if (tool.unit !== undefined && tool.unit !== false && !UNIT_KINDS.includes(tool.unit as UnitKind)) problems.push(`${at}: unit must be true, "budgeted" or false`);
  });
  return problems;
}

/** A description, checked: throws with every problem when it is not valid. */
export function defineIntegration<T extends Integration>(integration: T): T {
  const problems = checkIntegration(integration);
  if (problems.length > 0) throw new Error(`invalid integration:\n${problems.map((p) => `- ${p}`).join("\n")}`);
  return integration;
}
