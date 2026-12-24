// ---------------------------------------------------------------------------
// What a person's approval proves of the models that made the result (ADR-0102)
// ---------------------------------------------------------------------------
// A stage asked for a kind of work, a model did it, the journal settled what
// it cost, and a person approved the files. Each of those is recorded already,
// apart; here they are read together, and where every link holds a pairing is
// kept in the library:
//
//   the approval's files, by their hash
//     → the record beside what was made, by the same hash: who made it, with
//       its binding (ADR-0096) and the model's revision
//       → the line that settled the spend that record names
//
// Where a link is missing nothing is kept, and the answer says which: the
// approval stands either way. A take is reached through takes.json, which has
// the hash of each take's audio and of its timing. What lists files without
// their hash (a shot's takes, a score) leads to none: the approval did not
// say which bytes it was of.
//
// A pairing is given nothing of the production: digests, times, what was
// spent. The schema is closed, and has no field a name could be in.
// ---------------------------------------------------------------------------

import { lstat, readFile, readdir } from "node:fs/promises";
import * as path from "node:path";
import type { ArtifactHash } from "@studio/contracts/src/gate-review.mjs";
import { appendJournalEvent, JOURNAL_RELATIVE_PATH, parseJournal, type JournalEvent } from "@studio/contracts/src/journal.mjs";
import type { ModelBinding } from "@studio/contracts/src/model-choice.mjs";
import { keepPairing, type ModelPairing, type PairingSpend } from "@studio/contracts/src/model-pairings.mjs";
import { validateModelProfile } from "@studio/contracts/src/model-profile.mjs";
import { validateNarrationTakes } from "@studio/contracts/src/narration-takes.mjs";
import { planHashOf } from "@studio/contracts/src/receipt.mjs";
import type { ResolvedStage } from "../pipeline/types.js";
import { ledgerDirOf } from "./budget.js";
import type { EpisodeRef } from "./types.js";

/** What a tool leaves beside a file it had a model make. */
const RECORD = /\.(provenance|comfyui|synthesis)\.json$/;
/** Larger than any of them. */
const MOST_BYTES = 8 * 1024 * 1024;
/** Whose models the provider charges for, and the journal settles. */
const CHARGES = new Set(["fal", "codex", "elevenlabs", "atlas"]);

/** A file a model made, as its record says it: whatever the tool that wrote it. */
interface Made {
  binding?: ModelBinding;
  reserveId?: string;
  requestId?: string;
  at?: string;
  seconds?: number;
  inputs: string[];
}

type Doc = Record<string, unknown>;
const HEX = /^[a-f0-9]{64}$/;
const hex = (value: unknown): string | undefined => {
  const bare = typeof value === "string" ? value.replace(/^sha256:/, "") : "";
  return HEX.test(bare) ? bare : undefined;
};
const doc = (value: unknown): Doc => (value !== null && typeof value === "object" && !Array.isArray(value) ? value as Doc : {});
const first = <T>(is: (value: unknown) => value is T, ...values: unknown[]): T | undefined => values.find(is);
const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;
const isSeconds = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

/** Each thing of these that has a digest under `sha256`, by it. */
const digests = (...values: unknown[]): string[] => values.flatMap((value) => hex(doc(value).sha256) ?? []);

/** What a record says made its file. `of`: where the binding and the spend are, in a timing. */
function madeIn(record: Doc, of: Doc = record): Made {
  const binding = of.binding !== undefined && validateModelProfile("ModelBinding", of.binding).length === 0 ? of.binding as ModelBinding : undefined;
  const reserveId = first(isText, of.reserveId);
  const requestId = first(isText, record.providerRequestId, record.requestId, record.promptId);
  const at = first(isText, record.completedAt, of.createdAt);
  const seconds = first(isSeconds, doc(record.gpu).executionSeconds, doc(record.gpu).elapsedSeconds, record.elapsedSeconds);
  return {
    ...(binding ? { binding } : {}), ...(reserveId ? { reserveId } : {}), ...(requestId ? { requestId } : {}), ...(at ? { at } : {}), ...(seconds !== undefined ? { seconds } : {}),
    inputs: [
      ...digests(...(Array.isArray(record.references) ? record.references : []), ...Object.values(doc(record.files))),
      ...[record.imageSha256, record.endImageSha256, doc(record.reference).audioSha256, doc(record.voice).referenceAudioSha256, doc(record.audio).hash].flatMap((value) => hex(value) ?? []),
    ],
  };
}

/** A JSON file of the unit's own, through no link; null when it is none. */
async function readOwn(file: string): Promise<unknown> {
  try {
    const stat = await lstat(file);
    return stat.isFile() && stat.size <= MOST_BYTES ? JSON.parse(await readFile(file, "utf-8")) : null;
  } catch {
    return null;
  }
}

/** What made each file, by the file's hash: every record of the unit. Links are not followed. */
async function recordsOf(episodeDir: string): Promise<Map<string, Made>> {
  const found = new Map<string, Made>();
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const at = path.join(dir, entry.name);
      if (entry.isDirectory()) { if (!entry.name.startsWith(".")) await walk(at); continue; }
      if (!entry.isFile() || !RECORD.test(entry.name)) continue;
      const record = doc(await readOwn(at));
      const sha256 = hex(doc(record.output).sha256) ?? hex(record.outputSha256) ?? hex(record.wavSha256);
      if (sha256 && !found.has(sha256)) found.set(sha256, madeIn(record));
    }
  };
  for (const folder of ["artifacts", "assets"]) await walk(path.join(episodeDir, folder));
  return found;
}

/** The files an approval is of: those it names, and those that a takes.json among them names by their hash. */
async function approvedFiles(episodeDir: string, outputs: readonly ArtifactHash[], records: Map<string, Made>): Promise<string[]> {
  const files = outputs.map(({ sha256 }) => sha256);
  for (const output of outputs.filter((one) => path.posix.basename(one.path.split(path.sep).join("/")) === "takes.json")) {
    const takes = await readOwn(path.join(episodeDir, output.path));
    if (takes === null || validateNarrationTakes(takes).length > 0) continue;
    for (const take of (takes as { takes: { audio: { hash: string }; timing?: { path: string; hash: string } }[] }).takes) {
      files.push(hex(take.audio.hash)!);
      if (!take.timing) continue;
      // A timing is its own record: who timed it is in it.
      const at = path.resolve(episodeDir, take.timing.path);
      const timing = path.relative(episodeDir, at).startsWith("..") ? {} : doc(await readOwn(at));
      const sha256 = hex(take.timing.hash)!;
      const alignment = doc(timing.alignment);
      // The words an edit or the speech itself carried: no model was asked for them.
      if (alignment.binding !== undefined) { records.set(sha256, madeIn(timing, alignment)); files.push(sha256); }
    }
  }
  return [...new Set(files)];
}

/** What a run cost, or the link that is missing. */
function spentOn(made: Made, binding: ModelBinding, ledger: readonly JournalEvent[]): PairingSpend | string {
  if (!CHARGES.has(binding.provider)) {
    if (binding.where?.includes("rented")) return "it ran on a rented machine, whose cost is its lease's and not split by run";
    return { basis: "own-machine", ...(made.seconds !== undefined ? { seconds: made.seconds } : {}) };
  }
  if (!made.reserveId) return "its record does not name the spend that paid for it";
  const line = (type: string) => ledger.find((event) => event.type === type && event.data.reserveId === made.reserveId);
  const settled = line("spend-settled");
  if (!settled) return "the journal has no line that settles what it cost";
  if (line("spend-reserved")?.data.priced === false && settled.data.basis === "estimate") return "nobody knows what it cost";
  const of = doc(settled.data.binding);
  if (of.model !== binding.model || of.revision !== binding.revision || of.role !== binding.role) return "the line that settles what it cost is of another model's run";
  const cost = doc(settled.data.cost);
  return { basis: settled.data.basis as "provider" | "estimate", currency: cost.currency as string, micros: cost.micros as number };
}

const several = (count: number) => (count === 1 ? "" : ` (${count} files)`);

export interface Approval {
  libraryRoot: string;
  ref: EpisodeRef;
  episodeDir: string;
  stage: ResolvedStage;
  /** What the approval signed. */
  outputs: readonly ArtifactHash[];
  approvedAt: string;
}

/**
 * Keep what a person's approval proves, and say it: each model now proven in
 * the stage, and why another is not. Called by the review alone, once its
 * line is written, for a person's approval. Undefined for a stage that asks
 * no model. Never throws: the approval has been given.
 */
export async function provenBy(approval: Approval): Promise<{ made: string[]; missing: string[] } | undefined> {
  if (!approval.stage.definition.asks?.length) return undefined;
  try {
    return await prove(approval);
  } catch (error) {
    const code = (error as { code?: string } | null)?.code;
    return { made: [], missing: [`what this approval proves of the models could not be kept: ${code === "ENGINE_FOLDER" ? "the library's .pairings is a link, or no folder, and is not followed" : "the library's records could not be read or written"}`] };
  }
}

async function prove({ libraryRoot, ref, episodeDir, stage, outputs, approvedAt }: Approval): Promise<{ made: string[]; missing: string[] }> {
  const { id: stageId, asks } = stage.definition;
  const records = await recordsOf(episodeDir);
  const files = await approvedFiles(episodeDir, outputs, records);
  let ledger: JournalEvent[] | undefined;
  const made = new Map<string, ModelPairing>();
  const missing = new Map<string, number>();
  const lacks = (why: string) => missing.set(why, (missing.get(why) ?? 0) + 1);
  for (const file of files) {
    const record = records.get(file);
    if (!record) continue;
    const { binding } = record;
    if (!binding) { lacks("a file's record does not say which model made it"); continue; }
    const { role, model, revision } = binding;
    if (!asks!.includes(role)) { lacks(`${model ?? "a model"} did ${role}, which this stage does not ask`); continue; }
    const named = `${model ?? "the voice worker"} for ${role}`;
    if (!model || !binding.declared) { lacks(`${named} is not proven: no profile declares the model that did it`); continue; }
    if (!revision) { lacks(`${named} is not proven: its record does not say at which revision it ran`); continue; }
    if (made.has(`${role} ${model} ${revision}`)) continue;
    if (!record.at || Number.isNaN(Date.parse(record.at))) { lacks(`${named} is not proven: its record does not say when it ran`); continue; }
    ledger ??= parseJournal(await readFile(path.join(await ledgerDirOf(libraryRoot, ref), JOURNAL_RELATIVE_PATH), "utf-8").catch(() => "")) as JournalEvent[];
    const spend = spentOn(record, binding, ledger);
    if (typeof spend === "string") { lacks(`${named} is not proven: ${spend}`); continue; }
    made.set(`${role} ${model} ${revision}`, {
      apiVersion: "studio.video/v1alpha1", kind: "ModelPairing",
      pipeline: stage.source, stage: stageId, stagePlan: planHashOf(stage.definition), role, model, revision,
      evidence: {
        ranAt: new Date(record.at).toISOString(), approvedAt, approvedBy: "human",
        // One that is not of an id's shape may say something else: it is left out, never kept.
        ...(record.requestId && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/.test(record.requestId) ? { requestId: record.requestId } : {}),
        spend, inputs: [...new Set(record.inputs)], outputs: [file],
      },
    });
  }
  const said: string[] = [];
  for (const pairing of made.values()) {
    const { role, model, revision, pipeline } = pairing;
    const kept = keepPairing(libraryRoot, pairing);
    if (!kept.made) { said.push(`${model} was already proven for ${role} in ${pipeline}'s ${stageId}`); continue; }
    said.push(`${model} is now proven for ${role} in ${pipeline}'s ${stageId}`);
    await appendJournalEvent(episodeDir, { type: "pairing-made", actor: "human", episode: ref, data: { origin: "human", stageId, pairing: kept.id, pipeline, role, model, revision } });
  }
  // What one run proved, another of the same model that lacks a link takes nothing from.
  const proven = [...made.values()].map(({ model, role }) => `${model} for ${role} is not proven: `);
  const why = [...missing].filter(([text]) => !proven.some((start) => text.startsWith(start))).map(([text, count]) => `${text}${several(count)}`);
  if (said.length === 0 && why.length === 0) why.push("no file approved has a record of a model that made it, so it proves none");
  return { made: said, missing: why };
}
