// ---------------------------------------------------------------------------
// One render of a film at a time, across processes
// ---------------------------------------------------------------------------
// A film's renders share its units: rendering the film renders its scenes,
// and rendering a scene renders its shots. The gateway already let one render
// of a film run at a time, but it counted its own only, in memory. The agent
// renders from another process (`pva_render_cut`) and so do the stage
// adapters: two of them rendered the same shots twice over, and each then
// pointed the unit at its own result.
//
// The lease is a file in the film, taken with `wx` like the runtime's lock,
// so every process that renders sees it. Its holder touches it every few
// seconds while it renders; a lease nobody touched for LAPSE_MS, or whose
// process is gone, was left by a crash and is taken over. A render is not
// queued behind another: it is refused, and says what is being rendered.
//
// A series' episode shares no unit with another: its lease is its own, in its
// folder (ADR-0116).
//
// The folder it is in is the engine's own (ADR-0088): a link there, or for the
// lease itself, is never gone through, to take it, touch it, read it or give
// it back.
// ---------------------------------------------------------------------------

import { closeSync, lstatSync, lutimesSync, mkdirSync, openSync, rmSync, unlinkSync, writeSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { join } from "node:path";
import { engineFolderSync, makeEngineFolderSync } from "@studio/contracts/src/engine-folder-now.mjs";
import { RENDER_LEASE_PATH } from "@studio/contracts/src/engine-records.mjs";
import { filmPath, projectKind } from "@studio/contracts/src/layout.mjs";
import { readRegularFileSync } from "@studio/contracts/src/read-checked.mjs";
import { FilmError, cutUnitDir, unitKey, unitLabel, type UnitRef } from "./units.js";

/** Where a film keeps what a render in progress needs, beside its units' own. */
const [LEASE_DIR, LEASE_NAME] = RENDER_LEASE_PATH.split("/") as [string, string];
const BEAT_MS = 2_000;
const LAPSE_MS = 20_000;

/**
 * A render that holds a film's lease: what it renders, from when and where,
 * or, when another process has taken the lease and not yet written it, or
 * wrote it with less than this, nothing: all five null (#201). Never some.
 */
export type RenderLease =
  | { /** The unit being rendered, as `film/scene/shot`. */ unit: string; quality: "final" | "preview"; startedAt: string; pid: number; host: string }
  | { unit: null; quality: null; startedAt: null; pid: null; host: null };

type Held = RenderLease & { token: string };

/** `film/scene/shot`, `_` for a level: a unit's key. */
const UNIT_KEY = /^[^/]+\/[^/]+\/[^/]+$/;
/** An ISO time with its zone, as `new Date().toISOString()` writes it. */
const TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** A lease another process has taken and not yet written. */
const TAKING: Held = { token: "", unit: null, quality: null, startedAt: null, pid: null, host: null };

/** What is being rendered, for a sentence: the unit and its quality, or that one is being started. */
function described(lease: RenderLease, who: string, what: "film" | "episode"): string {
  return lease.unit === null
    ? `A render of the ${what} is being started by ${who}`
    : `${lease.unit} is being rendered (${lease.quality}) by ${who} since ${lease.startedAt ?? "a moment ago"}`;
}

/** Whose renders go one at a time: the film a unit is in, or the episode it is; a film by its name alone. */
function holderOf(root: string, of: UnitRef | string): { dir: string; what: "film" | "episode" } {
  if (typeof of === "string") return { dir: filmPath(root, of), what: "film" };
  return projectKind(root, of.channel) === "film" ? { dir: filmPath(root, of.channel), what: "film" } : { dir: cutUnitDir(root, of), what: "episode" };
}

/** Where the lease in `holder` is, looked at now: null when its folder is not there, or is not the holder's own. */
function leaseFile(holder: string): string | null {
  try {
    const dir = engineFolderSync(holder, LEASE_DIR);
    return dir && join(dir, LEASE_NAME);
  } catch {
    return null;
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: there is such a process, and it is someone else's.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The lease on disk when someone still holds it; null when there is none or it was left behind. */
function held(file: string): Held | null {
  let lease: unknown;
  let touched: number;
  try {
    const stat = lstatSync(file);
    // A lease is a file: what else is there is nobody's.
    if (!stat.isFile()) return null;
    touched = stat.mtimeMs;
    lease = JSON.parse(readRegularFileSync(file).toString("utf-8"));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    // Half a lease: its writer is between creating it and filling it, or crashed there.
    try {
      return Date.now() - lstatSync(file).mtimeMs < LAPSE_MS ? { ...TAKING } : null;
    } catch {
      return null;
    }
  }
  // JSON that is no object (`null`, a number) is no lease's: as one half written.
  if (typeof lease !== "object" || lease === null) return Date.now() - touched < LAPSE_MS ? { ...TAKING } : null;
  const raw = lease as Record<string, unknown>;
  if (typeof raw.token !== "string" || typeof raw.unit !== "string" || typeof raw.pid !== "number") return null;
  // Touched long ago, or at a time yet to come, as no holder touches it.
  if (Math.abs(Date.now() - touched) >= LAPSE_MS) return null;
  if (raw.host === hostname() && !alive(raw.pid)) return null;
  // Held, by a process that is there. What it says of its render is passed on
  // only whole: a lease written by hand, or by an older writer, that lacks a
  // quality or a start, or names no unit's key, says nothing (#201).
  const { token, unit, quality, startedAt, pid, host } = raw;
  if (typeof unit !== "string" || !UNIT_KEY.test(unit) || (quality !== "final" && quality !== "preview") ||
      typeof startedAt !== "string" || !TIME.test(startedAt) || Number.isNaN(Date.parse(startedAt)) || typeof host !== "string") {
    return { ...TAKING, token };
  }
  return { token, unit, quality, startedAt, pid: pid as number, host };
}

/** What is being rendered of a film, or of an episode, right now, by any process on this machine; null when nothing is. */
export function readRenderLease(root: string, of: UnitRef | string): RenderLease | null {
  const file = leaseFile(holderOf(root, of).dir);
  const lease = file && held(file);
  if (!lease) return null;
  const { token: _token, ...rest } = lease;
  return rest;
}

/**
 * Render `ref` as the only render of its film, or of its episode, on this
 * machine. Refused, with what is being rendered, when another holds it.
 */
export async function withRenderLease<T>(root: string, ref: UnitRef, quality: "final" | "preview", work: () => Promise<T>): Promise<T> {
  const mine: Held = { token: randomUUID(), unit: unitKey(ref), quality, startedAt: new Date().toISOString(), pid: process.pid, host: hostname() };
  const { dir: holder, what } = holderOf(root, ref);
  mkdirSync(holder, { recursive: true });
  const file = join(makeEngineFolderSync(holder, LEASE_DIR), LEASE_NAME);

  const take = (): boolean => {
    let descriptor: number;
    try {
      descriptor = openSync(file, "wx");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw error;
    }
    try {
      writeSync(descriptor, JSON.stringify(mine));
    } finally {
      closeSync(descriptor);
    }
    return true;
  };

  if (!take()) {
    const other = held(file);
    if (other) {
      const who = other.pid === null ? "another process" : other.pid === process.pid ? "this process" : `another process (${other.pid})`;
      throw new FilmError(`${described(other, who, what)}: ${unitLabel(ref)} is not rendered beside it. Wait for it, or stop it`, "render-in-progress");
    }
    // Left behind by a crash. Of the renders that find it so, one wins the next `wx`.
    try {
      rmSync(file, { recursive: true, force: true });
    } catch { /* another took it over first */ }
    if (!take()) {
      const winner = held(file);
      throw new FilmError(`${winner?.unit ?? "another unit"} is being rendered by another process: ${unitLabel(ref)} is not rendered beside it. Wait for it, or stop it`, "render-in-progress");
    }
  }

  const beat = setInterval(() => {
    try {
      const now = new Date();
      const at = leaseFile(holder);
      if (at) lutimesSync(at, now, now);
    } catch { /* the lease is gone: the render finds out when it ends */ }
  }, BEAT_MS);
  beat.unref();
  try {
    return await work();
  } finally {
    clearInterval(beat);
    const at = leaseFile(holder);
    if (at && held(at)?.token === mine.token) {
      try {
        unlinkSync(at);
      } catch { /* already gone */ }
    }
  }
}
