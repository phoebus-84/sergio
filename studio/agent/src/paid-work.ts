// ---------------------------------------------------------------------------
// What is made for a run is never lost without a word (ADR-0088)
// ---------------------------------------------------------------------------
// A provider answers, the money is spent, and then a picture cannot be
// scaled, a disk is full, a folder is not what it was. One rule for every
// tool, kept here and in the doors every payment goes through (spend.ts's
// `paidCall` and `includedCall`, rented.ts's `runRented`):
//
// - before anything that costs, the run takes its staging in the unit, which
//   proves that it can write there: a refusal then costs nothing;
// - what a provider answers is owed from the moment it answers: its files, or
//   the addresses it gives and the files fetched from them (`fetchOwed`);
// - when the run fails, whatever is owed and was neither put in the unit nor
//   kept already is kept (contracts recovered.mjs), and the answer says of
//   each where it is, or that it is not kept, with what the provider gave to
//   fetch it again, or that it is lost.
//
// A tool that answers for several things at once, each failing on its own,
// puts `answeringFor` around each.
//
// The staging a run takes is the run's until it ends: `withStaging` of
// ./unit-writes.ts gives a folder in it.
// ---------------------------------------------------------------------------

import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync } from "node:fs";
import { rm } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { fetchPublic } from "@av/public-fetch";
import { revisionOf } from "@studio/contracts/src/file-history.mjs";
import { revisionOfFile } from "@studio/contracts/src/file-revisions.mjs";
import { openStaging, rescueOutputs, stagingIn, withStaging as stagedAlone, type ChangeBy, type Output } from "@studio/contracts/src/unit-outputs.mjs";
import { runBy, runContext } from "./run-context.js";

/** One thing made for a run. */
export interface OwedFile {
  /** What it is called where it is not put: a file's name. */
  name: string;
  content?: Uint8Array;
  /** A file already on disk. */
  temporary?: string;
  /** Where the provider has it. */
  address?: string;
}

/** What a provider, or a machine, made for a run. */
export interface Owed {
  /** The unit it was made for. */
  dir: string;
  /** What for, in a few words: "image s3". */
  what: string;
  /** The provider's id of the request. */
  requestId?: string | undefined;
  files: OwedFile[];
}

interface Scope {
  parent: Scope | null;
  owed: Owed[];
  /** The bytes that are in the unit, or kept beside it, by their revision. */
  safe: Set<string>;
  /** Those that could be kept nowhere, with the path each was to have. */
  lost: { path: string; revision?: string | undefined }[];
  /** The run's staging in each unit it works in. */
  desks: Map<string, Promise<{ staging: string; close: () => Promise<void> }>>;
}

const scopes = new AsyncLocalStorage<Scope>();

function* upward(): Generator<Scope> {
  for (let scope = scopes.getStore() ?? null; scope; scope = scope.parent) yield scope;
}

/** What a file's writer tells a run (`ChangeBy`), for it to know what is safe and what is not. */
export function paidSinks(): Pick<ChangeBy, "placed" | "recovered" | "lost"> {
  const scope = scopes.getStore();
  const run = runContext();
  // Nobody answers for the run: it is told as it goes.
  if (!scope) return {
    ...(run?.recovered ? { recovered: (path) => run.recovered!(path) } : {}),
    ...(run?.lost ? { lost: ({ path }) => run.lost!({ file: path }) } : {}),
  };
  const safe = (revision?: string) => { if (revision) for (let at: Scope | null = scope; at; at = at.parent) at.safe.add(revision); };
  return {
    placed: (path, unit, revision) => { safe(revision); run?.placed?.(path, unit, revision); },
    recovered: (path, revision) => { safe(revision); run?.recovered?.(path); },
    lost: ({ path, revision }) => { scope.lost.push({ path, revision }); },
  };
}

/** Something was made for the run in progress, or is being: owed until it is in the unit. Nothing when no run is in progress. */
export function owe(owed: Owed): void {
  scopes.getStore()?.owed.push(owed);
}

/** Have something made for the unit at `dir`, by whoever answers with it: the run's staging taken first, and the answer owed. */
export function madeFor<T>(dir: string, what: string, make: () => Promise<T>): Promise<T> {
  return withStagingTaken([dir], async () => {
    const value = await make();
    owe({ dir, what, files: filesIn(value, what) });
    return value;
  });
}

const sniffed = (bytes: Uint8Array): string => {
  const head = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(12, bytes.byteLength)).toString("latin1");
  if (head.startsWith("RIFF")) return ".wav";
  if (head.startsWith("\xff\xd8")) return ".jpg";
  if (head.startsWith("\x89PNG")) return ".png";
  if (head.startsWith("glTF")) return ".glb";
  if (head.slice(4, 8) === "ftyp") return ".mp4";
  return ".bin";
};
const slug = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "made";
const nameOfAddress = (address: string): string => {
  try { return decodeURIComponent(basename(new URL(address).pathname)); } catch { return "made"; }
};

/**
 * What a provider's answer holds, whatever its shape: the bytes in it, and
 * the addresses of the files it made (`url`); the answer itself, as text,
 * when it holds neither (the timing of words). `sent`, the request, is what
 * an answer that repeats it is told from: a file it was sent is not one it made.
 */
export function filesIn(value: unknown, what: string, sent?: unknown): OwedFile[] {
  const request = sent === undefined ? "" : JSON.stringify(sent);
  const files: OwedFile[] = [];
  const addresses = new Set<string>(); // one file, however often the answer names it
  const seen = new Set<unknown>();
  const walk = (at: unknown, depth: number): void => {
    if (at === null || typeof at !== "object" || depth > 6 || seen.has(at)) return;
    seen.add(at);
    if (at instanceof Uint8Array) {
      if (at.byteLength > 0) files.push({ name: `${slug(what)}${sniffed(at)}`, content: at });
      return;
    }
    for (const [key, one] of Object.entries(at)) {
      if (key === "url" && typeof one === "string" && /^https?:/.test(one)) {
        const named = (at as { fileName?: unknown }).fileName;
        if (addresses.has(one)) continue;
        addresses.add(one);
        const name = typeof named === "string" && named ? basename(named) : nameOfAddress(one);
        if (!request.includes(name)) files.push({ name, address: one });
      } else walk(one, depth + 1);
    }
  };
  walk(value, 0);
  if (files.length === 0 && value !== undefined && value !== null) {
    const text = JSON.stringify(value, null, 2);
    // Kept as it was given, but for what would open an address to whoever reads it.
    if (text && text.length > 2) files.push({ name: `${slug(what)}.answer.json`, content: Buffer.from(saidWithout(text, new Set(text.match(/https?:\/\/[^\s"\\]+/g)))) });
  }
  return files;
}

/** The most a file a provider made may be: 2 GiB, as an archive's download. A video of a minute at 100 Mbit/s, more than models give, is 750 MB. */
export const MOST_OWED_BYTES = 2 * 1024 ** 3;

/**
 * Fetch a file a provider made and gave an address of: what comes is owed, as
 * its address was. The address is the provider's word, so it is asked over
 * https and at a public address alone, every redirect too (ADR-0101).
 */
export async function fetchOwed(address: string, signal?: AbortSignal): Promise<Buffer> {
  const answer = await fetchPublic(address, { maxBytes: MOST_OWED_BYTES, ...(signal ? { signal } : {}) }).catch((error: unknown) => {
    // "fetch failed" is all fetch says when nothing answered: why is in its cause.
    const cause = error instanceof Error ? error.cause as { message?: string; code?: string } | undefined : undefined;
    if (error instanceof Error && error.message === "fetch failed" && (cause?.message || cause?.code)) error.message += `: ${cause.message || cause.code}`;
    errorWithout(error, [address]);
    throw error;
  });
  if (!answer.ok) throw new Error(`HTTP ${answer.status}`);
  const bytes = Buffer.from(await answer.arrayBuffer());
  arrived(bytes, address);
  return bytes;
}

/**
 * A file a provider made has come, by whatever way (its own client's, for
 * one): owed from here by its bytes. `by` is its address, or the name the
 * provider knows it by; `name`, what to call it.
 */
export function arrived(bytes: Uint8Array, by: string | undefined, name?: string): void {
  if (by === undefined) return;
  for (const scope of upward()) {
    for (const owed of scope.owed) {
      for (const file of owed.files) if (file.address === by || (file.address !== undefined && file.name === by)) Object.assign(file, { content: bytes, ...(name ? { name } : {}) });
    }
  }
}

/** A parameter of an address that signs it, or opens it to whoever has it. */
const SIGNS = /sig|token|expire|credential|secret|policy|auth|key|hmac|jwt|access/i;

/**
 * An address as it may be said, for an answer and the journal are kept: its
 * scheme, host and path. What follows (a query, a fragment) and a name before
 * the host can be what opens the file, and are never said: `cut` when there
 * was any, `signed` when it does not answer without.
 */
function sayable(address: string | undefined): { address?: string; cut?: boolean; signed?: boolean } {
  if (address === undefined) return {};
  let url: URL;
  try { url = new URL(address); } catch { return { cut: true, signed: true }; }
  const cut = Boolean(url.search || url.hash || url.username || url.password);
  if (!cut) return { address };
  if (url.username || url.password || [...url.searchParams.keys()].some((name) => SIGNS.test(name))) return { cut, signed: true };
  return { address: `${url.origin}${url.pathname}`, cut };
}

/** What there is to fetch it again with, in words. */
function again(requestId: string | undefined, whole: string | undefined): string {
  const { address, cut, signed } = sayable(whole);
  if (address) return `fetch it again from ${address}${cut ? " (what followed in its address is not kept)" : ""}${requestId ? ` (request ${requestId})` : ""}`;
  if (requestId) return `ask the provider for it again by its request, ${requestId}`;
  return signed ? "it cannot be fetched again: its address was a signed one, which is not kept" : "it is lost: its maker gave nothing to fetch it again with";
}

/** A text that may name one of these addresses, with each as it may be said. */
function saidWithout(text: string, addresses: Iterable<string | undefined>): string {
  let said = text;
  for (const whole of addresses) {
    const { address, cut } = sayable(whole);
    if (cut) said = said.replaceAll(whole!, address ?? "(a signed address)");
  }
  return said;
}

/** The same of an error, of its stack, which a log shows, and of what caused it. */
function errorWithout(error: unknown, addresses: readonly (string | undefined)[], depth = 0): void {
  if (!(error instanceof Error) || depth > 5) return;
  const { message, stack } = error;
  if (saidWithout(message, addresses) !== message) error.message = saidWithout(message, addresses);
  if (stack && saidWithout(stack, addresses) !== stack) error.stack = saidWithout(stack, addresses);
  errorWithout(error.cause, addresses, depth + 1);
}

/** Keep what is owed and is nowhere, and say of each what became of it; of what a writer could keep nowhere too. */
async function settle(scope: Scope): Promise<string[]> {
  const said: string[] = [];
  const run = runContext();
  const { lost: _lost, ...by } = runBy(); // said here, with what the provider gave
  const known = new Map<string, { requestId?: string | undefined; address?: string | undefined }>();
  const say = (file: string, requestId: string | undefined, whole: string | undefined, why: string) => {
    const { address } = sayable(whole);
    said.push(`${file} is NOT kept${why}: ${again(requestId, whole)}`);
    run?.lost?.({ file, ...(requestId ? { requestId } : {}), ...(address ? { address } : {}) });
  };
  for (const { dir, requestId, what, files } of scope.owed) {
    if (files.length === 0) {
      if (requestId) say(what, requestId, undefined, ", and may have been made and charged");
      continue;
    }
    for (const file of files) {
      // One moved from where it was made was put somewhere: in the unit, or beside it.
      if (file.temporary !== undefined && !existsSync(file.temporary)) continue;
      if (file.content === undefined && file.temporary === undefined) {
        say(file.name, requestId, file.address, ", it was not fetched");
        continue;
      }
      const revision = file.content ? revisionOf(Buffer.from(file.content.buffer, file.content.byteOffset, file.content.byteLength)) : await revisionOfFile(file.temporary!);
      if (!known.get(revision)?.address) known.set(revision, { requestId: requestId ?? known.get(revision)?.requestId, address: file.address });
      if (scope.safe.has(revision) || scope.lost.some((one) => one.revision === revision)) continue;
      scope.safe.add(revision); // once, however many hold it
      const [became] = await rescueOutputs(dir, [{ path: file.name, ...(file.content ? { content: file.content } : { temporary: file.temporary! }) }], by);
      if (became!.at === null) say(file.name, requestId, file.address, ` (${became!.why})`);
      else said.push(`${file.name}, made for ${what}, is kept at ${became!.at}`);
    }
  }
  // Those a writer could keep nowhere: it said so, by name; here is what can still be done.
  for (const { path, revision } of scope.lost) {
    const from = revision === undefined ? undefined : known.get(revision);
    if (from || !path.endsWith(".json")) said.push(`${path}: ${again(from?.requestId, from?.address)}`);
    const { address } = sayable(from?.address);
    run?.lost?.({ file: path, ...(from?.requestId ? { requestId: from.requestId } : {}), ...(address ? { address } : {}) });
  }
  return said;
}

export interface Answer { isError?: boolean; content?: { type: string; text?: string }[] }
export const wordsOf = (answer: Answer): string => (Array.isArray(answer.content) ? answer.content : []).map((part) => part?.text ?? "").join("\n");
export const alsoSaying = (answer: Answer, text: string): Answer => ({ ...answer, content: [...(answer.content ?? []), { type: "text", text }] });

/** Do `work` answering for what is made for it: when it fails, by throwing or by saying so, all of that is kept, or said. */
export async function answeringFor<T>(work: () => Promise<T>): Promise<T> {
  const parent = scopes.getStore() ?? null;
  const scope: Scope = { parent, owed: [], safe: new Set(), lost: [], desks: parent?.desks ?? new Map() };
  // Whatever failed may have named an address whole.
  const addresses = () => scope.owed.flatMap(({ files }) => files.map((file) => file.address));
  return scopes.run(scope, async () => {
    try {
      let answer: T = await work();
      if (!(answer as Answer | undefined)?.isError) return answer;
      const failed = answer as Answer;
      if (Array.isArray(failed.content)) answer = { ...failed, content: failed.content.map((part) => (typeof part?.text !== "string" ? part : { ...part, text: saidWithout(part.text, addresses()) })) } as T;
      const said = await settle(scope);
      return said.length > 0 ? alsoSaying(answer as Answer, `What was made for it: ${said.join("; ")}`) as T : answer;
    } catch (error) {
      errorWithout(error, addresses());
      const said = await settle(scope);
      if (said.length > 0 && error instanceof Error) error.message += `. What was made for it: ${said.join("; ")}`;
      throw error;
    } finally {
      if (!parent) await Promise.all([...scope.desks.values()].map((desk) => desk.then(({ close }) => close(), () => undefined)));
    }
  });
}

// ── Staging, taken before anything that costs ───────────────────────────────

function deskIn(scope: Scope, dir: string) {
  const unit = resolve(dir);
  let desk = scope.desks.get(unit);
  if (!desk) {
    desk = openStaging(unit);
    scope.desks.set(unit, desk);
    // One that could not be had is asked for again by the next: what stood in the way may be gone.
    desk.catch(() => scope.desks.delete(unit));
  }
  return desk;
}

/** Do `work`, which costs, once the run has its staging in each of the units at `dirs`: refused before anything is spent where it cannot be had. */
export async function withStagingTaken<T>(dirs: readonly string[], work: () => Promise<T>): Promise<T> {
  const scope = scopes.getStore();
  if (scope) {
    for (const dir of dirs) await deskIn(scope, dir);
    return work();
  }
  const [first, ...rest] = dirs;
  return first === undefined ? work() : stagedAlone(first, () => withStagingTaken(rest, work));
}

/**
 * Do `work` with a folder for what a program writes itself (contracts
 * `withStaging`), in the run's staging. It is removed once the work is done;
 * after a failure it stays until the run ends, for what is in it is owed.
 */
export async function withStaging<T>(dir: string, work: (staging: string) => Promise<T>): Promise<T> {
  const scope = scopes.getStore();
  if (!scope) return stagedAlone(dir, work);
  const staging = await stagingIn(resolve(dir), (await deskIn(scope, dir)).staging);
  const answer = await work(staging);
  await rm(staging, { recursive: true, force: true }).catch(() => undefined);
  return answer;
}

/** Files on disk a machine made for the run, by their folder's names. */
export const oweFiles = (dir: string, what: string, files: readonly Output[], requestId?: string): void =>
  owe({ dir, what, requestId, files: files.map((file) => ({ name: basename(file.path), ...(file.temporary ? { temporary: file.temporary } : { content: Buffer.from(file.content!) }) })) });
