// ---------------------------------------------------------------------------
// Any ComfyUI workflow the operator has, through the studio's tools (ADR-0055)
// ---------------------------------------------------------------------------
// A workflow is a declared template (@av/comfyui): an API-format graph with
// {{placeholders}}, its inputs, its outputs and the nodes and models it
// requires. Three places hold them, a later one hiding an earlier one of the
// same name:
//
//   built-in                         the ones @av/comfyui ships
//   library/.render/comfyui/workflows/   the operator's, for every channel and
//                                        film on this machine (beside the
//                                        server's comfyui.json)
//   library/<channel or film>/comfyui/workflows/   a channel's or a film's own,
//                                        which travel with its repository
//
// `pva_comfyui_workflows` lists them, with whether the server can run each.
// `pva_comfyui_run` runs one with given inputs in an episode, a channel
// source or a film unit, and writes each output into the workspace with a
// receipt beside it: <file>.comfyui.json. The server is the one speech uses,
// found in the same order (ADR-0056): AVG_COMFYUI_URL, else the machines
// file's comfyui machines, through a tunnel opened on demand and with the
// machine's GPU lock held for the whole run, else url in the library's
// .render/comfyui.json. Its GPU is the operator's: $0, nothing on the spend ledger, and the time the server
// spent is in the receipt and, for an episode or a film unit, its journal.
//
// Every server names its model files its own way. A workflow takes them as
// `model` inputs with defaults; the library's comfyui.json may give other
// defaults per workflow, for its server, without copying the workflow:
//   "workflowDefaults": { "z-image-turbo": { "vae": "ae.safetensors" } }
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname, join, relative } from "node:path";
import {
  BUILT_IN, ComfyUiError, createComfyUiClient, describeProbe, isFileInput, listWorkflows, probeWorkflow, requiredModels, runWorkflow, serverInfo,
  withDefaults,
  type DeclaredWorkflow, type InputDeclaration, type NodeInfoCache, type WorkflowEntry, type WorkflowFile, type WorkflowProbe, type WorkflowRun,
} from "@av/comfyui";
import { appendJournalEvent } from "@studio/contracts/src/journal.mjs";
import {
  comfyUiConfig, comfyUiEndpoint, comfyUiEndpointOn, COMFYUI_CONFIG_RELATIVE, COMFYUI_NOT_CONFIGURED, describeEndpoint, onServer, serverOf, type ComfyUiEndpoint,
} from "./comfyui-speech.js";
import { guardWorkspacePath, workspaceOf, WORKSPACE_PARAMS, type Workspace } from "./workspace-target.js";
import { answeringFor, owe } from "./paid-work.js";
import { readCheckedFile } from "./trust-guards.js";
import { findMachine, LOCAL } from "@av/machines";
import { runComfyUiBatchRented, rentedSummaryLine } from "./comfyui-rented.js";
import { chooseExecutor } from "./executors.js";
import { studioMachines } from "./machines.js";
import { approvalAnswer, APPROVED_USD_PARAM, estimateLine } from "./rented.js";
import { runActor, runStep } from "./run-context.js";
import { jsonText, putInUnit, withStaging, type Output } from "./unit-writes.js";
import { modelFor, ranOn, type ModelBinding } from "./model-choice.js";
import type { ToolRoles } from "./tool-roles.js";

export const COMFYUI_WORKFLOW_PROVIDER = "comfyui";
/** Under the library's .render/: the operator's workflows. */
export const LIBRARY_WORKFLOWS_RELATIVE = join(".render", "comfyui", "workflows");
/** Under a channel or a film: its own workflows. */
export const PROJECT_WORKFLOWS_RELATIVE = join("comfyui", "workflows");
export const RECEIPT_SUFFIX = ".comfyui.json";
/** How long a workflow may take, queue included, unless comfyui.json says (workflowTimeoutSeconds). */
export const DEFAULT_RUN_TIMEOUT_SECONDS = 1800;
/**
 * What a run asks a model for (ADR-0092), by the kind of the workflow the
 * caller names. A workflow of the operator's may do other work: one that makes
 * speech, or a sound of no kind, asks for nothing any tool asks for this way.
 */
export const COMFYUI_RUN_ROLES: ToolRoles = {
  asks: {
    "with a workflow of kind image": { role: "still-from-prompt" },
    "with a workflow of kind image-edit": { role: "picture-edited", held: "the picture, in inputs" },
    "with a workflow of kind video": { role: "clip-from-prompt" },
    "with a workflow of kind video, and a first frame": { role: "clip-from-first-frame", held: "the picture, in inputs" },
    "with a workflow of kind music": { role: "music-from-words" },
  },
  besides: { inputs: "the workflow's inputs, files among them, by the names it gives them", folder: "where the outputs go" },
  picks: { how: "call", by: "workflow" },
};
const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** Where a workflow's outputs go in a workspace, unless the call says: music in music/, as a Strudel render may be. */
export function defaultFolder(workflow: DeclaredWorkflow, role: string): string {
  if (workflow.kind === "music") return "music";
  if (workflow.kind === "speech") return "artifacts/narration";
  if (role === "image") return "assets/images";
  if (role === "video") return "assets/video/comfyui";
  return "assets/audio";
}

const posix = (p: string) => p.split("\\").join("/");

/** The folders a library and a channel or film add to the built-in workflows, in order. */
export function workflowFolders(libraryRoot: string, project?: string): { dir: string; origin: string }[] {
  return [
    { dir: join(libraryRoot, LIBRARY_WORKFLOWS_RELATIVE), origin: "library" },
    ...(project ? [{ dir: join(libraryRoot, project, PROJECT_WORKFLOWS_RELATIVE), origin: project }] : []),
  ];
}

/** The library's defaults for its server, by workflow: comfyui.json's workflowDefaults. */
export function workflowDefaults(libraryRoot: string): Record<string, Record<string, unknown>> {
  let config: Record<string, unknown>;
  try {
    config = comfyUiConfig(libraryRoot) as Record<string, unknown>;
  } catch {
    return {}; // the file's own error is reported where the server is needed
  }
  const value = config.workflowDefaults;
  if (value === undefined) return {};
  const where = `${posix(COMFYUI_CONFIG_RELATIVE)}: workflowDefaults`;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(`${where} is { "<workflow>": { "<input>": value } }`);
  for (const [name, inputs] of Object.entries(value)) {
    if (!inputs || typeof inputs !== "object" || Array.isArray(inputs)) throw new Error(`${where}.${name} is { "<input>": value }`);
  }
  return value as Record<string, Record<string, unknown>>;
}

export interface WorkflowReading {
  /** The library's defaults for its server; read from comfyui.json when not given. */
  defaults?: Record<string, Record<string, unknown>>;
  /** Do not read a file a link places outside the library: its entry says so. */
  insideOnly?: boolean;
}

/** Every workflow the library and the channel or film have, with the library's defaults for its server applied. */
export function comfyUiWorkflows(libraryRoot: string, project?: string, reading: WorkflowReading = {}): WorkflowEntry[] {
  if (project !== undefined && (!/^[a-z0-9][a-z0-9._-]*$/i.test(project) || project.includes(".."))) throw new Error(`"${project}" is not a slug`);
  const defaults = reading.defaults ?? workflowDefaults(libraryRoot);
  const folders = workflowFolders(libraryRoot, project).map((folder) => (reading.insideOnly ? { ...folder, within: libraryRoot } : folder));
  return listWorkflows(folders).map((entry) => {
    const own = defaults[entry.name];
    if (!entry.workflow || !own) return entry;
    try {
      return { ...entry, workflow: withDefaults(entry.workflow, own), defaulted: Object.keys(own) };
    } catch (e) {
      const { workflow: _unusable, ...rest } = entry;
      return { ...rest, problems: [...entry.problems, { level: "error" as const, message: `${posix(COMFYUI_CONFIG_RELATIVE)} workflowDefaults: ${e instanceof Error ? e.message : String(e)}` }] };
    }
  });
}

/** Where a workflow's file is, as a receipt names it: relative to the library, or built-in:<name>. */
function whereFrom(libraryRoot: string, entry: WorkflowEntry): string {
  return entry.origin === BUILT_IN ? `${BUILT_IN}:${entry.name}` : posix(relative(libraryRoot, entry.path));
}

export interface WorkflowServer {
  endpoint: ComfyUiEndpoint;
  timeoutSeconds: number;
  outputPrefix?: string;
  inputSubfolder?: string;
}

/** The server and the library's settings for running workflows on it; a machine's tunnel is opened here when needed. */
export async function workflowServer(libraryRoot: string, machine?: string): Promise<WorkflowServer> {
  const endpoint = machine ? await comfyUiEndpointOn(libraryRoot, machine) : await comfyUiEndpoint(libraryRoot);
  if (!endpoint) throw new Error(COMFYUI_NOT_CONFIGURED);
  const config = endpoint.config as typeof endpoint.config & { workflowTimeoutSeconds?: unknown; workflowOutputPrefix?: unknown; workflowInputSubfolder?: unknown };
  const t = config.workflowTimeoutSeconds;
  if (t !== undefined && !(typeof t === "number" && t > 0)) throw new Error(`${posix(COMFYUI_CONFIG_RELATIVE)}: workflowTimeoutSeconds is not a positive number`);
  for (const k of ["workflowOutputPrefix", "workflowInputSubfolder"] as const) {
    if (config[k] !== undefined && typeof config[k] !== "string") throw new Error(`${posix(COMFYUI_CONFIG_RELATIVE)}: ${k} is not a string`);
  }
  return {
    endpoint,
    timeoutSeconds: (t as number | undefined) ?? DEFAULT_RUN_TIMEOUT_SECONDS,
    ...(typeof config.workflowOutputPrefix === "string" ? { outputPrefix: config.workflowOutputPrefix } : {}),
    ...(typeof config.workflowInputSubfolder === "string" ? { inputSubfolder: config.workflowInputSubfolder } : {}),
  };
}

/** A server that stopped answering, said as the place it was found asks. */
const unreachable = (e: unknown, endpoint?: ComfyUiEndpoint) => {
  if (!(e instanceof ComfyUiError && e.code === "unreachable")) return e;
  if (endpoint?.via === "machine") return new Error(`${e.message}: is ComfyUI running on ${endpoint.machine!.name}?`);
  return new Error(`${e.message}: is the server running${endpoint?.via === "env" ? ", and the tunnel to it open" : ""}?`);
};

// ── Describing a workflow ──────────────────────────────────────────────────

function describeInput(name: string, d: InputDeclaration): string {
  const range = d.min !== undefined || d.max !== undefined ? ` [${d.min ?? ""}–${d.max ?? ""}]` : "";
  const value = d.default !== undefined ? ` = ${JSON.stringify(d.default).slice(0, 40)}` : isFileInput(d) ? " (workspace file)" : d.type === "seed" ? " (random unless given)" : "";
  const options = d.type === "choice" && d.options ? ` {${d.options.join(" | ")}}` : "";
  return `${name}: ${d.type}${options}${range}${value}${d.optional ? ", optional" : ""}${d.description ? ` — ${d.description}` : ""}`;
}

export function describeWorkflow(entry: WorkflowEntry, probe?: WorkflowProbe | string, detail = false): string {
  const w = entry.workflow;
  const from = `${entry.origin}${entry.shadows ? `, hides ${entry.shadows.origin}'s` : ""}`;
  if (!w) return `- ${entry.name} (${from}): ❌ unusable — ${entry.problems.filter((p) => p.level === "error").map((p) => p.message).join("; ")}`;
  const server = probe === undefined ? "" : typeof probe === "string" ? `; server: ${probe}` : `; server: ${probe.runnable ? "✅ " : "❌ "}${describeProbe(probe)}`;
  const head = `- ${entry.name} (${w.kind}, ${from}): ${w.description}${server}${w.verifiedOn ? "" : "; never run on a real server yet"}`;
  if (!detail) {
    const inputs = Object.entries(w.inputs).map(([n, d]) => `${n}${d.default !== undefined || d.optional || d.type === "seed" ? "?" : ""}:${d.type}`).join(", ");
    return `${head}\n    inputs ${inputs}; outputs ${Object.values(w.outputs).join(", ")}`;
  }
  const checked = probe && typeof probe !== "string" ? probe.models : [];
  const models = requiredModels(w).map((m) => {
    const files = checked.find((c) => c.node === m.node && c.input === m.input)?.available;
    return `${m.inputName ? `${m.inputName} = ` : ""}${m.file ?? `${m.classType}.${m.input}`}${m.folder ? ` (models/${m.folder})` : ""}${m.source ? ` from ${m.source}` : ""}` +
      `${files ? `; the server's ${m.classType} has ${files.slice(0, 12).join(", ") || "none"}${files.length > 12 ? `, and ${files.length - 12} more` : ""}` : ""}`;
  });
  const defaulted = (entry as WorkflowEntry & { defaulted?: string[] }).defaulted;
  return [
    head,
    "  inputs:",
    ...Object.entries(w.inputs).map(([n, d]) => `    - ${describeInput(n, d)}`),
    `  outputs: ${Object.entries(w.outputs).map(([node, role]) => `node ${node} → ${role}`).join(", ")}`,
    "  models:", ...(models.length > 0 ? models.map((m) => `    - ${m}`) : ["    none declared"]),
    ...(defaulted ? [`  defaults from the library's ${posix(COMFYUI_CONFIG_RELATIVE)}: ${defaulted.join(", ")}`] : []),
    ...(w.requires?.packs?.length ? [`  custom node packs: ${w.requires.packs.map((p) => (typeof p === "string" ? p : `${p.name} (${p.repo}${p.ref ? ` @ ${p.ref}` : ""})`)).join(", ")}`] : []),
    ...(w.rented ? [`  on a rented GPU: ${[
      w.rented.job ? `job type ${w.rented.job}` : "", w.rented.secondsPerRun ? `about ${w.rented.secondsPerRun} s a run (a first guess)` : "",
      w.rented.gpuMemoryGb ? `${w.rented.gpuMemoryGb} GB of GPU memory` : "", w.rented.notes ?? "",
    ].filter(Boolean).join("; ")}${requiredModels(w).every((m) => m.url) ? "; every model has a url to download it from" : "; a model has no url: it cannot run on a rented machine"}`] : []),
    ...(w.verifiedOn ? [`  last run on: ${w.verifiedOn}`] : []),
    ...entry.problems.filter((p) => p.level === "warning").map((p) => `  ⚠️ ${p.message}`),
    `  file: ${entry.path}`,
  ].join("\n");
}

/** Whether the server answers and which workflows it can run, for pva_capability_status. */
export async function comfyUiWorkflowsStatus(libraryRoot: string): Promise<{ available: boolean; detail: string }> {
  let endpoint: ComfyUiEndpoint;
  try {
    endpoint = (await workflowServer(libraryRoot)).endpoint;
  } catch (e) {
    return { available: false, detail: e instanceof Error ? e.message : String(e) };
  }
  const entries = comfyUiWorkflows(libraryRoot).filter((e) => e.workflow);
  try {
    const client = createComfyUiClient({ baseUrl: endpoint.url, requestTimeoutMs: 5_000 });
    const server = await serverInfo(client);
    const cache: NodeInfoCache = new Map();
    const probes = await Promise.all(entries.map(async (e) => [e.name, await probeWorkflow(client, e.workflow!, { cache })] as const));
    const runnable = probes.filter(([, p]) => p.runnable).map(([n]) => n);
    const not = probes.filter(([, p]) => !p.runnable).map(([n, p]) => `${n} (${describeProbe(p)})`);
    return {
      available: runnable.length > 0,
      detail: `ComfyUI ${server.version ?? "?"} ${endpoint.via === "machine" ? "on" : "at"} ${describeEndpoint(endpoint)}: pva_comfyui_run, $0; runnable ${runnable.join(", ") || "none"}${not.length > 0 ? `; not runnable: ${not.join("; ")}` : ""}`,
    };
  } catch (e) {
    return { available: false, detail: `${(unreachable(e, endpoint) as Error).message ?? String(e)}` };
  }
}

// ── Generated music, beside Strudel's renders ──────────────────────────────

export interface GeneratedMusic {
  path: string;
  receiptPath: string;
  workflow: string;
  seed: number | null;
  durationSeconds: number | null;
  /** The file is gone, or is not the one the receipt names. */
  missing: boolean;
  createdAt: string;
}

const sha256 = (data: Buffer | string) => createHash("sha256").update(data).digest("hex");

/** The music a workspace generated with ComfyUI: every receipt of a music workflow under music/ or assets/. */
export function listGeneratedMusic(dir: string): GeneratedMusic[] {
  const found: GeneratedMusic[] = [];
  const walk = (folder: string, depth: number) => {
    let entries;
    try { entries = readdirSync(join(dir, folder), { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (entry.name.startsWith(".")) continue;
      const rel = folder ? `${folder}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { if (depth > 0) walk(rel, depth - 1); continue; }
      if (!entry.name.endsWith(RECEIPT_SUFFIX)) continue;
      let receipt: { workflow?: { name?: string; kind?: string }; seeds?: Record<string, number>; output?: { path?: string; sha256?: string; durationSeconds?: number | null }; createdAt?: string };
      try { receipt = JSON.parse(readFileSync(join(dir, rel), "utf-8")); } catch { continue; }
      if (receipt.workflow?.kind !== "music" || typeof receipt.output?.path !== "string") continue;
      const file = join(dir, receipt.output.path);
      const seeds = Object.values(receipt.seeds ?? {});
      found.push({
        path: receipt.output.path, receiptPath: rel, workflow: receipt.workflow.name ?? "?",
        seed: seeds.length === 1 ? seeds[0]! : null, durationSeconds: receipt.output.durationSeconds ?? null,
        missing: !existsSync(file) || sha256(readFileSync(file)) !== receipt.output.sha256, createdAt: receipt.createdAt ?? "",
      });
    }
  };
  for (const top of ["music", "assets"]) walk(top, 4);
  return found.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

// ── Running one ────────────────────────────────────────────────────────────

/** A file's length as FFprobe reads it; null without FFprobe or for a still picture. */
function mediaSeconds(file: string): number | null {
  const probe = spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", file], { encoding: "utf-8", windowsHide: true, timeout: 30_000 });
  const seconds = Number.parseFloat(probe.stdout ?? "");
  return probe.status === 0 && Number.isFinite(seconds) ? Math.round(seconds * 1000) / 1000 : null;
}

export interface RunRequest {
  libraryRoot: string;
  ws: Workspace;
  workflow: string;
  inputs: Record<string, unknown>;
  name: string;
  folder?: string;
  /** A fixed workstation of the machines file with the comfyui role: its server rather than the first that answers. */
  machine?: string;
  signal?: AbortSignal;
  /** Tests: what names this request's files on the server. */
  requestId?: string;
}

export interface RunResult {
  entry: WorkflowEntry;
  run: WorkflowRun;
  files: { path: string; receiptPath: string; role: string; bytes: number; durationSeconds: number | null }[];
  receipt: Record<string, unknown>;
}

/** A run checked and its outputs placed, before any server is asked: what a batch checks for every run first. */
export interface PreparedRun {
  request: RunRequest;
  entry: WorkflowEntry;
  workflow: DeclaredWorkflow;
  /** What runWorkflow is given: values, and file inputs as bytes. */
  values: Record<string, WorkflowFile | string | number | boolean>;
  /** The workspace files given, by input, with their hash. */
  files: Record<string, { path: string; sha256: string }>;
  /** Output node → its folder in the workspace. */
  folders: Map<string, string>;
}

/** Where a run ran, for its receipt and the money it cost. */
export interface RanOn {
  /** The fixed workstation, as serverOf says it. */
  machine?: Record<string, unknown>;
  /** A rented machine: provider, type, lease, price per hour; its batch's cost is in the ledger. */
  rented?: Record<string, unknown>;
}

export async function runComfyUiWorkflow(r: RunRequest): Promise<RunResult> {
  const prepared = await prepareComfyUiRun(r);
  const server = await workflowServer(r.libraryRoot, r.machine);
  // The machine's GPU lock is held for the whole run, and waited for as long as a run may take.
  const run: WorkflowRun = await onServer(server.endpoint, () => runWorkflow({
      client: createComfyUiClient({ baseUrl: server.endpoint.url }),
      workflow: prepared.workflow,
      values: prepared.values,
      timeoutMs: server.timeoutSeconds * 1000,
      ...(server.outputPrefix ? { outputPrefix: server.outputPrefix } : {}),
      ...(server.inputSubfolder ? { inputSubfolder: server.inputSubfolder } : {}),
      ...(r.signal ? { signal: r.signal } : {}),
      ...(r.requestId ? { requestId: r.requestId } : {}),
    }), r.signal, server.timeoutSeconds);
  r.signal?.throwIfAborted();
  const machine = serverOf(server.endpoint).server as Record<string, unknown> | undefined;
  return writeComfyUiRun(prepared, run, machine ? { machine } : {});
}

/** Every check a run can fail before a server is asked, and where its outputs go. */
export async function prepareComfyUiRun(r: RunRequest): Promise<PreparedRun> {
  if (!NAME.test(r.name)) throw new Error(`name "${r.name}": letters, digits, _ and -, as a scene id or a take's name`);
  const entry = comfyUiWorkflows(r.libraryRoot, r.ws.channel).find((e) => e.name === r.workflow);
  if (!entry) throw new Error(`there is no workflow "${r.workflow}": pva_comfyui_workflows lists them`);
  if (!entry.workflow) throw new Error(`${entry.path} is not a usable workflow: ${entry.problems.filter((p) => p.level === "error").map((p) => p.message).join("; ")}`);
  const workflow = entry.workflow;

  // Every file it takes is a file of this workspace; a value is a value.
  const values: Record<string, WorkflowFile | string | number | boolean> = {};
  const files: Record<string, { path: string; sha256: string }> = {};
  for (const [key, value] of Object.entries(r.inputs)) {
    const d = workflow.inputs[key];
    if (d && isFileInput(d)) {
      if (typeof value !== "string") throw new Error(`${key}: the workspace-relative path of a ${d.type} file`);
      const guard = await guardWorkspacePath(r.libraryRoot, r.ws, value);
      if (!guard.allowed) throw new Error(`${key}: ${guard.reason ?? "rejected"}`);
      const absolute = guard.resolved!;
      if (!existsSync(absolute)) throw new Error(`${key}: there is no ${value} in ${r.ws.label}`);
      // Sent to the server: read as checked (#280).
      const bytes = await readCheckedFile(r.ws.dir, absolute);
      // Only the extension leaves this machine: the upload is named by its content's hash.
      values[key] = { bytes, filename: `input${extname(value).toLowerCase()}` };
      files[key] = { path: posix(value), sha256: sha256(bytes) };
    } else if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      values[key] = value;
    } else if (value !== undefined && value !== null) {
      throw new Error(`${key}: a string, a number or true/false`);
    }
  }

  // Where each output goes, decided before the GPU is used: generated media are never overwritten (ADR-0021).
  const folders = new Map(Object.entries(workflow.outputs).map(([node, role]) => [node, posix(r.folder ?? defaultFolder(workflow, role)).replace(/\/+$/, "")]));
  for (const folder of new Set(folders.values())) {
    const guard = await guardWorkspacePath(r.libraryRoot, r.ws, `${folder}/${r.name}.x`);
    if (!guard.allowed) throw new Error(`folder ${folder}: ${guard.reason ?? "rejected"}`);
    const ours = (f: string) => f.startsWith(`${r.name}.`) || new RegExp(`^${r.name}-\\d+\\.`).test(f);
    const present = existsSync(join(r.ws.dir, folder)) ? readdirSync(join(r.ws.dir, folder)).filter(ours) : [];
    // A file half-written by a run that crashed is no take: it goes, rather than block the name.
    for (const stale of present.filter((f) => f.endsWith(".tmp"))) rmSync(join(r.ws.dir, folder, stale), { force: true });
    const taken = present.find((f) => !f.endsWith(".tmp"));
    if (taken) throw new Error(`${folder}/${taken} already exists: generated media are not overwritten, pick another name`);
  }
  return { request: r, entry, workflow, values, files, folders };
}

/** Writes what a run made into the workspace, each file with its receipt, and the GPU time in an episode's journal. */
export function writeComfyUiRun(prepared: PreparedRun, run: WorkflowRun, on: RanOn): Promise<RunResult> {
  // A run of a batch fails on its own, and answers for what the server made for it.
  return answeringFor(async () => {
    const { request: { ws, name } } = prepared;
    owe({ dir: ws.dir, what: `${prepared.entry.name} ${name}`, requestId: run.promptId, files: run.outputs.map((output) => ({ name: basename(output.file.filename), content: output.bytes })) });
    return writeOutputs(prepared, run, on);
  });
}

/**
 * The kind of work a run is, by its workflow's kind and what it was given,
 * and the workflow as the model the call named for it. One whose inputs are
 * not that work's runs all the same, as it always did, and the record says
 * what does not agree. Null for a kind of workflow that no kind of work is.
 */
function workflowBinding(r: RunRequest, workflow: DeclaredWorkflow, files: PreparedRun["files"], where: "own-server" | "rented"): ModelBinding | null {
  const model = `comfyui:${r.workflow}`;
  const { asks } = COMFYUI_RUN_ROLES;
  const framed = workflow.kind === "video" && Object.keys(files).some((input) => workflow.inputs[input]?.type === "image");
  const role = asks[`with a workflow of kind ${workflow.kind}${framed ? ", and a first frame" : ""}`]?.role;
  if (!role) return null;
  const { binding } = modelFor(r.libraryRoot, { role, unit: { channel: r.ws.channel }, call: { from: "workflow", model, asItIs: true } });
  return ranOn(binding, where);
}

async function writeOutputs(prepared: PreparedRun, run: WorkflowRun, on: RanOn): Promise<RunResult> {
  const { request: r, entry, workflow, files, folders } = prepared;
  const written: RunResult["files"] = [];
  const planned = run.outputs.map((output, index) => {
    const extension = extname(output.file.filename).toLowerCase() || (output.role === "image" ? ".png" : output.role === "video" ? ".mp4" : ".flac");
    const path = `${folders.get(output.node)}/${r.name}${index === 0 ? "" : `-${index + 1}`}${extension}`;
    return { output, path };
  });
  const createdAt = new Date().toISOString();
  const binding = workflowBinding(r, workflow, files, on.rented ? "rented" : "own-server");
  const common = {
    provider: COMFYUI_WORKFLOW_PROVIDER,
    ...(binding ? { binding } : {}),
    workflow: {
      name: entry.name, kind: workflow.kind, origin: entry.origin, file: whereFrom(r.libraryRoot, entry), sha256: entry.sha256,
      graphSha256: sha256(JSON.stringify(run.prompt)), verifiedOn: workflow.verifiedOn ?? null,
    },
    promptId: run.promptId,
    // The server's version and devices; its address is configuration, never recorded.
    server: run.server,
    // The machine of the machines file it ran on, when that file chose it; a rented one with its lease.
    ...(on.machine ? { machine: on.machine } : {}),
    ...(on.rented ? { rented: on.rented } : {}),
    inputs: Object.fromEntries(Object.entries(run.values).filter(([k]) => !(k in files))),
    ...((entry as WorkflowEntry & { defaulted?: string[] }).defaulted ? { libraryDefaults: (entry as WorkflowEntry & { defaulted?: string[] }).defaulted } : {}),
    files: Object.fromEntries(Object.entries(files).map(([k, f]) => [k, { ...f, uploadedAs: run.uploads[k]?.inputName }])),
    seeds: run.seeds,
    models: run.probe.models.map((m) => ({ node: m.node, classType: m.classType, input: m.input, file: m.file, ...(m.folder ? { folder: m.folder } : {}) })),
    // ComfyUI does not report checkpoint hashes or resolved node versions: the models are the names the loaders were given.
    runtimeVerified: false,
    // A rented machine is paid by the hour for its whole batch: the cost is the ledger's entry for its lease, not split per file.
    cost: on.rented ? { amount: null, currency: "USD", paidBy: `rented machine ${String(on.rented.machine)}, lease ${String(on.rented.lease)}: the batch's cost is in the ${String(on.rented.ledger)} ledger` } : { amount: 0, currency: "USD" },
    gpu: { executionSeconds: run.executionSeconds, elapsedSeconds: Math.round(run.elapsedSeconds * 100) / 100 },
    outputs: planned.map((p) => p.path),
    createdAt,
  };
  let receipt: Record<string, unknown> = common;
  await withStaging(r.ws.dir, async (staging) => {
    const outputs: Output[] = [];
    for (const [index, { output, path }] of planned.entries()) {
      // Guarded again where it is written, after the run: the folder was checked before the GPU was used (#280).
      const placed = await guardWorkspacePath(r.libraryRoot, r.ws, path);
      if (!placed.allowed) throw new Error(`${path}: ${placed.reason ?? "rejected"}`);
      const absolute = placed.resolved!;
      const made = join(staging, `${index}${extname(path)}`);
      writeFileSync(made, output.bytes);
      const durationSeconds = output.role === "image" ? null : mediaSeconds(made);
      receipt = {
        ...common,
        output: {
          node: output.node, role: output.role, path, sha256: sha256(output.bytes), bytes: output.bytes.length,
          ...(output.role === "image" ? {} : { durationSeconds }),
          serverFile: `${output.file.subfolder ? `${output.file.subfolder}/` : ""}${output.file.filename}`,
        },
      };
      const receiptPath = `${path}${RECEIPT_SUFFIX}`;
      outputs.push({ path: absolute, temporary: made, expected: null }, { path: `${absolute}${RECEIPT_SUFFIX}`, content: jsonText(receipt), expected: null });
      written.push({ path, receiptPath, role: output.role, bytes: output.bytes.length, durationSeconds });
    }
    // Every output of the run with its receipt, or none (ADR-0088); never over a file (ADR-0021).
    await putInUnit(r.libraryRoot, r.ws.dir, outputs);
  });

  // The GPU's time, in the unit's journal: what a run cost when money is $0.
  if (r.ws.kind === "episode") {
    await appendJournalEvent(r.ws.dir, {
      type: "artifact-written", actor: runActor(), correlationId: runStep(),
      episode: { channel: r.ws.channel, series: r.ws.series, episode: r.ws.episode },
      data: {
        provider: COMFYUI_WORKFLOW_PROVIDER, workflow: entry.name, paths: written.map((f) => f.path), promptId: run.promptId,
        gpuSeconds: run.executionSeconds, elapsedSeconds: common.gpu.elapsedSeconds, cost: common.cost,
        ...(on.rented ? { rented: { machine: on.rented.machine, lease: on.rented.lease } } : {}),
      },
    }).catch(() => null);
  }
  return { entry, run, files: written, receipt };
}

/** What the agent does with what a run made, by kind and workspace. */
export function nextStep(kind: string, ws: Workspace, files: RunResult["files"]): string {
  const first = files[0]?.path ?? "";
  const film = ws.kind === "episode" && (ws.series === "_" || ws.episode === "_" || existsSync(join(ws.dir, "shot.yaml")));
  switch (kind) {
    case "speech": return "a narration take: pva_register_take, then pva_align_take and pva_verify_take";
    case "music": return `music: place ${first} on the cut's music track (pva_edit_cut: an audio track with role music; set its gain and duck it under dialogue), or name it in a spec as any sound; pva_music lists it`;
    case "video": return `a take: place it in the unit's cut (pva_edit_cut, source path ${first})${film ? "" : ", or in an episode's spec as its clip"}`;
    default: return film
      ? `a still for this unit: place it in the cut (pva_edit_cut, source path ${first}) or animate it (pva_comfyui_run with a video workflow, image: ${first})`
      : `an episode's picture is assets/images/<sceneId>.<ext>, as pva_generate_image writes it: name the run after the scene${first.startsWith("assets/images/") ? "" : ", in the folder assets/images"}`;
  }
}

// ── The tools ──────────────────────────────────────────────────────────────

export function registerComfyUiWorkflowTools(pi: ExtensionAPI): void {
  const libraryRoot = () => process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");

  pi.registerTool({
    name: "pva_comfyui_workflows",
    label: "ComfyUI Workflows",
    description:
      "List the ComfyUI workflows the studio can run on the operator's server (free, their GPU): the built-in ones (text to image, image edit, " +
      `video, music), the operator's in the library's ${posix(LIBRARY_WORKFLOWS_RELATIVE)}/, and a channel's or film's own in ` +
      `<channel>/${posix(PROJECT_WORKFLOWS_RELATIVE)}/ (a later one hides an earlier one of the same name). For each: what it makes, its ` +
      "inputs (types, defaults, which are files of the workspace), its outputs, the models it requires, and whether the server has the nodes and models " +
      "to run it, read from /object_info without running anything. Give `workflow` for one in full. Run one with pva_comfyui_run.",
    parameters: Type.Object({
      channel: Type.Optional(Type.String({ description: "A channel's or a film's slug: also its own workflows" })),
      workflow: Type.Optional(Type.String({ description: "Only this one, in full" })),
      probe: Type.Optional(Type.Boolean({ description: "Ask the server whether it can run each (default true when a server is configured)" })),
    }),
    async execute(_id, params, signal) {
      const root = libraryRoot();
      let entries = comfyUiWorkflows(root, params.channel);
      if (params.workflow !== undefined) {
        entries = entries.filter((e) => e.name === params.workflow);
        if (entries.length === 0) throw new Error(`there is no workflow "${params.workflow}"${params.channel ? "" : " (a channel's own are listed with channel)"}`);
      }
      const lines: string[] = [];
      const probes = new Map<string, WorkflowProbe | string>();
      let server: string;
      let endpoint: ComfyUiEndpoint | undefined;
      if (params.probe === false) server = "server not asked";
      else {
        try {
          endpoint = (await workflowServer(root)).endpoint;
          const client = createComfyUiClient({ baseUrl: endpoint.url, requestTimeoutMs: 10_000 });
          const info = await serverInfo(client, signal);
          server = `ComfyUI ${info.version ?? "?"}${endpoint.via === "machine" ? ` on ${describeEndpoint(endpoint)}` : ""}${info.devices.length > 0 ? ` (${info.devices.join(", ")})` : ""}`;
          const cache: NodeInfoCache = new Map();
          await Promise.all(entries.filter((e) => e.workflow).map(async (e) => {
            probes.set(e.name, await probeWorkflow(client, e.workflow!, { cache, ...(signal ? { signal } : {}) }).catch((err: unknown) => `not probed: ${err instanceof Error ? err.message : String(err)}`));
          }));
        } catch (e) {
          server = `not asked: ${(unreachable(e, endpoint) as Error).message ?? String(e)}`;
        }
      }
      lines.push(`ComfyUI workflows — server: ${server}`);
      for (const entry of entries) lines.push(describeWorkflow(entry, probes.get(entry.name), params.workflow !== undefined));
      if (entries.length === 0) lines.push("none");
      return {
        content: [{ type: "text" as const, text: lines.join("\n") }],
        details: {
          workflows: entries.map((e) => ({
            name: e.name, origin: e.origin, path: e.path, sha256: e.sha256, kind: e.workflow?.kind ?? null, inputs: e.workflow?.inputs ?? null,
            outputs: e.workflow?.outputs ?? null, problems: e.problems, ...(e.shadows ? { shadows: e.shadows } : {}),
            server: probes.get(e.name) ?? null,
          })),
        } as Record<string, unknown>,
      };
    },
  });

  pi.registerTool({
    name: "pva_comfyui_run",
    label: "Run ComfyUI Workflow",
    description:
      "Run a ComfyUI workflow (see pva_comfyui_workflows) on the operator's server, free, in an episode, a channel source or a film unit " +
      "(channel: the film, series: the scene or _, episode: the shot or _). `inputs` are the workflow's: values, and for an image, audio or " +
      "video input the workspace-relative path of a file, uploaded under its content's hash. The server is probed first: a missing node or " +
      "model is reported before anything runs. Each output is written as <folder>/<name>.<ext> (more than one: <name>-2…), by default images in " +
      "assets/images/, video in assets/video/comfyui/, music in music/, speech in artifacts/narration/, other audio in assets/audio/; never over " +
      `an existing file. Beside each, <file>${RECEIPT_SUFFIX}: the workflow and graph by hash, every value, the input files by hash, the seeds, ` +
      "the models named, the server's version, and the GPU time (also in an episode's or film unit's journal). Model files are inputs too, defaulted " +
      "by the workflow or the library's comfyui.json (workflowDefaults): pva_comfyui_workflows shows the files the server has. " +
      "Seeds not given are picked and recorded: give the same seed to make the same take again. " +
      "`batch` sends several runs at once ({ name, inputs, workflow?, folder? } each; the top-level workflow and folder are their defaults): every run is " +
      "checked before any starts. `machine` says where: a fixed workstation of the machines file with the comfyui role, or a rented machine with that role " +
      "(only when the operator asks, and with approvedUsd, the cap they approved: without it the answer is the estimate and the cap to ask for): then ONE machine is started for the whole batch, that cap reserved in the unit's budget first, ComfyUI installed " +
      "with only the models the batch's workflows declare (each needs a url), the runs queued so the GPU stays full, each result written with its receipt " +
      "as it comes back, and the machine deleted after, its cost in the ledger. Without machine, the unit's executors.comfyui decides, then the usual server.",
    parameters: Type.Object({
      ...WORKSPACE_PARAMS,
      workflow: Type.String({ description: "The workflow's name (with batch: the default of its runs)" }),
      name: Type.Optional(Type.String({ description: "The output's base name: a scene id for an episode's picture, a take's name for a shot (letters, digits, _ -); not with batch" })),
      inputs: Type.Optional(Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()]), { description: "The workflow's inputs by name; files as workspace-relative paths; not with batch" })),
      folder: Type.Optional(Type.String({ description: "Workspace-relative folder for the outputs, instead of the default for their kind" })),
      batch: Type.Optional(Type.Array(Type.Object({
        name: Type.String({ description: "This run's output base name" }),
        inputs: Type.Optional(Type.Record(Type.String(), Type.Union([Type.String(), Type.Number(), Type.Boolean()]))),
        workflow: Type.Optional(Type.String({ description: "Another workflow than the top-level one" })),
        folder: Type.Optional(Type.String()),
      }), { minItems: 1, description: "Several runs in one call: on a rented machine, one machine for all of them" })),
      machine: Type.Optional(Type.String({
        description: "Where: a fixed workstation with the comfyui role, or a rented machine with it (started for this batch, estimate reserved, deleted after; " +
          "only when the operator asks). Omitted: the series', channel's or library's executors.comfyui, else the usual server",
      })),
      approvedUsd: APPROVED_USD_PARAM,
    }),
    async execute(_id, params, signal, onUpdate) {
      const root = libraryRoot();
      const ws = workspaceOf(root, params);
      if (params.batch && (params.name !== undefined || params.inputs !== undefined)) throw new Error("with batch, each run carries its own name and inputs: drop the top-level name and inputs");
      if (!params.batch && params.name === undefined) throw new Error("name: the output's base name (or batch, for several runs)");
      const runs: RunRequest[] = (params.batch ?? [{ name: params.name!, ...(params.inputs ? { inputs: params.inputs } : {}) }]).map((b) => {
        const folder = (b as { folder?: string }).folder ?? params.folder;
        return {
          libraryRoot: root, ws, workflow: (b as { workflow?: string }).workflow ?? params.workflow, inputs: b.inputs ?? {}, name: b.name,
          ...(folder !== undefined ? { folder } : {}), ...(signal ? { signal } : {}),
        };
      });
      const choice = chooseExecutor(root, "comfyui", params.machine, ws.kind === "episode" ? { channel: ws.channel, series: ws.series } : { channel: ws.channel });
      const named = choice.executor && choice.executor !== LOCAL ? findMachine(studioMachines(root), choice.executor) : undefined;
      if (choice.executor && choice.executor !== LOCAL && !named) throw new Error(`there is no machine "${choice.executor}"${choice.from === "call" ? "" : ` (the ${choice.from}'s executors.comfyui)`} in the library's machines file`);
      const progress = (line: string) => onUpdate?.({ content: [{ type: "text" as const, text: line }], details: {} });

      if (named?.provision) {
        let batch: Awaited<ReturnType<typeof runComfyUiBatchRented>>;
        try {
          batch = await runComfyUiBatchRented({
            libraryRoot: root, machine: named, runs, ...(ws.kind === "episode" ? { unit: { channel: ws.channel, series: ws.series, episode: ws.episode } } : {}),
            ...(signal ? { signal } : {}), onLog: progress, ...(params.approvedUsd !== undefined ? { approvedUsd: params.approvedUsd } : {}),
          });
        } catch (e) {
          // no approved cap, or one under the estimate: the estimate and the cap to ask for, nothing started
          const waiting = approvalAnswer(e);
          if (waiting) return waiting;
          throw e;
        }
        const ok = batch.results.filter((r): r is Extract<typeof r, { ok: true }> => r.ok);
        const failed = batch.results.filter((r): r is Extract<typeof r, { ok: false }> => !r.ok);
        const lines = [
          `${failed.length === 0 ? "✅" : ok.length === 0 ? "❌" : "⚠️"} ${ok.length} of ${batch.results.length} run(s) on the rented ${rentedSummaryLine(batch.rented)}`,
          `   estimate was ${estimateLine(batch.estimate, "runs")}; installed ${batch.installed.models.length} model(s)${batch.installed.packs.length ? ` and packs ${batch.installed.packs.join(", ")}` : ""}`,
          ...ok.flatMap((r) => r.value.files.map((f) => `  - ${f.path} (${r.value.entry.name}, ${f.role}, ${(f.bytes / 1024).toFixed(0)} KB${f.durationSeconds !== null ? `, ${f.durationSeconds} s` : ""}) + ${basename(f.receiptPath)}`)),
          ...failed.map((r) => `  ❌ ${r.name} (${r.workflow}): ${r.error.message}`),
          ...(ok[0] ? [`next: ${nextStep(ok[0].value.entry.workflow!.kind, ws, ok.flatMap((r) => r.value.files))}`] : []),
          ...(ok.some((r) => !r.value.entry.workflow!.verifiedOn) ? ["⚠️ a workflow here had never run on a real server before: look at what it made before using it"] : []),
        ];
        if (ok.length === 0) throw new Error(lines.join("\n"));
        return {
          content: [{ type: "text" as const, text: lines.join("\n") }],
          details: { files: ok.flatMap((r) => r.value.files), failed: failed.map((r) => ({ name: r.name, workflow: r.workflow, error: r.error.message })), rented: batch.rented, estimate: batch.estimate } as Record<string, unknown>,
        };
      }

      if (params.batch) {
        // A fixed workstation or the usual server: one run after the other, every run checked before the first.
        await Promise.all(runs.map((r) => prepareComfyUiRun(r)));
        const lines: string[] = [];
        const files: RunResult["files"] = [];
        const failed: { name: string; error: string }[] = [];
        for (const r of runs) {
          try {
            const made = await runComfyUiWorkflow({ ...r, ...(named ? { machine: named.name } : {}) });
            files.push(...made.files);
            lines.push(...made.files.map((f) => `  - ${f.path} (${made.entry.name}, ${f.role}, ${(f.bytes / 1024).toFixed(0)} KB) + ${basename(f.receiptPath)}`));
            progress(`${r.name}: ${made.files.map((f) => f.path).join(", ")}`);
          } catch (e) {
            failed.push({ name: r.name, error: e instanceof Error ? e.message : String(e) });
            lines.push(`  ❌ ${r.name} (${r.workflow}): ${e instanceof Error ? e.message : String(e)}`);
          }
        }
        const head = `${failed.length === 0 ? "✅" : "⚠️"} ${runs.length - failed.length} of ${runs.length} run(s)${named ? ` on ${named.name}` : ""}, $0:`;
        if (failed.length === runs.length) throw new Error([head, ...lines].join("\n"));
        return { content: [{ type: "text" as const, text: [head, ...lines].join("\n") }], details: { files, failed } as Record<string, unknown> };
      }

      const made = await runComfyUiWorkflow({ ...runs[0]!, ...(named ? { machine: named.name } : {}) });
      const seeds = Object.entries(made.run.seeds).map(([k, v]) => `${k} ${v}`).join(", ");
      const time = made.run.executionSeconds !== null ? `${made.run.executionSeconds.toFixed(1)} s on the server` : `${made.run.elapsedSeconds.toFixed(1)} s`;
      const lines = [
        `✅ ${made.entry.name} on ComfyUI ${made.run.server.version ?? "?"}${seeds ? `, ${seeds}` : ""}, ${time}, $0 → ${made.files.length} file${made.files.length === 1 ? "" : "s"} in ${ws.label}:`,
        ...made.files.map((f) => `  - ${f.path} (${f.role}, ${(f.bytes / 1024).toFixed(0)} KB${f.durationSeconds !== null ? `, ${f.durationSeconds} s` : ""}) + ${basename(f.receiptPath)}`),
        `next: ${nextStep(made.entry.workflow!.kind, ws, made.files)}`,
        ...(made.entry.workflow!.verifiedOn ? [] : ["⚠️ this workflow had never run on a real server before: look at what it made before using it"]),
      ];
      return { content: [{ type: "text" as const, text: lines.join("\n") }], details: { files: made.files, receipt: made.receipt } as Record<string, unknown> };
    },
  });
}
