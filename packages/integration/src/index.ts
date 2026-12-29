// ---------------------------------------------------------------------------
// What an integration is, and what the studio hands it (ADR-0074)
// ---------------------------------------------------------------------------
// An integration lives in its own folder (integrations/<id>/) and exports one
// description: its id, its version, the keys it reads and the tools it adds.
// It never imports the studio. What it needs of the studio (the unit it works
// in, money on the unit's ledger, paths inside the unit, the keys it declared,
// rented machines paid from the unit; later results with their receipts) it
// is handed with each call: `execute(params, call)`.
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

import type { Writable } from "node:stream";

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
  /** What `services.models.own` said of the model: the line that closes the spend says it, whether the call worked or not. */
  binding?: Readonly<Record<string, unknown>>;
  /** What it is expected to cost: reserved on the unit's budget before the request leaves, and refused over it. */
  estimate: Amount;
}

/** A paid call and its price, before anyone says what it is for. */
export type PriceRequest = Omit<PaidRequest, "purpose" | "binding">;

/** How far a paid call got: said by the integration while it performs it. */
export interface Spend {
  /** The spend's id on the ledger: what the call makes names it in its record. */
  readonly reserveId: string;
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
  /**
   * The bytes of a file a paid call answered with by its address. Whatever
   * fails after it, the studio keeps them, or says where they still are: so
   * what was paid for is fetched by this, not by `fetch`. Throws `HTTP <status>`
   * when the address does not give it.
   */
  fetch(address: string, signal?: AbortSignal): Promise<Buffer>;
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

/** A file a tool made, for the studio to put in the unit. */
export interface MadeFile {
  /** Where, relative to the unit. */
  path: string;
  /** What it holds; or `temporary`, not both. */
  content?: Uint8Array | string;
  /** A file already on disk, moved into place: one made in the folder `making` gives. */
  temporary?: string;
}

/**
 * How a tool's files get in the unit: never by writing them there itself. The
 * studio keeps what each replaces and says each in the unit's history, the
 * files of one call as one step, so that they are put back as one.
 */
export interface FileService {
  /** Put files in the unit, all decided before any is written: a file, and the record beside it, are given together. Refused as `paths.inside` refuses. */
  put(files: readonly MadeFile[]): Promise<void>;
  /**
   * Do `work` while no other call makes what goes at `relative`, in any process of the machine: a second one at once is refused, saying so, and never waits.
   * Taken before anything is paid for a name, so that two calls do not pay for one file. It is no lock on the file: whether something is there already is `work`'s to look at.
   */
  alone<T>(relative: string, work: () => Promise<T>): Promise<T>;
  /** Do `work` with a folder for what a program writes itself, on the unit's file system, seen by nobody and removed after, whatever came of the work. */
  making<T>(work: (folder: string) => Promise<T>): Promise<T>;
}

/**
 * The keys the integration declared (`Integration.keys`), by name. The studio
 * reads a key from its environment; it reads the studio's `.env` too only for
 * the keys it already reads there for its own tools (the contracts'
 * ENV_FILE_KEY_NAMES), because the gateway
 * reads the same file for the same names to say which keys the engine has.
 * Any other declared key must be in the environment.
 */
export interface KeyService {
  /** The value of a declared key; throws when the name was not declared, or the key is not set where it is read. */
  get(name: string): Promise<string>;
}

// ── A rented machine ────────────────────────────────────────────────────────
// A machine of the studio's machines file, rented for one run and deleted
// after it. The tool passes the cap the operator approved, as its call
// carried it: in step 1 that is trusted, as an integration is this
// repository's code (ADR-0074; step 2 must take it from the operator, not
// from the integration). Whatever the caller passes, the studio reserves the
// cap within the unit's budget before the machine starts, stops the machine
// once the cap is spent, deletes it whatever happens (an error, a cancel),
// and settles what it really cost. The integration says what the work is and
// is handed the machine to do it on.

/** A rented machine of the machines file, as an integration may know it. */
export interface RentedMachineInfo {
  name: string;
  /** Who rents it out: "runpod", "aws". */
  provider: string;
  /** The roles the machines file gives it ("heavy-gpu", "comfyui"…). */
  roles: string[];
  /** The most an hour of it may cost, in USD. */
  maxPerHour: number;
}

/** A run's work, for its estimate: the studio estimates from its measured runs of `job`, else from `assumed`. */
export interface RentedWork {
  /** The rented machine of the machines file. */
  machine: string;
  /** What is measured: runs of one job on one machine estimate the next. */
  job: string;
  /** How many units of work (seconds of speech, frames): what the estimate counts. */
  units: number;
  /** The integration's first guess, until the studio has measured a run of this job. */
  assumed: { startSeconds: number; secondsPerUnit: number; overheadSeconds?: number };
  /** What the machine will start from, when known: starts measured from it are preferred. */
  image?: string;
}

/** What a run should take and cost, at the machine's cap per hour. */
export interface RentedEstimate {
  machine: string;
  job: string;
  units: number;
  startSeconds: number;
  overheadSeconds: number;
  workSeconds: number;
  seconds: number;
  /** The machine's cap: the most an hour can cost, in USD. */
  pricePerHour: number;
  /** USD, at the cap. */
  usd: number;
  /** "measured": from the studio's earlier runs; "assumed": the integration's guess. */
  basis: "measured" | "assumed";
}

/** A run on a rented machine: its work, and what the studio needs to run it. */
export interface RentedRequest extends RentedWork {
  /** What a unit is, for messages: "s of speech". */
  unitName?: string;
  /**
   * The cap in USD the operator approved, as the call carried it: pass the
   * call's own `approvedUsd`, never a number of the integration's. In step 1
   * the studio trusts what is passed (ADR-0074). Without it, or under the
   * estimate and the machine's stop, nothing is reserved or started: `run`
   * throws an error whose `code` is RENTED_APPROVAL_NEEDED and whose
   * `answer` says the estimate and the cap to ask for. Let it through: the
   * studio answers it to the agent.
   */
  approvedUsd?: number;
  /** The recipe its prepared image would have, and what makes one image differ from another. */
  recipe?: string;
  fingerprint?: string;
  owner?: string;
  onLog?: (line: string) => void;
}

/** What `run` throws when the call carries no approved cap, or one under the estimate: nothing was reserved or started. */
export const RENTED_APPROVAL_NEEDED = "approval-needed";

/** The machine's lease, as the work may know it. */
export interface RentedLease {
  id: string;
  /** The machine type the provider gave. */
  type: string;
  region?: string;
  /** What an hour of it costs, in USD. */
  pricePerHour: number;
}

/** What the work runs on: commands on the machine, its lease, and `ready()` once it is prepared (for the measurements). */
export interface RentedSession {
  lease: RentedLease;
  /** Aborted when the work must stop: the call's cancel, the cap spent, the process closing. */
  signal: AbortSignal;
  /** The ledger the run is paid from, as a person reads it: the unit's name, or "library". */
  ledger: string;
  /** Runs a shell command on the machine; stdout is collected unless `stdout` is given. */
  exec(command: string, input?: {
    stdin?: string | Buffer;
    stdout?: Writable;
    onStderrLine?: (line: string) => void;
    signal?: AbortSignal;
  }): Promise<{ code: number; stdout: string; stderr: string }>;
  /** Says the machine is prepared and the work begins: what the next estimate's start is measured to. */
  ready(): void;
}

/** What a run on a rented machine was: its result, the machine, what it cost and where it was recorded. */
export interface RentedOutcome<T> {
  result: T;
  machine: string;
  provider: string;
  type: string;
  region?: string;
  lease: string;
  seconds: number;
  pricePerHour: number;
  /** USD, as the provider charged. */
  cost: number;
  estimate: RentedEstimate;
  startSeconds?: number;
  /** The ledger the cost was recorded in. */
  ledger: string;
  /** What the run was allowed to cost, and so how long it could last. */
  ceiling: { usd: number; seconds: number };
}

/** Rented machines, paid from the call's unit (or, for a unit with no budget of its own, the library's ledger). */
export interface RentedService {
  /** The rented machine of that name; throws when the machines file has none, or it is not rented. */
  machine(name: string): Promise<RentedMachineInfo>;
  /** What the work should take and cost. Starts nothing. */
  estimate(work: RentedWork): Promise<RentedEstimate>;
  /** One line for a tool's progress and answer: the estimate, and the cap to approve. */
  describe(estimate: RentedEstimate, unitName?: string): string;
  /**
   * Runs `work` on the machine, rented for it: `approvedUsd` held to at
   * least the estimate and the stop (its source is the caller's, see
   * RentedRequest), the cap reserved within the budget, the machine stopped
   * once the cap is spent and deleted after, its real cost settled. The estimate is the studio's, made again here from
   * `request`. A failure of the work is thrown, with what the machine cost.
   */
  run<T>(request: RentedRequest, work: (session: RentedSession) => Promise<T>): Promise<RentedOutcome<T>>;
}

/** What the studio does for any call of an integration's tools. */
export interface StudioServices {
  keys: KeyService;
}

/**
 * What a tool's own record says of the model it used, in the studio's terms:
 * which kind of work was asked for, the model, and that the tool is that
 * model's. Kept beside what was made, as it is given.
 */
export interface ModelService {
  /**
   * `when` is one of the tool's `modelRoles`. `model` is the provider and the
   * name its declaration has, `<provider>:<name>`. Throws on a time the tool
   * does not say it asks, and on a model nobody declares or that does other work.
   */
  own(when: string, model: string): Readonly<Record<string, unknown>>;
}

/** What it does, besides, for a call in a unit: money on its ledger, paths inside it, files put in it, rented machines paid from it, and the record of a model. */
export interface UnitServices extends StudioServices {
  money: MoneyService;
  paths: PathService;
  files: FileService;
  rented: RentedService;
  models: ModelService;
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

/** The kinds of work a tool asks a model for, in the names whoever hosts it gives them. */
export interface ModelRoles {
  /** By when it asks ("with a closing picture"). */
  asks: Readonly<Record<string, {
    role: string;
    /** Which of the tool's parameters names a file it gives, and what that file is for ("first-frame"). */
    files?: Readonly<Record<string, string>>;
    /** Where the rest of what the work gives comes from, when no parameter names it. */
    held?: string;
  }>>;
  /** Parameters that name a file and give the model nothing: each with what it is. */
  besides?: Readonly<Record<string, string>>;
}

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
  /**
   * What a call with these parameters is reserved at, for a person who asks
   * before spending; null when it pays nothing. `execute` takes the request it
   * hands to `money.paid` from here, so that the two cannot disagree. It
   * writes nothing and calls no one, and throws, saying why, on parameters it
   * would refuse. Omitted, the studio answers that the cost is not known.
   */
  price?(params: any): PriceRequest | null;
  /** For a tool that asks a model: which kinds of work it asks for. The tool is that model's: what is chosen elsewhere for that work does not change it, and the studio says so. */
  modelRoles?: ModelRoles;
  /**
   * Said by a tool that holds its process while it works: it computes for
   * seconds, or waits for a program (`execFileSync`), and nothing else of the
   * process runs meanwhile. A host that must go on answering runs it in a
   * process of its own, whose environment has what every program needs, the
   * integration's declared keys, and the settings named in `env`.
   */
  apart?: ApartTool;
}

/** What a tool says that holds its process while it works. */
export interface ApartTool {
  /** What holds it. */
  why: string;
  /** The settings it, or a program it starts, reads in its environment, by name. Never a key: those are the integration's `keys`. */
  env?: readonly string[];
  /** The most memory its own objects may take, in MiB. */
  memoryMb?: number;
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

const areTexts = (value: unknown): boolean => value === undefined || (isObject(value) && Object.values(value).every(isText));
const areModelRoles = (value: unknown): boolean =>
  isObject(value) && isObject(value.asks) && Object.keys(value.asks).length > 0 && areTexts(value.besides) &&
  Object.values(value.asks).every((ask) => isObject(ask) && isText(ask.role) && areTexts(ask.files) && (ask.held === undefined || isText(ask.held)));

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
    if (tool.price !== undefined && typeof tool.price !== "function") problems.push(`${at}: price must be a function`);
    if (tool.apart !== undefined && !(isObject(tool.apart) && isText(tool.apart.why))) problems.push(`${at}: apart must say why the tool holds its process`);
    if (tool.modelRoles !== undefined && !areModelRoles(tool.modelRoles)) problems.push(`${at}: modelRoles must say { asks: { "<when>": { role, files?, held? } }, besides? }`);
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
