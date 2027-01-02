// ---------------------------------------------------------------------------
// How a unit's assets were made, each time (ADR-0105)
// ---------------------------------------------------------------------------
// Nothing is kept for this: a generation is a run, and a run is a step of the
// journal. Its `tool-run-started` line says the tool, who, what was sent and
// for which assets; its `tool-run` line how it ended, and what became of each
// asset; its `file-changed` lines what it made, by the bytes' revision; its
// spends what it cost; the record beside each file the model, the seed and
// what it was made after. The bytes are in the file, or in what the history
// keeps of it, found by that revision.
//
// A run's place is its first line, which never moves: a page can be asked
// after another whatever ended or began between the two. Whether a run is
// asked for (`asset`, `kind`) is decided from that line, before anything else
// of it is read; then the lines of a page's runs are found in one pass over
// the marks the reader keeps (reader.ts), and their records and texts opened.
// A page ends when it is full, when it holds so many bytes, or once it has
// looked at so many lines, and says where to go on.
//
// An older run left no first line. A person's is told by its last, the
// `tool-run`; the agent's left neither, and is told by the record it wrote:
// its tool, when the record says it, its prompt, its files. Their place is
// their newest line, which nothing adds to any more. What no line and no
// record says is null.
//
// A run in progress: a person's is in this process's memory; the agent's
// holds a name while it works (studio/agent/src/generations.ts). One that
// began, has no end and nobody at work on it is `unknown`, but for an asset
// whose lines say it was put in place whole: its process stopped as it put its
// files there, or after, and nothing of it is left to finish (#430). The disk is
// not asked: a result's `inPlace` tells that. It is told by its files' lines, so it holds of those finished before the journal said it, and by the
// `step-finished` line, which says when and by whom.
// ---------------------------------------------------------------------------

import { join, posix } from "node:path";
import { assetsAsked, generates, runName, severalOf, type AssetAsked } from "@studio/agent/mcp/made-assets.mjs";
import type { GeneratedAsset, Generation, GenerationReference, GenerationResult, Generations, ParamLeftOut } from "@studio/contracts/bindings/ts/generations.ts";
import type { AssetKind, RunAsset, StepFinishedData, ToolRunData, ToolRunStartedData } from "@studio/contracts/bindings/ts/journal-event.ts";
import { revisionOf } from "@studio/contracts/src/file-history.mjs";
import { isNameHeld } from "@studio/contracts/src/file-locks.mjs";
import { assetOfFile, assetOfPrompt, assetOfRecord, boundedParams, isAsset, kindOfAsset, moneyOfSpends, promptPathOf } from "@studio/contracts/src/generation-assets.mjs";
import { resultsOfRun } from "@studio/contracts/src/generation-results.mjs";
import { journalsAside } from "@studio/contracts/src/journal-aside.mjs";
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { stepsLock } from "@studio/contracts/src/step-record.mjs";
import { unitFolder, unitKeyOf, type UnitRef } from "../agent/session-record.js";
import { JournalReplaced, JournalUnreadable, begunAgain, stepOfEvent, type JournalEvent, type JournalIndex, type JournalReader } from "../journal/reader.js";
import { planTexts, type PlanText } from "./plan-texts.js";
import { isSpend, ledgersOf, linesOfSteps, type Line } from "./spends.js";
import { unfinishedOf } from "./unfinished.js";
import { UnitFiles, said, type SaidText } from "./unit-files.js";

export interface ListingOptions {
  root: string;
  reader: JournalReader;
  /** A file's SHA-256, by its real path: read once while the file stays as it is. */
  hashOf(file: string): Promise<string>;
  /** The assets a person's run in progress has said it makes; null when no such run is in progress. */
  live(run: string): readonly RunAsset[] | null;
}

export interface ListingQuery {
  asset?: string | undefined;
  kind?: string | undefined;
  limit: number;
  before?: string | undefined;
}

/** `before` names a place the journal does not hold. */
export class NoSuchPlace extends Error {}

/** The unit's folder is gone. */
export class NoSuchUnit extends Error {}

const STARTED = "tool-run-started";
/** The kinds of line a run is met by. */
const MET_BY = new Set([STARTED, "tool-run", "file-changed"]);
/** How many lines are read at once, walking back: what is parsed with nothing else let through. */
const CHUNK = 256;
/** The most lines one request looks at, and the most bytes: an older line may hold a whole mebibyte of parameters. */
export const MAX_LINES = 3_000;
const MAX_LOOKED = 16 * 1024 * 1024;
const MAX_CHUNK = 1024 * 1024;
/** How much a page's generations hold before it ends, and its assets' texts before they are left out. */
const MAX_PAGE_BYTES = 512 * 1024;
const MAX_ASSET_TEXTS = 256 * 1024;
/** An older agent's call: any other step without a run's line (an edit, a turn, an undo) generated nothing. */
const OF_A_CALL = /^step_/;
/** The most of a record that is read, and what of it is said. */
const MAX_RECORD = 1024 * 1024;
const MAX_BINDING = 8 * 1024;
const MAX_REFERENCES = 100;

type Doc = Record<string, unknown>;
type RunLine = ToolRunData | (ToolRunStartedData & { assets?: RunAsset[] });
type Asked = Pick<ListingQuery, "asset" | "kind">;

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const doc = (value: unknown): Doc | null => (value && typeof value === "object" && !Array.isArray(value) ? value as Doc : null);
const extensionOf = (path: string): string => posix.extname(path).slice(1);
const numberedOf = (asset: string, from: string): boolean => asset.startsWith(`${from}-`) && /^\d+$/.test(asset.slice(from.length + 1));

/** The lines a run can be met by, newest first, some at a time, from the place `from` (its line among them); and where the next would begin. */
async function* backFrom(reader: JournalReader, index: JournalIndex, from: { id: string; offset: number } | null): AsyncGenerator<{ lines: Line[]; next: string | null; bytes: number }> {
  const at = (id: string, offset: number) => `${id}#${offset}+0`;
  if (!index.indexed) {
    // Its lines are not kept (the reader's bound): read from the file's end.
    let lines: Line[] = [];
    let last = from?.offset ?? index.key.size;
    let start = last;
    if (from) {
      const line = await reader.lineAt(index, from.offset);
      const event = line?.id === from.id ? line.event() : null;
      if (!event) throw new NoSuchPlace();
      if (MET_BY.has(event.type)) lines.push({ offset: from.offset, event });
    }
    for await (const line of reader.backwards(index, from?.offset)) {
      const event = line.event();
      if (!event || !MET_BY.has(event.type)) continue;
      if (lines.length >= CHUNK || start - last > MAX_CHUNK) {
        yield { lines, next: at(line.id, line.offset), bytes: start - last };
        lines = [];
        start = last;
      }
      lines.push({ offset: line.offset, event });
      last = line.offset;
    }
    if (lines.length > 0) yield { lines, next: null, bytes: start - last };
    return;
  }
  let place = index.count - 1;
  if (from) {
    place = index.placeOf(from.id, from.offset);
    if (place < 0) throw new NoSuchPlace();
  }
  while (place >= 0) {
    const places: number[] = [];
    let bytes = 0;
    for (; place >= 0 && places.length < CHUNK && bytes < MAX_CHUNK; place -= 1) {
      if (!MET_BY.has(index.kindAt(place))) continue;
      places.push(place);
      bytes += index.lengthAt(place);
    }
    const next = place >= 0 ? at(index.idAt(place), index.offsetAt(place)) : null;
    const offsets = places.map((one) => index.offsetAt(one));
    const events = await reader.eventsNear(index, places);
    yield { lines: events.map((event, i) => ({ offset: offsets[i]!, event })), next, bytes };
  }
}

/** A run the walk met, with the line it was met by, which is its place. */
interface Met { run: string; line: Line }

/** Whether the asset and the kind asked can be a run's, by its line alone: nothing else of it is read when they cannot. */
function mayBe({ tool, params, assets }: RunLine, { asset, kind }: Asked): boolean {
  if (!generates(tool)) return false;
  if (asset === undefined && kind === undefined) return true;
  const named = [...(assets ?? []), ...assetsAsked(tool, params as Doc)];
  // A workflow says its folder, and what it makes, only once it is read: by its lines then.
  const untold = !assets && named.some((one) => one.asset === null);
  if (untold && kind === undefined) return named.some((one) => "key" in one && (posix.basename(asset!) === one.key || numberedOf(posix.basename(asset!), one.key)));
  return untold || named.some((one) => (asset === undefined || one.asset === asset || (one.asset !== null && numberedOf(asset, one.asset))) && (kind === undefined || kindFor(one) === kind));
}

const kindFor = (one: { asset: string | null; kind?: AssetKind | undefined }): AssetKind => one.kind ?? kindOfAsset(one.asset ?? "");

/** When a run began, from its id when it says it (a ULID). */
function begunAt(run: string): string | null {
  const ulid = /^run_([0-7][0-9A-HJKMNP-TV-Z]{9})[0-9A-HJKMNP-TV-Z]{16}$/.exec(run)?.[1];
  if (!ulid) return null;
  return new Date([...ulid].reduce((sum, letter) => sum * 32 + "0123456789ABCDEFGHJKMNPQRSTVWXYZ".indexOf(letter), 0)).toISOString();
}

/** What a run was made after, as its record says it, or, with none, its parameters. */
function referencesOf(record: Doc | null, params: Doc | null): GenerationReference[] {
  const found: GenerationReference[] = [];
  const say = (path: unknown, sha256?: unknown) => {
    const named = text(path);
    if (named !== null && named.length <= 1024 && found.length < MAX_REFERENCES && !found.some((one) => one.path === named)) found.push({ path: named, sha256: text(sha256)?.slice(0, 80) ?? null });
  };
  if (record) {
    for (const one of Array.isArray(record.references) ? record.references : []) say(doc(one)?.path, doc(one)?.sha256);
    for (const one of Object.values(doc(record.files) ?? {})) say(doc(one)?.path, doc(one)?.sha256);
    const voice = doc(record.reference);
    if (voice) say(voice.path, voice.sha256);
  }
  for (const [path, sha256] of [["firstFramePath"], ["lastFramePath"], ["imagePath", "imageSha256"], ["endImagePath", "endImageSha256"], ["audioPath", "audioSha256"], ["referenceAudioPath"]] as const) {
    say(record?.[path] ?? params?.[path], sha256 ? record?.[sha256] : undefined);
  }
  if (!record) for (const path of Array.isArray(params?.referenceImagePaths) ? params.referenceImagePaths : []) say(path);
  return found;
}

function seedOf(record: Doc | null, params: Doc | null): number | null {
  const seeds = Object.values(doc(record?.seeds) ?? {});
  const seed = record?.seed ?? (seeds.length === 1 ? seeds[0] : undefined) ?? params?.seed;
  return Number.isSafeInteger(seed) ? seed as number : null;
}

/** The file a record is of, and what it held, however the record says it. */
function outputOf(record: Doc): { path: string; revision: string } | null {
  const output = doc(record.output);
  const path = text(output?.path) ?? text(record.wav);
  const hash = /^(?:sha256:)?([0-9a-f]{16})[0-9a-f]{48}$/.exec(String(output?.sha256 ?? output?.hash ?? record.wavSha256))?.[1];
  return path !== null && hash ? { path, revision: hash } : null;
}

const bindingOf = (...found: unknown[]): Doc | null => found.map(doc).find((one) => one !== null && Buffer.byteLength(JSON.stringify(one)) <= MAX_BINDING) ?? null;

const UNIT_WORDS = new Set(["channel", "series", "episode", "film", "scene", "shot"]);

interface Changed { path: string; revision: string; origin: string }
const NO_MONEY = { reserved: null, settled: null };
type Money = ReturnType<typeof moneyOfSpends> & { of: Generation["spendOf"]; binding: unknown };

/** One asset of a run, as the run's lines tell it, before anything is opened. */
interface Shape {
  asset: string | null;
  kind: AssetKind;
  ask: AssetAsked | null;
  said: RunAsset | undefined;
  prompt: NonNullable<RunAsset["prompt"]> | null;
  results: Changed[];
  record: Changed | undefined;
}

/** A run read from its lines: its assets, each of which is a generation. */
class Run {
  readonly shapes: Shape[] = [];
  private readonly end: JournalEvent | undefined;
  private readonly ended: ToolRunData | undefined;
  /** What it was stopped in was finished since: the line that says so. */
  private readonly finished: JournalEvent | undefined;
  private readonly tool: string | null;
  private readonly sent: RunLine | undefined;
  private readonly changed: Changed[];

  constructor(readonly id: string, private readonly lines: readonly JournalEvent[], private readonly live: readonly RunAsset[] | null, private readonly held: boolean, private readonly unfinished: boolean) {
    this.end = lines.filter((event) => event.type === "tool-run").at(-1);
    this.ended = this.end?.data as unknown as ToolRunData | undefined;
    this.finished = lines.filter((event) => event.type === "step-finished").at(-1);
    this.sent = this.ended ?? lines.find((event) => event.type === STARTED)?.data as unknown as ToolRunStartedData | undefined;
    this.tool = this.sent?.tool ?? null;
    this.changed = lines.filter((event) => event.type === "file-changed").map((event) => event.data as unknown as Changed & { change: string })
      .filter(({ change, revision }) => ["written", "uploaded", "created"].includes(change) && revision !== undefined);
    if (this.tool === null || generates(this.tool)) this.shape();
  }

  private shape(): void {
    const { tool, sent, changed } = this;
    const asked = tool !== null && sent ? assetsAsked(tool, sent.params as Doc) : [];
    const said = new Map((this.ended?.assets ?? (this.live && this.live.length > 0 ? this.live : null) ?? this.sent?.assets ?? []).map((one) => [one.asset, one]));
    const made = changed.filter(({ path }) => !path.startsWith("prompts/"));
    // The prompt each asset was made from: as the run's line says it, or, of one with no end, as it wrote it.
    const prompts = new Map<string, NonNullable<RunAsset["prompt"]>>();
    for (const { path, revision } of changed) {
      const asset = assetOfPrompt(path);
      if (asset) prompts.set(asset, { path, revision, written: true });
    }
    for (const { asset, prompt } of said.values()) if (prompt) prompts.set(asset, prompt);
    const records = new Map<string, Changed>();
    for (const one of made) {
      const asset = assetOfRecord(one.path);
      if (asset) records.set(asset, one);
    }
    const known = new Set([...said.keys(), ...asked.flatMap(({ asset }) => (asset === null ? [] : [asset]))]);
    // An older run of the agent's, and one of a workflow, are told by the records they wrote.
    if (known.size === 0) for (const asset of records.keys()) known.add(asset);
    const resultsOf = (asset: string) => made.filter(({ path }) => assetOfFile(path) === asset && assetOfRecord(path) === null);
    const add = (asset: string, from: string) => {
      const ask = asked.find((one) => one.asset === from) ?? asked.find((one) => one.asset === null && posix.basename(from) === one.key) ?? null;
      const results = resultsOf(asset);
      const record = records.get(asset) ?? records.get(from);
      const of = said.get(from);
      const kind = (tool === null ? null : of?.kind ?? (ask && ask.kind !== "unknown" ? ask.kind : null))
        ?? (record?.path.endsWith(".music.json") ? "music" : kindOfAsset(asset, results.map(({ path }) => extensionOf(path))));
      this.shapes.push({ asset, kind, ask, said: of, results, record, prompt: prompts.get(from) ?? null });
    };
    for (const asset of known) {
      // A workflow that makes several files numbers them.
      const numbered = resultsOf(asset).length > 0 ? [] : [...new Set(made.map(({ path }) => assetOfFile(path)))].filter((one) => numberedOf(one, asset) && resultsOf(one).length > 0);
      if (numbered.length > 0) for (const one of numbered) add(one, asset);
      else add(asset, asset);
    }
    // Asked for by a name whose folder was never told: a workflow's run that was refused.
    for (const ask of asked) {
      if (ask.asset === null && !this.shapes.some(({ asset, ask: one }) => one === ask || (asset !== null && posix.basename(asset) === ask.key))) this.shapes.push({ asset: null, kind: "unknown", ask, said: undefined, results: [], record: undefined, prompt: null });
    }
  }

  /** What each of the shapes given is, whole: its record, its texts and its results looked for. */
  async read(shape: Shape, files: UnitFiles, spends: readonly JournalEvent[]): Promise<Generation> {
    const { ended, tool } = this;
    const { asset, ask, said: one } = shape;
    // Of a run asked for several, each result with its own record (ADR-0106); of any other, the one.
    const several = asset !== null && this.lines.some(({ type, data }) => type === "file-changed" && data.change === "kept") ? resultsOfRun(this.lines, asset) : [];
    const made = several.length > 0 ? several : [{ files: shape.results, record: shape.record ?? null }];
    const records = await Promise.all(made.map(({ record: at }) => (at ? this.record(files, at) : null)));
    const record = records[0] ?? null;
    const spent = this.moneyFor(asset, text(record?.reserveId), spends);
    const { params, left } = await this.paramsOf(files, shape, record);
    const results: GenerationResult[] = [];
    for (const [i, { files: held, record: at }] of made.entries()) {
      const own = records[i] ?? null;
      const recordState = at ? await files.state(at.path, at.revision) : null;
      const states = await Promise.all(held.map(({ path, revision }) => files.state(path, revision)));
      // Made the same as what was there: no line says the file, and the record it wrote does.
      const same = states.length === 0 && own ? outputOf(own) : null;
      if (same && assetOfFile(same.path) === asset) states.push(await files.state(same.path, same.revision));
      const all = [...states, ...(recordState ? [recordState] : [])];
      const choosable = files.canChange && all.every(({ available }) => available) && !all.every(({ inPlace }) => inPlace);
      const { reserved, settled } = several.length > 0 ? this.paidOn(text(own?.reserveId), spends) : spent.of === "asset" ? spent : NO_MONEY;
      for (const state of states) results.push({ ...state, record: recordState, result: i + 1, seed: seedOf(own, several.length > 0 ? null : params), reserved, settled, choosable });
    }
    const notMade = (one?.notMade ?? []).map(({ outcome, error, reserveId }) => ({ state: outcome, error, ...this.paidOn(reserveId ?? null, spends) }));
    const state = this.state(shape);
    const stopped = this.isWholeAfterStop(shape);
    return {
      run: this.id, asset, kind: shape.kind, ...(ended?.waitsFor ? { waitsFor: ended.waitsFor } : {}),
      tool: tool ?? (/^pva_[a-z0-9_]+$/.test(String(record?.tool)) ? String(record!.tool) : null),
      by: this.sent?.origin ?? (this.changed.some(({ origin }) => origin === "human") || this.lines.some((event) => event.actor === "human") ? "human" : "agent"),
      at: begunAt(this.id) ?? this.lines[0]!.at, endedAt: this.end?.at ?? (stopped ? this.finished?.at ?? this.lines.filter((event) => event.type === "file-changed").at(-1)!.at : null), state,
      ...(stopped ? { afterStop: { by: (this.finished?.data as unknown as StepFinishedData | undefined)?.origin ?? null, asked: this.askedFor() } } : {}),
      error: one?.error ?? (state === "completed" ? null : ended?.error ?? null),
      prompt: await this.prompt(files, ask, record, shape.prompt),
      params, paramsLeftOut: left, seed: seedOf(record, params), references: referencesOf(record, params),
      binding: bindingOf(record?.binding, spent.binding), reserved: spent.reserved, settled: spent.settled, spendOf: spent.of, results, notMade,
    };
  }

  /** What was put aside and settled on one spend; nulls when the ledger has none of that name. */
  private paidOn(reserveId: string | null, spends: readonly JournalEvent[]): Pick<GenerationResult, "reserved" | "settled"> {
    if (reserveId === null) return NO_MONEY;
    const { reserved, settled } = moneyOfSpends(spends.filter((event) => event.data.reserveId === reserveId));
    return { reserved, settled };
  }

  /** What became of one asset: what the run says of it, else what became of the run, unless it made this one all the same. */
  private state({ said: one, results, record }: Shape): Generation["state"] {
    const { ended } = this;
    if (one?.outcome) return one.outcome;
    const several = this.shapes.length > 1;
    if (ended) {
      const made = results.length > 0 || record !== undefined;
      if (several && made) return "completed";
      // An older run of several says nothing of the one that has no file.
      return several && ended.outcome === "completed" && !ended.assets ? "unknown" : ended.outcome;
    }
    if (this.live || this.held) return "running";
    if (this.isWholeAfterStop({ results, record })) return "completed";
    // The agent's, before its runs had a line: its files are put in place last, so it had made them.
    return this.sent ? "unknown" : "completed";
  }

  /**
   * Whether its process stopped with no word and its lines say that this asset
   * was put in place all the same: its file with the record of it, or its file
   * and that the step was finished; and nothing of the run is left to finish.
   */
  private isWholeAfterStop({ results, record }: Pick<Shape, "results" | "record">): boolean {
    return !this.ended && !!this.sent && !this.live && !this.held && !this.unfinished && results.length > 0 && (record !== undefined || this.finished !== undefined);
  }

  /** How many results of an asset the run was asked for; null when nothing says it. */
  private askedFor(): number | null {
    if (!this.tool || !this.sent) return null;
    const several = severalOf(this.tool);
    const count = several ? (this.sent.params as Doc)[several.param] ?? 1 : 1;
    return Number.isSafeInteger(count) && (count as number) > 0 ? count as number : null;
  }

  private async record(files: UnitFiles, { path, revision }: Pick<Changed, "path" | "revision">): Promise<Doc | null> {
    const kept = await files.read(path, revision, MAX_RECORD);
    try {
      return kept.text === null ? null : doc(JSON.parse(kept.text));
    } catch {
      return null;
    }
  }

  /** The parameters of this asset, as short as a line keeps them, and where what is not there is read. */
  private async paramsOf(files: UnitFiles, { ask }: Shape, record: Doc | null): Promise<{ params: Doc | null; left: ParamLeftOut[] }> {
    const own = ask?.params ?? (this.tool === null ? doc(record?.again) : doc(this.sent?.params));
    if (!own) return { params: null, left: [] };
    const { params, left } = boundedParams(Object.fromEntries(Object.entries(own).filter(([name]) => !UNIT_WORDS.has(name))));
    // What its line left out: this asset's own, and what the call says for all.
    const elsewhere = (at: string) => /^\$\.\w+\[\d+\]/.exec(at)?.[0];
    const mine = (this.sent?.left ?? []).filter(({ at }) => !ask || ask.at === "$" || elsewhere(at) === undefined || elsewhere(at) === ask.at);
    const found = await Promise.all(mine.map(async ({ at, bytes, sha256, path }) => {
      const { keptId, available } = path === undefined ? { keptId: null, available: false } : await files.state(path, sha256.slice(0, 16));
      return { at, bytes, path: path ?? null, keptId, available };
    }));
    // An older line has them whole, and no file does.
    return { params, left: [...found, ...left.map(({ at, bytes }) => ({ at, bytes, path: null, keptId: null, available: false }))] };
  }

  private async prompt(files: UnitFiles, ask: AssetAsked | null, record: Doc | null, prompt: Shape["prompt"]): Promise<Generation["prompt"]> {
    const shaped = (words: SaidText, more: Partial<NonNullable<Generation["prompt"]>>): NonNullable<Generation["prompt"]> =>
      ({ text: words.text, textLeftOut: words.leftOut, textBytes: words.bytes, path: null, revision: null, textRevision: null, keptId: null, available: false, ...more });
    const fromFile = async (path: string, revision: string, written: boolean, words?: SaidText) => {
      const { keptId, available } = await files.state(path, revision);
      return shaped(words ?? await files.read(path, revision), { path, revision: written ? revision : null, textRevision: revision, keptId, available });
    };
    const inputs = doc(record?.inputs);
    const sent = ask?.text ?? text(record?.prompt) ?? text(record?.text) ?? text(inputs?.prompt) ?? text(inputs?.text);
    if (prompt) return fromFile(prompt.path, prompt.revision, prompt.written, ask?.code === undefined && sent !== null ? said(sent) : undefined);
    // Too long for its line, which says the file that has it.
    const left = (this.sent?.left ?? []).find(({ at }) => ask !== null && (at === `${ask.at}.prompt` || at === `${ask.at}.text` || at === `${ask.at}.inputs.prompt` || at === `${ask.at}.inputs.text`));
    if (left?.path) return fromFile(left.path, left.sha256.slice(0, 16), false);
    // A piece's record says its code by its hash, whoever ran it.
    const source = doc(record?.source);
    const hash = /^sha256:([0-9a-f]{16})/.exec(String(source?.hash))?.[1];
    if (record?.kind === "MusicRender" && hash && text(source?.path) !== null) return fromFile(text(source!.path)!, hash, false);
    if (sent === null) return ask?.code === undefined ? null : shaped({ text: null, bytes: null, leftOut: false }, { path: ask.code });
    // It began, and has no end to say its prompt's version: the file held that text already.
    const { asset } = ask ?? { asset: null };
    if (!this.ended && this.sent && asset !== null) return fromFile(promptPathOf(asset), revisionOf(sent), false, said(sent));
    return shaped(said(sent), {});
  }

  /**
   * What an asset cost. Of a run of several: the spend its record names
   * (ADR-0102); with none named (it was not made, or its record is older),
   * those whose purpose ends with its name, when each spend of the run names
   * one so; else the whole run's.
   */
  private moneyFor(asset: string | null, named: string | null, spends: readonly JournalEvent[]): Money {
    const bindingIn = (events: readonly JournalEvent[]) => events.find((event) => event.data.binding !== undefined)?.data.binding;
    const reserved = spends.filter((event) => event.type === "spend-reserved");
    const several = this.shapes.length > 1;
    const whole: Money = { ...moneyOfSpends(spends), of: reserved.length === 0 ? null : several ? "run" : "asset", binding: bindingIn(spends) };
    if (!several || asset === null || reserved.length === 0) return whole;
    const paid = named === null ? [] : spends.filter((event) => event.data.reserveId === named);
    if (paid.length > 0) return { ...moneyOfSpends(paid), of: "asset", binding: bindingIn(paid) };
    const names = this.shapes.flatMap((one) => (one.asset === null ? [] : [{ asset: one.asset, name: ` ${posix.basename(one.asset)}` }]));
    const owner = new Map(reserved.map((event) => [event.data.reserveId, names.filter(({ name }) => String(event.data.purpose).endsWith(name))]));
    if ([...owner.values()].some((owners) => owners.length !== 1)) return whole;
    const own = spends.filter((event) => owner.get(event.data.reserveId)?.[0]?.asset === asset);
    return { ...moneyOfSpends(own), of: own.length > 0 ? "asset" : null, binding: bindingIn(own) };
  }
}

const CURSOR = /^(evt_[0-9A-HJKMNP-TV-Z]{26})#([0-9]+)\+([0-9]+)$/;

/**
 * A page of a unit's generations, begun again once when a journal it is read
 * from was replaced meanwhile. Throws JournalUnreadable when the unit's
 * journal cannot be read, NoSuchPlace when it does not hold `before`,
 * NoSuchUnit when the unit is no longer there.
 */
export function listGenerations(options: ListingOptions, ref: UnitRef, query: ListingQuery): Promise<Generations> {
  return begunAgain((last) => listOnce(options, ref, query, last));
}

async function listOnce(options: ListingOptions, ref: UnitRef, { asset, kind, limit, before }: ListingQuery, last: boolean): Promise<Generations> {
  const { root, reader } = options;
  const dir = unitFolder(root, ref);
  if (dir === null) throw new NoSuchUnit();
  const above = ledgersOf(root, ref).filter(({ unit }) => unitKeyOf(unit) !== unitKeyOf(ref));
  const files = new UnitFiles(root, dir, (file) => options.hashOf(file), (await stepsLock(dir)) !== null);
  const answer: Generations = { unit: unitKeyOf(ref), generations: [], assets: [], earlier: null, malformed: 0, unread: [], unfinished: await unfinishedOf(root, ref) };
  const index = await reader.current(join(dir, JOURNAL_RELATIVE_PATH));
  if (!index && unitFolder(root, ref) === null) throw new NoSuchUnit();
  answer.malformed = index?.malformed ?? 0;
  if (index?.tookPlace) answer.aside = await journalsAside(dir, (await reader.lineAt(index, 0))?.event() ?? null);
  const ledgers: JournalIndex[] = [];
  for (const { unit, file } of above) {
    try {
      const ledger = await reader.current(file);
      if (ledger) ledgers.push(ledger);
    } catch (error) {
      if (!(error instanceof JournalUnreadable) || (error instanceof JournalReplaced && !last)) throw error;
      answer.unread.push(unitKeyOf(unit));
    }
  }

  const [, id, offset, given] = CURSOR.exec(before ?? "") ?? [];
  if (before !== undefined && !index) throw new NoSuchPlace();
  const from = id ? { id, offset: Number(offset) } : null;
  const seen = new Set<string>();
  let bytes = 0;
  let looked = 0;
  let weighed = 0;

  /** A run's lines as its journal is now. One that no longer holds the line the run was met by is another journal, and the page is not told from both. */
  const linesNow = async ({ run, line: met }: Met): Promise<Line[]> => {
    const now = await reader.current(join(dir, JOURNAL_RELATIVE_PATH));
    const lines = now ? (await linesOfSteps(reader, now, [run])).get(run)! : [];
    if (!lines.some(({ offset, event }) => offset === met.offset && event.id === met.event.id)) throw new JournalReplaced("it changed while it was read");
    return lines;
  };

  /** The runs these are, whole, onto the page; true once it is full, `earlier` then saying where to go on. */
  const page = async (met: readonly Met[]): Promise<boolean> => {
    const found = await linesOfSteps(reader, index!, met.map(({ run }) => run));
    const spent = await Promise.all(ledgers.map((ledger) => linesOfSteps(reader, ledger, met.map(({ run }) => run))));
    for (const { run: name, line } of met) {
      let lines = found.get(name)!;
      const live = options.live(name);
      const over = (of: readonly Line[]) => of.some(({ event }) => event.type === "tool-run");
      const held = !over(lines) && (live !== null || await isNameHeld(root, runName(name)));
      // Nobody is at work on it, and the journal as it was read has no end of it: it may have ended since.
      if (!held && !over(lines) && line.event.type === STARTED) lines = await linesNow({ run: name, line });
      // An older run met below its newest line was on a page before.
      if (line.event.type !== STARTED && lines.some((one) => one.offset > line.offset && MET_BY.has(one.event.type))) continue;
      const run = new Run(name, lines.map(({ event }) => event), live, held, answer.unfinished.some(({ step }) => step === name));
      const spends = [lines, ...spent.map((ledger) => ledger.get(name)!)].flatMap((each) => each.map(({ event }) => event).filter(isSpend));
      const shapes = run.shapes.filter((one) => (asset === undefined || one.asset === asset) && (kind === undefined || one.kind === kind));
      for (const [nth, shape] of shapes.entries()) {
        if (line.offset === from?.offset && nth < Number(given)) continue;
        if (answer.generations.length >= limit || bytes > MAX_PAGE_BYTES) {
          answer.earlier = `${line.event.id}#${line.offset}+${nth}`;
          return true;
        }
        const generation = await run.read(shape, files, spends);
        answer.generations.push(generation);
        bytes += Buffer.byteLength(JSON.stringify(generation));
      }
    }
    return false;
  };

  walk: for await (const { lines, next, bytes: read } of index ? backFrom(reader, index, from) : []) {
    const met: Met[] = [];
    for (const line of lines) {
      const run = stepOfEvent(line.event);
      if (run === undefined || seen.has(run)) continue;
      const { type } = line.event;
      if (type === "file-changed") {
        if (!OF_A_CALL.test(run)) continue;
      } else {
        const data = line.event.data as unknown as RunLine;
        // Its first line is its place, and is still to come.
        if (type === "tool-run" && (data as ToolRunData).startedAt !== undefined) continue;
        if (!mayBe(data, { asset, kind })) {
          seen.add(run);
          continue;
        }
      }
      seen.add(run);
      met.push({ run, line });
    }
    for (let i = 0; i < met.length;) {
      const some = met.slice(i, i += Math.max(1, limit - answer.generations.length + 1));
      if (await page(some)) break walk;
    }
    looked += lines.length;
    weighed += read;
    if (next !== null && (looked >= MAX_LINES || weighed >= MAX_LOOKED)) {
      answer.earlier = next;
      break;
    }
  }

  const named = new Map<string, Generation[]>(asset === undefined ? [] : [[asset, []]]);
  for (const generation of answer.generations) if (generation.asset !== null) named.set(generation.asset, [...(named.get(generation.asset) ?? []), generation]);
  const plans = await planTexts(files, [...named.keys()]);
  let texts = 0;
  for (const [name, generations] of [...named].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const one = await assetNow(files, name, generations, plans.get(name) ?? null);
    for (const each of [one.prompt, one.plan]) {
      if (!each?.text) continue;
      texts += Buffer.byteLength(each.text);
      if (texts > MAX_ASSET_TEXTS) each.text = null;
    }
    answer.assets.push(one);
  }
  return answer;
}

/** An asset as it stands. */
async function assetNow(files: UnitFiles, asset: string, generations: readonly Generation[], plan: PlanText | null): Promise<GeneratedAsset> {
  const there = await files.of(asset);
  const kinds = there.map((path) => kindOfAsset(asset, [extensionOf(path)]));
  // A piece's code is where its renders say; any other's prompt has one place.
  const code = generations.find(({ prompt }) => prompt?.path && assetOfPrompt(prompt.path) === null)?.prompt?.path;
  const path = code ?? promptPathOf(asset);
  const revision = isAsset(asset) ? await files.revision(path) : null;
  const prompt = revision === null ? null : { path, revision, text: (await files.read(path, revision)).text };
  return {
    asset, kind: generations[0]?.kind ?? kindOfAsset(asset, there.map(extensionOf)), files: there, revision: there[0] === undefined ? null : await files.revision(there[0]), twin: new Set(kinds).size < kinds.length, prompt,
    plan: plan ? { path: plan.path, text: said(plan.text).text, differs: prompt ? prompt.revision !== revisionOf(plan.text) && prompt.text?.trim() !== plan.text.trim() : null } : null,
  };
}
