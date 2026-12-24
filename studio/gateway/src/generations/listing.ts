// ---------------------------------------------------------------------------
// How a unit's assets were made, each time (ADR-0105)
// ---------------------------------------------------------------------------
// Nothing is kept for this: a generation is a run, and a run is a step of the
// journal. Its `tool-run` line says the tool, who, what was sent, how it
// ended and for which assets; its `file-changed` lines what it made, by the
// bytes' revision; its spends what it cost; the record beside each file the
// model, the seed and what it was made after. The bytes are in the file, or
// in what the history keeps of it, found by that revision.
//
// A page walks the journal back from its end, a step at the newest of its
// lines, and reads a step whole only when it is one of the page's: its cost is
// the page's length, and a look at the marks the reader keeps of the lines
// (reader.ts), not the journal's bytes.
//
// A step older than its line says less. The agent's runs left no `tool-run`
// line before (contracts 0.27), so one of those is known by the record it
// wrote: its tool, when the record says it, its prompt, its files. What no
// line and no record says is null.
//
// A run in progress: a person's is in this process's memory; the agent's
// holds a name while it works (studio/agent/src/generations.ts). A step that
// began, has no end and nobody at work on it is `unknown`.
// ---------------------------------------------------------------------------

import { readFile, readdir, stat } from "node:fs/promises";
import { join, posix } from "node:path";
import { assetsAsked, generates, runName, type AssetAsked } from "@studio/agent/mcp/made-assets.mjs";
import type { GeneratedAsset, Generation, GenerationReference, GenerationResult, Generations, KeptState } from "@studio/contracts/bindings/ts/generations.ts";
import type { RunAsset, ToolRunData } from "@studio/contracts/bindings/ts/journal-event.ts";
import { EngineFolderRefused } from "@studio/contracts/src/engine-folder.mjs";
import { revisionOf } from "@studio/contracts/src/file-history.mjs";
import { isNameHeld } from "@studio/contracts/src/file-locks.mjs";
import { placeIn } from "@studio/contracts/src/file-place.mjs";
import { keptIdsOf, revisionFile } from "@studio/contracts/src/file-revisions.mjs";
import { assetOfFile, assetOfPrompt, assetOfRecord, isAsset, kindOfAsset, moneyOfSpends, promptPathOf } from "@studio/contracts/src/generation-assets.mjs";
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { unitFolder, unitKeyOf, type UnitRef } from "../agent/session-record.js";
import type { ToolRun } from "../contracts/types.js";
import { JournalUnreadable, stepOfEvent, type JournalEvent, type JournalIndex, type JournalReader } from "../journal/reader.js";
import { isSpend, ledgersOf, linesOfStep } from "./spends.js";
import { planTexts } from "./plan-texts.js";

/** A run of a person's in progress, with the assets it has said it makes. */
export interface LiveRun {
  run: ToolRun;
  assets: readonly RunAsset[];
}

export interface ListingOptions {
  root: string;
  reader: JournalReader;
  /** A file's SHA-256, by its real path: read once while the file stays as it is. */
  hashOf(file: string): Promise<string>;
  /** The person's runs in progress on a unit, latest first. */
  live(ref: UnitRef): LiveRun[];
}

export interface ListingQuery {
  asset?: string | undefined;
  kind?: string | undefined;
  limit: number;
  before?: string | undefined;
}

/** `before` names a place the journal does not hold. */
export class NoSuchPlace extends Error {}

/** The kinds of line a step is met by. */
const MET_BY = new Set(["tool-run", "file-changed"]);
/** How many lines are read at once, walking back. */
const CHUNK = 64;
/** A run's id, and an agent's call's: another step (an edit, a turn, an undo) generates nothing. */
const OF_A_RUN = /^(?:run|step)_/;
/** The most of a record, and of a prompt, that is read to be said. */
const MAX_RECORD = 1024 * 1024;
const MAX_TEXT = 64 * 1024;

interface Met { offset: number; event: JournalEvent }
type Doc = Record<string, unknown>;

const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const doc = (value: unknown): Doc | null => (value && typeof value === "object" && !Array.isArray(value) ? value as Doc : null);
const extensionOf = (path: string): string => posix.extname(path).slice(1);

/** Lines of the journal that a step can be met by, newest first, from the place `from` (its line among them). */
async function* backFrom(reader: JournalReader, index: JournalIndex, from: { id: string; offset: number } | null): AsyncGenerator<Met> {
  if (!index.indexed) {
    // Its lines are not kept (the reader's bound): read from the file's end.
    if (from) {
      const line = await reader.lineAt(index, from.offset);
      const event = line?.id === from.id ? line.event() : null;
      if (!event) throw new NoSuchPlace();
      yield { offset: from.offset, event };
    }
    for await (const line of reader.backwards(index, from?.offset)) {
      const event = line.event();
      if (event && MET_BY.has(event.type)) yield { offset: line.offset, event };
    }
    return;
  }
  let place = index.count - 1;
  if (from) {
    place = index.placeOf(from.id, from.offset);
    if (place < 0) throw new NoSuchPlace();
  }
  while (place >= 0) {
    const places: number[] = [];
    for (; place >= 0 && places.length < CHUNK; place -= 1) if (MET_BY.has(index.kindAt(place))) places.push(place);
    const offsets = places.map((at) => index.offsetAt(at));
    const events = await reader.events(index, places);
    for (const [i, event] of events.entries()) yield { offset: offsets[i]!, event };
  }
}

/** What the files of a unit hold now and what is kept of each: each asked once for a page. */
class Files {
  private readonly places = new Map<string, Promise<{ revision: string | null; ids: Map<string, string>; store: Parameters<typeof revisionFile>[0]; real: string } | null>>();
  private readonly folders = new Map<string, Promise<string[]>>();
  constructor(private readonly options: ListingOptions, readonly dir: string) {}

  private at(path: string) {
    let found = this.places.get(path);
    if (!found) this.places.set(path, found = this.look(path));
    return found;
  }

  private async look(path: string) {
    const place = await placeIn(this.options.root, this.dir, join(this.dir, path));
    if (!place?.key) return null; // it leads out of the unit, through a link
    const file = await stat(place.real).catch(() => null);
    let revision: string | null = null;
    if (file?.isFile()) revision = (await this.options.hashOf(place.real).catch(() => null))?.slice(0, 16) ?? null;
    const ids = await keptIdsOf(place.store).catch((error: unknown) => {
      if (error instanceof EngineFolderRefused) return new Map<string, string>();
      throw error;
    });
    return { revision, ids, store: place.store, real: place.real };
  }

  /** Where the bytes a file held at `revision` are now. */
  async state(path: string, revision: string | null): Promise<KeptState> {
    const now = await this.at(path);
    const inPlace = revision !== null && now?.revision === revision;
    const keptId = inPlace || revision === null ? null : now?.ids.get(revision) ?? null;
    return { path, revision, keptId, available: inPlace || keptId !== null, inPlace };
  }

  /** The text a file held at `revision`; null when it is no longer to be had, or is over `most` bytes. */
  async read(path: string, revision: string, most: number): Promise<string | null> {
    const now = await this.at(path);
    if (!now) return null;
    const id = now.ids.get(revision);
    const file = now.revision === revision ? now.real : id === undefined ? null : (await revisionFile(now.store, id))?.file ?? null;
    if (file === null) return null;
    try {
      return (await stat(file)).size > most ? null : await readFile(file, "utf-8");
    } catch {
      return null; // it went meanwhile
    }
  }

  async revision(path: string): Promise<string | null> {
    return (await this.at(path))?.revision ?? null;
  }

  /** The files of an asset there are now: those of its name in its folder, whatever their extension, and no text or record. */
  async of(asset: string): Promise<string[]> {
    const folder = posix.dirname(asset);
    let names = this.folders.get(folder);
    if (!names) {
      this.folders.set(folder, names = placeIn(this.options.root, this.dir, join(this.dir, folder)).then(
        (place) => (place ? readdir(place.real, { withFileTypes: true }) : []),
      ).then((entries) => entries.filter((entry) => !entry.isDirectory() && !entry.name.startsWith(".")).map((entry) => entry.name).sort(), () => []));
    }
    return (await names).map((name) => `${folder}/${name}`).filter((path) => assetOfFile(path) === asset && !/\.(?:json|txt|md|strudel)$/i.test(path));
  }
}

/** When a run began, from its id when it says it (a person's is a ULID). */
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
    if (named !== null && !found.some((one) => one.path === named)) found.push({ path: named, sha256: text(sha256) });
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

/** A step read whole: the generations it is, one for each asset. */
class Step {
  constructor(private readonly options: ListingOptions, private readonly files: Files, private readonly ledgers: { index: JournalIndex }[]) {}

  async read(run: string, lines: readonly JournalEvent[], live: LiveRun | null): Promise<Generation[]> {
    const end = lines.filter((event) => event.type === "tool-run").at(-1);
    const ended = end?.data as unknown as ToolRunData | undefined;
    const tool = ended?.tool ?? live?.run.tool ?? null;
    if (tool !== null && !generates(tool)) return [];
    const sent = ended?.params ?? live?.run.params ?? null;
    const asked = tool !== null && sent ? assetsAsked(tool, sent as Doc) : [];
    const changed = lines.filter((event) => event.type === "file-changed").map((event) => event.data as { path: string; change: string; revision?: string; origin: string })
      .filter(({ change, revision }) => ["written", "uploaded", "created"].includes(change) && revision !== undefined);
    const made = changed.filter(({ path }) => !path.startsWith("prompts/"));
    // The prompt each asset was made from: as the run's line says it, or, of one with no end, as it wrote it.
    const prompts = new Map<string, NonNullable<RunAsset["prompt"]>>();
    for (const { path, revision } of changed) {
      const asset = assetOfPrompt(path);
      if (asset) prompts.set(asset, { path, revision: revision!, written: true });
    }
    const said: readonly RunAsset[] = ended?.assets ?? live?.assets ?? [];
    for (const { asset, prompt } of said) if (prompt) prompts.set(asset, prompt);

    const records = new Map<string, { path: string; revision: string }>();
    for (const { path, revision } of made) {
      const asset = assetOfRecord(path);
      if (asset) records.set(asset, { path, revision: revision! });
    }
    const known = new Set([...said.map(({ asset }) => asset), ...asked.flatMap(({ asset }) => (asset === null ? [] : [asset])), ...prompts.keys()]);
    // An older run, and one of a workflow, are told by the records they wrote; a workflow that makes several files numbers them.
    if (known.size === 0) for (const asset of records.keys()) known.add(asset);
    const assets: { asset: string; from: string }[] = [];
    const isResult = (asset: string) => made.filter(({ path }) => assetOfFile(path) === asset && assetOfRecord(path) === null);
    for (const asset of known) {
      const numbered = isResult(asset).length > 0 ? [] : [...new Set(made.map(({ path }) => assetOfFile(path)))].filter((one) => one.startsWith(`${asset}-`) && /^\d+$/.test(one.slice(asset.length + 1)) && isResult(one).length > 0);
      if (numbered.length > 0) for (const one of numbered) assets.push({ asset: one, from: asset });
      else assets.push({ asset, from: asset });
    }
    // Of a step that is neither a run's line nor a record's, nothing says that it generated anything.
    if (assets.length === 0 && tool === null) return [];

    const state = await this.state(run, { ended, live, unended: prompts.size > 0 || run.startsWith("run_") });
    const spends = [...lines.filter(isSpend)];
    for (const { index } of this.ledgers) spends.push(...(await linesOfStep(this.options.reader, index, run)).map(({ event }) => event).filter(isSpend));
    const money = this.moneyFor(assets.map(({ asset }) => asset), spends);
    const by = ended?.origin ?? live?.run.origin ?? (changed.some(({ origin }) => origin === "human") || lines.some((event) => event.actor === "human") ? "human" : "agent");
    const at = live?.run.startedAt ?? begunAt(run) ?? lines[0]!.at;
    const endedAt = end?.at ?? null;

    const each = async (named: { asset: string; from: string } | null, ask: AssetAsked | null): Promise<Generation> => {
      const asset = named?.asset ?? null;
      const beside = asset === null ? undefined : records.get(asset) ?? records.get(named!.from);
      const record = beside ? await this.record(beside) : null;
      const results: GenerationResult[] = [];
      const recordState = beside ? await this.files.state(beside.path, beside.revision) : null;
      if (asset !== null) for (const { path, revision } of isResult(asset)) results.push({ ...(await this.files.state(path, revision!)), record: recordState });
      // Made the same as what was there: no line says the file, and the record it wrote does.
      if (results.length === 0 && record) {
        const same = outputOf(record);
        if (same && assetOfFile(same.path) === asset) results.push({ ...(await this.files.state(same.path, same.revision)), record: recordState });
      }
      const params = (ask?.params ?? (tool === null ? doc(record?.again) : null)) as Doc | null;
      const spent = money.get(asset) ?? money.get(null)!;
      return {
        run, asset, kind: kindOfAsset(asset ?? "", results.map(({ path }) => extensionOf(path))),
        tool: tool ?? (/^pva_[a-z0-9_]+$/.test(String(record?.tool)) ? String(record!.tool) : null),
        by, at, endedAt, state, error: ended?.error ?? null,
        prompt: await this.prompt(ask, record, named ? prompts.get(named.from) ?? null : null),
        params: params ? withoutUnit(params) : null, seed: seedOf(record, params), references: referencesOf(record, params),
        binding: doc(record?.binding) ?? doc(spent.binding), reserved: spent.reserved, settled: spent.settled, spendOf: spent.of,
        results,
      };
    };
    const askFor = (asset: string) => asked.find((one) => one.asset === asset) ?? asked.find((one) => one.asset === null && posix.basename(asset) === one.key) ?? null;
    const generations: Generation[] = [];
    for (const named of assets) generations.push(await each(named, askFor(named.from)));
    // Asked for by a name whose folder was never told: a workflow's run that was refused.
    for (const ask of asked) if (ask.asset === null && !assets.some(({ from }) => posix.basename(from) === ask.key)) generations.push(await each(null, ask));
    return generations;
  }

  private async state(run: string, { ended, live, unended }: { ended: ToolRunData | undefined; live: LiveRun | null; unended: boolean }): Promise<Generation["state"]> {
    if (ended) return ended.outcome;
    if (live) return "running";
    if (await isNameHeld(this.options.root, runName(run))) return "running";
    // The agent's, before its runs had a line: its files are put in place last, so it had made them.
    return unended ? "unknown" : "completed";
  }

  private async record({ path, revision }: { path: string; revision: string }): Promise<Doc | null> {
    const kept = await this.files.read(path, revision, MAX_RECORD);
    if (kept === null) return null;
    try {
      return doc(JSON.parse(kept));
    } catch {
      return null;
    }
  }

  private async prompt(ask: AssetAsked | null, record: Doc | null, prompt: NonNullable<RunAsset["prompt"]> | null): Promise<Generation["prompt"]> {
    const inputs = doc(record?.inputs);
    const words = ask?.text ?? (ask?.code !== undefined && prompt ? await this.files.read(prompt.path, prompt.revision, MAX_TEXT) : null)
      ?? text(record?.prompt) ?? text(record?.text) ?? text(inputs?.prompt) ?? text(inputs?.text)
      ?? (prompt ? await this.files.read(prompt.path, prompt.revision, MAX_TEXT) : null);
    const source = doc(record?.source);
    if (prompt) return { text: words, path: prompt.path, revision: prompt.written ? prompt.revision : null, textRevision: prompt.revision };
    // A piece's record says its code by its hash, whoever ran it.
    const code = text(source?.path);
    const hash = /^sha256:([0-9a-f]{16})/.exec(String(source?.hash))?.[1];
    if (code !== null && hash && record?.kind === "MusicRender") return { text: await this.files.read(code, hash, MAX_TEXT), path: code, revision: null, textRevision: hash };
    return words === null ? null : { text: words, path: null, revision: null, textRevision: null };
  }

  /** What each asset of a run cost, when each spend names one (its purpose ends with the asset's name); else the whole run's for each. */
  private moneyFor(assets: readonly string[], spends: readonly JournalEvent[]): Map<string | null, ReturnType<typeof moneyOfSpends> & { of: Generation["spendOf"]; binding: unknown }> {
    const bindingIn = (events: readonly JournalEvent[]) => events.find((event) => event.data.binding !== undefined)?.data.binding;
    const reserved = spends.filter((event) => event.type === "spend-reserved");
    const whole = { ...moneyOfSpends(spends), of: reserved.length === 0 ? null : assets.length > 1 ? "run" as const : "asset" as const, binding: bindingIn(spends) };
    const all = new Map<string | null, typeof whole | (Omit<typeof whole, "of"> & { of: Generation["spendOf"] })>([[null, whole]]);
    if (assets.length < 2) return all;
    const names = assets.map((asset) => ({ asset, name: ` ${posix.basename(asset)}` }));
    const owner = new Map(reserved.map((event) => [event.data.reserveId, names.filter(({ name }) => String(event.data.purpose).endsWith(name))]));
    if (reserved.length === 0 || [...owner.values()].some((owners) => owners.length !== 1)) return all;
    for (const { asset } of names) {
      const own = spends.filter((event) => owner.get(event.data.reserveId)?.[0]?.asset === asset);
      all.set(asset, { ...moneyOfSpends(own), of: own.length > 0 ? "asset" : null, binding: bindingIn(own) });
    }
    return all;
  }
}

const UNIT_WORDS = new Set(["channel", "series", "episode", "film", "scene", "shot"]);
const withoutUnit = (params: Doc): Doc => Object.fromEntries(Object.entries(params).filter(([name]) => !UNIT_WORDS.has(name)));

/** The file a record is of, and what it held, however the record says it. */
function outputOf(record: Doc): { path: string; revision: string } | null {
  const output = doc(record.output);
  const path = text(output?.path) ?? text(record.wav);
  const hash = /^(?:sha256:)?([0-9a-f]{16})[0-9a-f]{48}$/.exec(String(output?.sha256 ?? output?.hash ?? record.wavSha256))?.[1];
  return path !== null && hash ? { path, revision: hash } : null;
}

/** What a line says at once of whether its step can be of an asset; null when the step is to be read to know. */
function concerns(event: JournalEvent, asset: string | undefined): boolean | null {
  if (event.type !== "tool-run") return null;
  const { tool, params, assets } = event.data as unknown as ToolRunData;
  if (!generates(tool)) return false;
  if (asset === undefined) return true;
  const named = assets?.map((one) => one.asset) ?? [];
  const asked = assetsAsked(tool, params as Doc);
  if ([...named, ...asked.map((one) => one.asset)].some((one) => one !== null && (one === asset || asset.startsWith(`${one}-`)))) return true;
  // Its folder was never said: by its files, if it has any.
  return named.length === 0 && asked.some((one) => one.asset === null && (posix.basename(asset) === one.key || posix.basename(asset).startsWith(`${one.key}-`))) ? null : false;
}

const CURSOR = /^(evt_[0-9A-HJKMNP-TV-Z]{26})#([0-9]+)\+([0-9]+)$/;

/** A page of a unit's generations. Throws JournalUnreadable when the unit's journal cannot be read, NoSuchPlace when it does not hold `before`. */
export async function listGenerations(options: ListingOptions, ref: UnitRef, { asset, kind, limit, before }: ListingQuery): Promise<Generations> {
  const { root, reader } = options;
  const dir = unitFolder(root, ref)!;
  const files = new Files(options, dir);
  const answer: Generations = { unit: unitKeyOf(ref), generations: [], assets: [], earlier: null, malformed: 0, unread: [] };
  const index = await reader.current(join(dir, JOURNAL_RELATIVE_PATH));
  answer.malformed = index?.malformed ?? 0;
  const ledgers: { index: JournalIndex }[] = [];
  for (const unit of ledgersOf(root, ref).slice(1)) {
    try {
      const ledger = await reader.current(join(unitFolder(root, unit)!, JOURNAL_RELATIVE_PATH));
      if (ledger) ledgers.push({ index: ledger });
    } catch (error) {
      if (!(error instanceof JournalUnreadable)) throw error;
      answer.unread.push(unitKeyOf(unit));
    }
  }
  const step = new Step(options, files, ledgers);
  const wanted = (one: Generation) => (asset === undefined || one.asset === asset) && (kind === undefined || one.kind === kind);

  const live = new Map(options.live(ref).filter(({ run }) => generates(run.tool)).map((one) => [one.run.id, one]));
  if (before === undefined) {
    for (const one of live.values()) {
      const lines = index ? (await linesOfStep(reader, index, one.run.id)).map(({ event }) => event) : [];
      answer.generations.push(...(await step.read(one.run.id, lines, one)).filter(wanted));
    }
  }

  const [, id, offset, given] = CURSOR.exec(before ?? "") ?? [];
  if (before !== undefined && !index) throw new NoSuchPlace();
  const page: { generation: Generation; at: string }[] = [];
  const seen = new Set<string>(live.keys());
  let skip = Number(given ?? 0);
  walk: for await (const met of index ? backFrom(reader, index, id ? { id, offset: Number(offset) } : null) : []) {
    const drop = skip;
    skip = 0; // of the step the cursor names alone: the first met
    const run = stepOfEvent(met.event);
    if (run === undefined || !OF_A_RUN.test(run) || seen.has(run)) continue;
    const concerned = concerns(met.event, asset);
    if (concerned === false) {
      seen.add(run);
      continue;
    }
    seen.add(run);
    const lines = await linesOfStep(reader, index!, run);
    // Met below its newest line: it was on a page before.
    if (lines.some((line) => line.offset > met.offset && MET_BY.has(line.event.type))) continue;
    const generations = (await step.read(run, lines.map(({ event }) => event), null)).filter(wanted);
    for (const [nth, generation] of generations.entries()) {
      if (nth < drop) continue;
      page.push({ generation, at: `${met.event.id}#${met.offset}+${nth}` });
      if (page.length > limit) break walk;
    }
  }
  if (page.length > limit) answer.earlier = page.pop()!.at;
  answer.generations.push(...page.map(({ generation }) => generation));

  const named = new Map<string, Generation[]>(asset === undefined ? [] : [[asset, []]]);
  for (const generation of answer.generations) if (generation.asset !== null) named.set(generation.asset, [...(named.get(generation.asset) ?? []), generation]);
  const plans = await planTexts(dir, [...named.keys()]);
  for (const [name, generations] of [...named].sort(([a], [b]) => (a < b ? -1 : 1))) answer.assets.push(await assetNow(files, name, generations, plans.get(name) ?? null));
  return answer;
}

/** An asset as it stands. */
async function assetNow(files: Files, asset: string, generations: readonly Generation[], plan: { path: string; text: string } | null): Promise<GeneratedAsset> {
  const there = await files.of(asset);
  const kinds = there.map((path) => kindOfAsset(asset, [extensionOf(path)]));
  // A piece's code is where its renders say; any other's prompt has one place.
  const code = generations.find(({ prompt }) => prompt?.path && assetOfPrompt(prompt.path) === null)?.prompt?.path;
  const path = code ?? promptPathOf(asset);
  const revision = isAsset(asset) ? await files.revision(path) : null;
  const prompt = revision === null ? null : { path, revision, text: await files.read(path, revision, MAX_TEXT) };
  return {
    asset, kind: kindOfAsset(asset, there.map(extensionOf)), files: there, twin: new Set(kinds).size < kinds.length, prompt,
    plan: plan ? { ...plan, differs: prompt ? prompt.revision !== revisionOf(plan.text) && prompt.text?.trim() !== plan.text.trim() : null } : null,
  };
}
