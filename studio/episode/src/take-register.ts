// ---------------------------------------------------------------------------
// Registering a synthesized take (avg-dcf.6.6)
// ---------------------------------------------------------------------------
// A speech tool leaves a file; a series reads takes. registerTake makes the
// file a take of artifacts/narration/takes.json: its audio copied to
// assets/takes/<take>.<ext>, hashed and measured, its text and the voice that
// said it recorded, and the take placed in a unit's sequence (the short's
// "recital": titolo, then recita). Then pva_align_take measures its words and
// the compiler lays it out. Nothing is written unless the document is valid,
// and what is goes through the unit's history as one step (ADR-0106).
//
// A take says the file it was registered from (`registeredFrom`): the line of
// narration it is. When the line is spoken again, or another of its results is
// chosen, each take that is the file in place becomes the file that takes its
// place (`takesFollowing`), in the same step. One that does not say it is known
// by its sound, when no other line has the same.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import { existsSync, lstatSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { validateNarrationTakes } from "@studio/contracts/src/narration-takes.mjs";
import { atTheDoors, isRefusal } from "@studio/contracts/src/doors.mjs";
import { takeAway } from "@studio/contracts/src/guarded-write.mjs";
import { OutputRefused, changeOutputs, whereUnitIs, withStaging, type ChangeBy } from "@studio/contracts/src/unit-outputs.mjs";
import { measureSilences } from "./speech-align.js";
import { SYNTHESIS_SUFFIX, TAKES_PATH, synthesisRecordFor } from "./take-align.js";
import type { ModelBinding } from "@studio/contracts/src/model-choice.mjs";
import { validateModelProfile } from "@studio/contracts/src/model-profile.mjs";
import { climbs, isEngineOnly } from "@studio/contracts/src/path-guard.mjs";
import { realPathOfSync } from "@studio/contracts/src/write-place.mjs";
import { readCheckedFile, type ReadCheckedOptions } from "@studio/contracts/src/read-checked.mjs";
import { notWritable } from "./inside.js";

/** The model that spoke this audio and why it, from its synthesis record (ADR-0096); nothing when none says it. */
async function spokenBy(episodeDir: string, hash: string): Promise<{ binding?: ModelBinding }> {
  const binding = (await synthesisRecordFor(episodeDir, hash))?.record.binding;
  return binding !== undefined && validateModelProfile("ModelBinding", binding).length === 0 ? { binding: binding as ModelBinding } : {};
}

/** Why the synthesis record beside a line is not read, when one is there and is no file; null when it is one, or is not there. */
async function recordNotReadOf(episodeDir: string, line: string | undefined): Promise<string | null> {
  if (line === undefined) return null;
  const path = `${stemOf(line)}${SYNTHESIS_SUFFIX}`;
  const file = join(episodeDir, path);
  if (!existsSync(file)) return null;
  return readCheckedFile(episodeDir, file).then(() => null, (error: Error) => `${path} is not read: ${error.message.replaceAll(file, path).replaceAll(realPathOfSync(file), path)}`);
}

/** Where a take's audio is kept: named by its content too, so no other take's file is ever overwritten. */
export const takeAudioPathFor = (takeId: string, hash: string, ext: string) => `assets/takes/${takeId}.${hash.replace(/^sha256:/, "").slice(0, 8)}${ext}`;
const AUDIO = new Set([".wav", ".mp3", ".m4a"]);
/**
 * The longest audio a take is made of, read whole into memory: 256 MiB. A line
 * the engine speaks is 16 bits, mono, at 24 or 44.1 kHz: an hour and a half, or
 * fifty minutes. An audio edit writes 24 bits at 48 kHz: half an hour in mono, a
 * quarter of one in stereo.
 */
const MOST_BYTES = 256 * 1024 * 1024;

export class RegisterTakeError extends Error {
  /** Whether the same may pass asked again. */
  readonly retryable: boolean;
  constructor(readonly code: "bad-audio" | "bad-take" | "line-changed", message: string) {
    super(message);
    this.name = "RegisterTakeError";
    this.retryable = code === "line-changed";
  }
}

export interface RegisterTakeOptions {
  take: string;
  /** The audio a speech tool made, relative to the episode (or absolute, inside it). */
  audio: string;
  /** The written text the take says. */
  text: string;
  /** What the tool was given, when it differs from `text`. */
  spokenText?: string;
  /** ISO 639-1, e.g. "it". */
  language?: string;
  role?: string;
  /** Provenance only: what made the take. */
  voice: { provider: string; model?: string; voiceId?: string; settings?: Record<string, unknown>; direction?: string };
  /**
   * The unit the take plays in: appended to its sequence, or kept in place
   * when already there — unless `position` (0-based) puts it there.
   */
  unit?: { id: string; pauseBefore?: number; position?: number };
  /** Who asked, and the step it is of: the agent, in one of its own, by default. */
  by?: ChangeBy;
  /** For its tests: how the audio is read. */
  read?: Pick<ReadCheckedOptions, "beforeOpen" | "kernelPlace">;
}

export interface RegisteredTake {
  take: Record<string, unknown>;
  /** Relative to the episode. */
  audioPath: string;
  /** The unit's sequence after registering. */
  sequence?: { take: string; pauseBefore?: number }[];
  /** The take was there before, timed, with other audio or text: its timing was dropped. */
  timingDropped: boolean;
  /** Why the synthesis record beside its line was not read, when something is there that is no file: nothing of it is in the take, as the model that spoke. */
  recordNotRead?: string;
}

const sha256 = (bytes: Buffer | string) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
/** A take's id, as the document takes one: checked before it names a file. */
const TAKE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
/** What a file of the engine's, or the unit's document, holds: of the file that is opened, which is never waited on when it is no regular file. */
const readAt = (file: string) => readCheckedFile(dirname(file), file);
/** The unit's document of takes as it is, null for none. What is there and cannot be read is refused as one that is no document of takes is. */
async function readTakes(episodeDir: string): Promise<Buffer | null> {
  const file = join(episodeDir, TAKES_PATH);
  if (!existsSync(file)) return null;
  return readCheckedFile(episodeDir, file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null; // gone since
    throw new RegisterTakeError("bad-take", `${TAKES_PATH} is not read: ${error.message.replaceAll(file, TAKES_PATH).replaceAll(realPathOfSync(file), TAKES_PATH)}`);
  });
}
const jsonText = (doc: unknown) => `${JSON.stringify(doc, null, 2)}\n`;
/** What a content is known by in the unit's history. */
const revisionOf = (bytes: Buffer) => sha256(bytes).slice(7, 23);
/** How often takes.json is read again for a registration when others changed it meanwhile: each time, one of theirs was made. */
const REGISTER_TRIES = 100;

const outside = (base: string, full: string) => {
  const rel = relative(base, full);
  return rel === "" || rel.startsWith("..") || isAbsolute(rel);
};

/** Register (or replace) a take in artifacts/narration/takes.json: over the document as it is when it is written, whoever else registers one. */
export async function registerTake(episodeDir: string, options: RegisterTakeOptions): Promise<RegisteredTake> {
  if (!TAKE_ID.test(options.take)) throw new RegisterTakeError("bad-take", `"${options.take}" is not a take's id: letters, digits, . _ and -, and it begins with a letter or a digit`);
  const root = realpathSync(episodeDir);
  const source = resolve(episodeDir, options.audio);
  if (outside(episodeDir, source) || !existsSync(source) || outside(root, realpathSync(source)) || !statSync(source).isFile()) {
    throw new RegisterTakeError("bad-audio", `${options.audio} is not a file of this episode`);
  }
  const real = realpathSync(source);
  if (isEngineOnly(root, real) || isEngineOnly(resolve(episodeDir), source)) throw new RegisterTakeError("bad-audio", `${options.audio} is in a folder only the engine reads`);
  const ext = extname(source).toLowerCase();
  if (!AUDIO.has(ext)) throw new RegisterTakeError("bad-audio", `${options.audio} is not audio this studio takes (${[...AUDIO].join(", ")})`);

  const takesDir = join(episodeDir, "assets", "takes");
  if (existsSync(takesDir) && outside(root, realpathSync(takesDir))) throw new RegisterTakeError("bad-audio", "assets/takes leads out of this episode");
  // Read once: the bytes hashed are the bytes measured and kept, whatever the speech tool does to its file meanwhile.
  // They are those of the file that was opened, held to the episode then: its path may lead elsewhere since it was checked (ADR-0104).
  const bytes = await readCheckedFile(root, real, { ...options.read, maxBytes: MOST_BYTES }).catch((error: Error) => {
    throw new RegisterTakeError("bad-audio", `${options.audio} is not read: ${error.message.replaceAll(real, options.audio)}`);
  });
  const hash = sha256(bytes);
  const audioPath = takeAudioPathFor(options.take, hash, ext);
  // Asked before anything is made: its own file, and the document (ADR-0104).
  for (const file of [audioPath, TAKES_PATH]) {
    const refused = notWritable(episodeDir, join(episodeDir, file));
    if (refused) throw new RegisterTakeError("bad-audio", refused);
  }
  const { durationSeconds } = await withStaging(episodeDir, async (staging) => {
    const copy = join(staging, `take${ext}`);
    writeFileSync(copy, bytes);
    return measureSilences(copy).catch((error: Error) => {
      throw new RegisterTakeError("bad-audio", `${options.audio} cannot be measured: ${error.message}`);
    });
  });
  const audio = { path: audioPath, hash, durationSeconds: Math.round(durationSeconds * 1000) / 1000 };

  const from = relative(root, real).split(sep).join("/");
  for (let i = 1; ; i += 1) {
    try {
      return await registerOver(episodeDir, options, { bytes, audio, from });
    } catch (error) {
      if (!(error instanceof OutputRefused)) throw error;
      // Something that is no file is where it was: it was taken away.
      if (error.refusal.outcome === "not-a-file" && error.refusal.path === from) throw lineChanged(options);
      if (error.refusal.outcome !== "stale") throw error;
      // The text is what the caller says the sound they named says: of another sound it would be a wrong record.
      if (error.refusal.path === from) throw lineChanged(options);
      // Another took a place in the document since it was read: nothing was written, and it is read again.
      if (i === REGISTER_TRIES) throw error;
    }
  }
}

const lineChanged = ({ audio }: RegisterTakeOptions) => new RegisterTakeError("line-changed", `${audio} has another sound than when it was read: its line was spoken again, or it was changed or taken away. Nothing was registered. Ask again, with the text the new sound says`);

/** Register a take over the document as it is now; refused (`stale`) when that, or the file it is registered from (`from`), is not what was read any more as it is written. */
async function registerOver(episodeDir: string, options: RegisterTakeOptions, { bytes, audio, from }: { bytes: Buffer; audio: { path: string; hash: string; durationSeconds: number }; from: string }): Promise<RegisteredTake> {
  const { hash, path: audioPath } = audio;
  const read = await readTakes(episodeDir);
  const doc: any = read
    ? JSON.parse(read.toString("utf-8"))
    : { apiVersion: "studio.video/v1alpha1", kind: "NarrationTakes", takes: [], units: [] };

  const previous = doc.takes.find((t: { id: string }) => t.id === options.take);
  // From the take's own file, its text or its place is what changes: it is of the line it was.
  const isItsOwn = typeof previous?.audio?.path === "string" && !climbs(previous.audio.path) && reallyAt(episodeDir, previous.audio.path) === from;
  // Named as its own, and it has another by now: it followed its line meanwhile.
  if (previous && !isItsOwn && from === reallyAt(episodeDir, audioPath)) throw lineChanged(options);
  const registeredFrom: string | undefined = isItsOwn ? previous.registeredFrom : from;
  // What the take said before, unless told otherwise — for the same audio only: new audio was made from what the voice was given then.
  const spokenText = options.spokenText !== undefined ? options.spokenText
    : previous?.text === options.text && previous?.audio?.hash === hash ? previous?.spokenText : undefined;
  const language = options.language ?? previous?.language;
  const role = options.role ?? previous?.role;
  // A timing measures one audio saying one text in one language: any of them changed, it no longer holds.
  const timingDropped = !!previous?.timing
    && (previous.audio?.hash !== hash || previous.text !== options.text || previous.language !== language || previous.spokenText !== (spokenText !== options.text ? spokenText : undefined));
  const take: Record<string, unknown> = {
    id: options.take,
    audio,
    text: options.text,
    ...(spokenText !== undefined && spokenText !== options.text ? { spokenText } : {}),
    ...(role !== undefined ? { role } : {}),
    ...(language !== undefined ? { language } : {}),
    voice: { ...options.voice, ...await spokenBy(episodeDir, hash) },
    ...(registeredFrom === undefined ? {} : { registeredFrom }),
    ...(previous?.timing && !timingDropped ? { timing: previous.timing } : {}),
    ...(previous?.source ? { source: previous.source } : {}),
  };
  doc.takes = previous ? doc.takes.map((t: { id: string }) => (t.id === options.take ? take : t)) : [...doc.takes, take];

  let sequence: RegisteredTake["sequence"];
  if (options.unit) {
    let unit = doc.units.find((u: { id: string }) => u.id === options.unit!.id);
    if (!unit) {
      unit = { id: options.unit.id, sequence: [] };
      doc.units.push(unit);
    }
    const at = unit.sequence.findIndex((e: { take: string }) => e.take === options.take);
    const entry = at < 0 ? { take: options.take } : unit.sequence.splice(at, 1)[0];
    if (options.unit.pauseBefore !== undefined) entry.pauseBefore = options.unit.pauseBefore;
    const position = options.unit.position ?? (at < 0 ? unit.sequence.length : at);
    unit.sequence.splice(Math.max(0, Math.min(position, unit.sequence.length)), 0, entry);
    // The first take of a unit starts it; every later one says how long after the one before.
    unit.sequence.forEach((e: { pauseBefore?: number }, i: number) => {
      if (i === 0) delete e.pauseBefore;
      else e.pauseBefore ??= 0;
    });
    sequence = unit.sequence;
  }

  const problems = validateNarrationTakes(doc);
  if (problems.length > 0) {
    throw new RegisterTakeError("bad-take", `${TAKES_PATH} would not be valid: ${problems.map((p: { code: string; path: string; message: string }) => `${p.code} at ${p.path}: ${p.message}`).join("; ")}`);
  }
  // The new file, the document that names it, and the old file gone when nothing names it any more: together, or not at all, each kept.
  const removed = unnamed(episodeDir, doc, [previous?.audio?.path]);
  const links = removed.filter((old) => isLink(episodeDir, old));
  const own = reallyAt(episodeDir, audioPath);
  const gone = removed.filter((old) => !links.includes(old)).map((old) => reallyAt(episodeDir, old));
  // The file it is registered from is still the one read, whether the step counts on it, writes it again or takes it away.
  const asRead = revisionOf(bytes);
  await changeOutputs(episodeDir, [
    ...(from === own || gone.includes(from) ? [] : [{ path: from, put: { as: asRead } }]),
    { path: own, put: { content: bytes }, ...(from === own ? { expected: asRead } : {}) },
    { path: reallyAt(episodeDir, TAKES_PATH), put: { content: Buffer.from(jsonText(doc)) }, expected: read && revisionOf(read) },
    ...gone.map((old) => ({ path: old, put: null, ...(old === from ? { expected: asRead } : {}) })),
  ], options.by, "take");
  // A link is removed as it is, never what it leads to: it holds nothing to keep. One that may not be stays, and nothing names it.
  if (links.length > 0) {
    await atTheDoors(whereUnitIs(episodeDir).root, () => links.forEach((old) => takeAway(join(episodeDir, old)))).catch((error: unknown) => {
      if (!isRefusal(error)) throw error;
    });
  }
  const recordNotRead = await recordNotReadOf(episodeDir, registeredFrom);
  return { take, audioPath, ...(sequence ? { sequence } : {}), timingDropped, ...(recordNotRead ? { recordNotRead } : {}) };
}

/** A file of the episode by where it really is in it: files changed together are named so (`changeTogether`), and a folder may be a link that stays in the episode. */
const reallyAt = (episodeDir: string, path: string) => relative(realPathOfSync(resolve(episodeDir)), realPathOfSync(resolve(episodeDir, path))).split(sep).join("/");

/** Whether a file, or a link, is at a path. */
const isThere = (path: string) => {
  const there = lstatSync(path, { throwIfNoEntry: false });
  return !!there && (there.isFile() || there.isSymbolicLink());
};

/** Those of a take's own files that no take names any more, and that are there, in a folder that is really the episode's (ADR-0104). */
const unnamed = (episodeDir: string, doc: { takes: { audio?: { path?: string } }[] }, paths: readonly unknown[]): string[] =>
  paths.filter((path): path is string => typeof path === "string" && path.startsWith("assets/takes/") && !climbs(path) && !doc.takes.some((take) => take.audio?.path === path)
    && !notWritable(episodeDir, dirname(join(episodeDir, path))) && isThere(join(episodeDir, path)));
const isLink = (episodeDir: string, path: string) => lstatSync(join(episodeDir, path)).isSymbolicLink();

/** What a synthesis record says of the voice, as a take keeps it; `provider` alone when it says no more. */
function voiceOf(record: Record<string, any> | null, before: Record<string, unknown>): Record<string, unknown> {
  if (!record || typeof record.provider !== "string") return before;
  const word = (...values: unknown[]) => values.find((value): value is string => typeof value === "string" && value !== "");
  const model = word(record.model, record.model?.profile, record.model?.repository);
  const voiceId = word(record.voiceId, record.voice?.id, record.speaker, record.requestedVoice, record.voice);
  const direction = word(record.instruct);
  const settings = record.voiceSettings ?? record.sampling;
  const binding = record.binding !== undefined && validateModelProfile("ModelBinding", record.binding).length === 0 ? record.binding : undefined;
  return {
    provider: record.provider, ...(model ? { model } : {}), ...(voiceId ? { voiceId } : {}), ...(direction ? { direction } : {}),
    ...(settings && typeof settings === "object" ? { settings } : {}), ...(binding ? { binding } : {}),
  };
}

export interface NewNarration {
  /** Where the line is, in the unit: `artifacts/narration/n1.wav`. */
  path: string;
  /** The line's file as it is, by its bytes; null when there is none: no take is of it then. */
  replaced: Buffer | null;
  /** What takes its place, with its extension (`.wav`). */
  audio: Buffer;
  extension: string;
  /** Its synthesis record, when it has one: the text it says, the voice, how long it is. */
  record: Record<string, any> | null;
}

export interface FollowingTakes {
  /** The takes, by their ids. */
  takes: string[];
  /** The files that make them the new line: each take's audio, then the document, only while it is as it was read. */
  files: { path: string; content: Buffer; expected?: string }[];
  /** The audio no take names any more. */
  remove: string[];
  /** The takes that may be the line and stay as they are, and why. */
  left: { take: string; why: string }[];
}

/** The takes that stayed as they are, in words. */
export const saidOfLeft = (left: FollowingTakes["left"]): string => left.map(({ take, why }) => `${take}: ${why}`).join("; ");

/** A file's path with no extension: the asset it is. */
const stemOf = (path: string) => path.slice(0, path.length - extname(path).length);

/** The other lines of the unit whose file has these bytes. */
async function othersWith(episodeDir: string, line: string, bytes: Buffer): Promise<string[]> {
  const dir = join(episodeDir, "artifacts", "narration");
  if (!existsSync(dir)) return [];
  const others: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !AUDIO.has(extname(entry.name).toLowerCase())) continue;
    const file = join(entry.parentPath, entry.name);
    const path = relative(episodeDir, file).split(sep).join("/");
    if (path !== line && statSync(file).size === bytes.length && (await readAt(file)).equals(bytes)) others.push(path);
  }
  return others.sort();
}

/**
 * The takes that are a line in place, made the line that takes its place:
 * null when none is. A take is of the line it was registered from, and is the
 * file in place when it has its sound; one that does not say where it is from
 * is known by its sound alone, when no other line has the same. One that may be
 * the line and is not shown to be stays as it is, and is in `left` with the
 * reason. A take keeps its id, its role, its language and its
 * place in its unit; what it says is what the new line was given to say, and
 * its timing, which measured other audio, goes. When the voice was given
 * other words than the written ones, the new ones are what it was given, and
 * the written text stays: nothing says it but a person.
 *
 * Throws RegisterTakeError when they cannot be: nothing else of the unit is.
 */
export async function takesFollowing(episodeDir: string, lines: readonly NewNarration[]): Promise<FollowingTakes | null> {
  const takesFile = join(episodeDir, TAKES_PATH);
  const spoken = lines.filter((line) => !line.replaced?.equals(line.audio)).map((line) => ({ ...line, was: line.replaced && sha256(line.replaced) }));
  if (spoken.length === 0) return null;
  const refused = notWritable(episodeDir, takesFile);
  if (refused) throw new RegisterTakeError("bad-take", refused);
  const read = await readTakes(episodeDir);
  if (!read) return null;
  if (!spoken.some(({ was, path }) => (was && read.includes(was)) || read.includes(`${stemOf(path)}.`))) return null;
  let doc: any;
  try {
    doc = JSON.parse(read.toString("utf-8"));
  } catch {
    throw new RegisterTakeError("bad-take", `${TAKES_PATH} is not JSON`);
  }
  const files = new Map<string, Buffer>();
  const olds: unknown[] = [];
  const takes: string[] = [];
  const left: FollowingTakes["left"] = [];
  for (const take of Array.isArray(doc.takes) ? doc.takes : []) {
    const from = typeof take?.registeredFrom === "string" ? take.registeredFrom : null;
    const line = spoken.find(({ path, was }) => (from === null ? was !== null && was === take?.audio?.hash : stemOf(from) === stemOf(path)));
    if (!line) continue;
    if (take.audio?.hash === sha256(line.audio)) continue; // it is this one already
    if (from !== null && line.was !== take.audio?.hash) {
      left.push({ take: take.id, why: line.was === null ? `it was registered from ${from}, and nothing was there` : `it was registered from ${from}, and its sound is not the one that was there` });
      continue;
    }
    const others = from === null ? await othersWith(episodeDir, line.path, line.replaced!) : [];
    if (others.length > 0) {
      left.push({ take: take.id, why: `it does not say which file it was registered from, and ${[line.path, ...others].join(" and ")} had the same sound` });
      continue;
    }
    const { audio, record } = line;
    const ext = line.extension.toLowerCase();
    if (!AUDIO.has(ext)) throw new RegisterTakeError("bad-audio", `a take is ${[...AUDIO].join(", ")}, and not ${ext || "a file with no extension"}`);
    olds.push(take.audio.path);
    const hash = sha256(audio);
    const path = takeAudioPathFor(take.id, hash, ext);
    files.set(path, audio);
    take.audio = { path, hash, durationSeconds: await lengthOf(episodeDir, line, ext) };
    take.voice = voiceOf(record, take.voice);
    take.registeredFrom = line.path;
    const said = typeof record?.text === "string" && record.text !== "" ? record.text : null;
    if (said !== null && said !== (take.spokenText ?? take.text)) {
      if (take.spokenText === undefined) take.text = said;
      else if (said === take.text) delete take.spokenText;
      else take.spokenText = said;
    }
    delete take.timing;
    delete take.source; // the edit that cut the audio it was
    takes.push(take.id);
  }
  if (takes.length === 0) return left.length > 0 ? { takes, files: [], remove: [], left } : null;
  const problems = validateNarrationTakes(doc);
  if (problems.length > 0) throw new RegisterTakeError("bad-take", `${TAKES_PATH} would not be valid: ${problems.map((p: { code: string; path: string; message: string }) => `${p.code} at ${p.path}: ${p.message}`).join("; ")}`);
  return {
    takes,
    files: [...[...files].map(([path, content]) => ({ path, content })), { path: TAKES_PATH, content: Buffer.from(jsonText(doc)), expected: revisionOf(read) }],
    remove: unnamed(episodeDir, doc, olds).filter((old, i, all) => all.indexOf(old) === i && !isLink(episodeDir, old)),
    left,
  };
}

/** How long a line lasts, to the millisecond: as its record says, else measured. */
async function lengthOf(episodeDir: string, { audio, record }: NewNarration, ext: string): Promise<number> {
  const said = record?.durationSeconds;
  const seconds = typeof said === "number" && said > 0 ? said : await withStaging(episodeDir, async (staging) => {
    const copy = join(staging, `take${ext}`);
    writeFileSync(copy, audio);
    return measureSilences(copy).then((measured) => measured.durationSeconds, () => { throw new RegisterTakeError("bad-audio", "the new line is no sound that can be measured"); });
  });
  return Math.round(seconds * 1000) / 1000;
}

/** What a choice of a result says of the takes (`chooseResult`, contracts generation-results.mjs): those that are it now, and which are not and why. */
export interface TakesChosen {
  takes: string[];
  left: string | null;
}

/**
 * What else changes when another result of a line of narration is put in
 * place: the takes that were the one there become it, in the same step. When
 * they cannot, the line is chosen all the same, and `left` says why, naming no
 * place of the machine. When none is of it, the step still counts on the
 * document as it was read: a take registered meanwhile follows too. Null for
 * any other asset.
 */
export async function takesAlongside({ dir, asset, file, record }: { dir: string; asset: string; file: { path: string; now: string | null; to: string }; record: string | null }): Promise<{ changes: { path: string; put: { content: Buffer } | { as: string } | null; expected?: string | null }[]; said: TakesChosen } | null> {
  if (!asset.startsWith("artifacts/narration/")) return null;
  try {
    const at = join(dir, TAKES_PATH);
    const refused = notWritable(dir, at);
    if (refused) throw new RegisterTakeError("bad-take", refused);
    const path = reallyAt(dir, TAKES_PATH);
    const read = await readTakes(dir);
    const guard = read ? { path, put: { as: revisionOf(read) } } : { path, put: null, expected: null };
    const takes = await takesFollowing(dir, [{
      path: file.path, replaced: file.now === null ? null : await readAt(file.now), audio: await readAt(file.to), extension: extname(file.path),
      record: record === null ? null : JSON.parse((await readAt(record)).toString("utf-8")) as Record<string, any>,
    }]);
    if (!takes) return { changes: [guard], said: { takes: [], left: null } };
    return {
      changes: [
        ...(takes.files.length > 0 ? [] : [guard]),
        ...takes.files.map(({ path, content, expected }) => ({ path: reallyAt(dir, path), put: { content }, ...(expected ? { expected } : {}) })),
        ...takes.remove.map((path) => ({ path: reallyAt(dir, path), put: null })),
      ],
      said: { takes: takes.takes, left: takes.left.length > 0 ? saidOfLeft(takes.left) : null },
    };
  } catch (error) {
    return { changes: [], said: { takes: [], left: error instanceof RegisterTakeError ? error.message : `${TAKES_PATH}, or the line, could not be read` } };
  }
}
