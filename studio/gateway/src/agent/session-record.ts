// ---------------------------------------------------------------------------
// A unit's session with the agent, kept (ADR-0064)
// ---------------------------------------------------------------------------
// What a person and the agent said and did about one production unit — an
// episode, a film, a scene or a shot — kept by the gateway in the unit's own
// folder, `journal/agent-session.jsonl` (layout.mjs: AGENT_SESSION_PATH), one
// entry a line. The file stays with the unit, is there after a restart, and is
// the same whichever agent ran: the agent's own transcript (Pi's session files,
// Claude's) is not read.
//
// The record is fed in one place: SessionFeed, below, turns what the session
// managers publish on the bus's `pi` channel into entries, and the message
// route records a person's message through `append`, and, when the agent
// did not take it, a failed turn-end that `answers` it: that one ends no
// turn, so it is not the feed's to count. Neither depends on a client being
// connected.
//
// Appends for one unit are queued, so they land in the order they were asked
// for and never interleave; each entry's id is a ULID that only increases
// along the file. A line that cannot be read is left out and counted, never
// fatal: the record is evidence, and one bad line must not hide the rest.
// ---------------------------------------------------------------------------

import { statSync } from "node:fs";
import { mkdir, open } from "node:fs/promises";
import { dirname, join } from "node:path";
import { AGENT_SESSION_PATH, episodePath } from "@studio/contracts/src/layout.mjs";
import { isName } from "@studio/contracts/src/unit-address.mjs";
import { ulid } from "@studio/contracts/src/journal.mjs";
import { validateAgentSession } from "@studio/contracts/src/agent-session.mjs";
import type { AgentEntry, EntryId } from "@studio/contracts/bindings/ts/agent-session.ts";
import type { EventBus, EventSubscriber, GatewayEvent } from "../events/bus.js";
import { isAgentSessionRecord } from "@studio/contracts/src/engine-records.mjs";

export type { AgentEntry, EntryId };
export { isName };

/** A unit by its three positions: a channel's episode, or a film's unit with `_` for the level itself. */
export interface UnitRef {
  channel: string;
  series: string;
  episode: string;
}

/** An entry before the record gives it its id and its time: one of the kinds, without `id` and `at`. */
export type NewEntry = Unstamped<AgentEntry>;
type Unstamped<T> = T extends unknown ? Omit<T, "id" | "at"> : never;
/** An entry as the record keeps it: what was asked for, with its id and its time. */
export type Stamped<E extends NewEntry> = E & { id: EntryId; at: string };

/** A page of the record, oldest first. */
export interface RecordPage {
  entries: AgentEntry[];
  /** The page's oldest entry, when older ones exist; null at the record's start and for an empty page. */
  earlier: EntryId | null;
  /** Lines read for this page that could not be: not JSON, or not an entry. */
  skipped: number;
}

export interface PageQuery {
  limit: number;
  before?: EntryId;
  after?: EntryId;
}

export interface SessionRecordOptions {
  /** The library the gateway serves. */
  root: string;
  /** Said when a line of a record could not be read, or an entry could not be written. */
  warn?: (message: string) => void;
  /** Called with each entry once it is on disk, in the order of the record. */
  onAppend?: (ref: UnitRef, entry: AgentEntry) => void;
}

const ID = /^[0-9A-HJKMNP-TV-Z]{26}$/;
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CHUNK = 64 * 1024;

/** `channel/series/episode`: the key a session and the event stream name a unit by. */
export const unitKeyOf = (ref: UnitRef): string => `${ref.channel}/${ref.series}/${ref.episode}`;

/** The unit a key names; null when it is not three names. */
export function unitFromKey(key: string): UnitRef | null {
  const parts = key.split("/");
  if (parts.length !== 3 || parts.some((part) => !isName(part))) return null;
  const [channel, series, episode] = parts as [string, string, string];
  return { channel, series, episode };
}

/**
 * Whether `dir/name` is a unit's record of its session with the agent: the
 * gateway's to append to, never an artifact to open or edit. No listing of a
 * unit's files offers it, and the workspace watcher does not announce it:
 * `session-entry` does. It is read through the unit's session route.
 */
export function isSessionRecord(dir: string, name: string): boolean {
  // Decided with the engine's other records, in one place (#264).
  return isAgentSessionRecord(dir, name);
}

/** The unit's folder when it is in the library, else null. */
export function unitFolder(root: string, ref: UnitRef): string | null {
  if (![ref.channel, ref.series, ref.episode].every(isName)) return null;
  let dir: string;
  try {
    dir = episodePath(root, ref.channel, ref.series, ref.episode);
  } catch {
    // A film's shot outside a scene: `film/_/shot` names nothing.
    return null;
  }
  try {
    return statSync(dir).isDirectory() ? dir : null;
  } catch {
    return null;
  }
}

/** The id after `id` in Crockford base32: the same time, one more. */
function successor(id: string): string {
  const chars = id.split("");
  for (let i = chars.length - 1; i >= 0; i--) {
    const at = CROCKFORD.indexOf(chars[i]!);
    if (at < CROCKFORD.length - 1) {
      chars[i] = CROCKFORD[at + 1]!;
      return chars.join("");
    }
    chars[i] = "0";
  }
  throw new Error(`no id follows ${id}`);
}

/** Lines of a file, last first, each decoded whole (a newline never splits a UTF-8 character). */
async function* linesBackward(file: string): AsyncGenerator<string> {
  let handle;
  try {
    handle = await open(file, "r");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
    throw error;
  }
  try {
    let position = (await handle.stat()).size;
    let carry = Buffer.alloc(0);
    while (position > 0) {
      const size = Math.min(CHUNK, position);
      position -= size;
      const chunk = Buffer.alloc(size);
      await handle.read(chunk, 0, size, position);
      let buffer = carry.length ? Buffer.concat([chunk, carry]) : chunk;
      let end = buffer.length;
      for (let i = buffer.length - 1; i >= 0; i--) {
        if (buffer[i] !== 0x0a) continue;
        if (i + 1 < end) yield buffer.subarray(i + 1, end).toString("utf-8");
        end = i;
      }
      carry = Buffer.from(buffer.subarray(0, end));
      buffer = Buffer.alloc(0);
    }
    if (carry.length) yield carry.toString("utf-8");
  } finally {
    await handle.close();
  }
}

/** The entry a line holds, or null when it holds none. */
function entryOf(line: string): AgentEntry | null | undefined {
  const trimmed = line.trim();
  if (!trimmed) return undefined; // blank: not an entry, not a fault
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return null;
  }
  return validateAgentSession("AgentEntry", value).length === 0 ? (value as AgentEntry) : null;
}

export class SessionRecord {
  private readonly tails = new Map<string, Promise<unknown>>();
  /**
   * What this process knows of each unit's file since it last wrote to it:
   * its size then, and the last id in it. A file of another size was written
   * by someone else (another gateway, a person, git), and is read again.
   */
  private readonly known = new Map<string, { size: number; lastId: string | null }>();

  constructor(private readonly options: SessionRecordOptions) {}

  /** The record's file for a unit, whether or not it exists yet. */
  pathOf(ref: UnitRef): string {
    return join(episodePath(this.options.root, ref.channel, ref.series, ref.episode), AGENT_SESSION_PATH);
  }

  /**
   * Append one entry to a unit's record, after every entry asked for before
   * it. Refused for a unit that is not in the library: the record never makes
   * a unit's folder. `before` is told the entry's id and waited for before it is written.
   */
  append<E extends NewEntry>(ref: UnitRef, entry: E, before?: (id: EntryId) => Promise<void>): Promise<Stamped<E>> {
    const key = unitKeyOf(ref);
    const run = (this.tails.get(key) ?? Promise.resolve()).catch(() => undefined).then(() => this.write(ref, key, entry, before));
    this.tails.set(key, run);
    return run;
  }

  /** Waits until every entry asked for so far for the unit is written (or failed). */
  async flush(ref: UnitRef): Promise<void> {
    await this.tails.get(unitKeyOf(ref))?.catch(() => undefined);
  }

  /** Waits for every unit's pending entries. */
  async close(): Promise<void> {
    await Promise.all([...this.tails.values()].map((tail) => tail.catch(() => undefined)));
  }

  /**
   * A page of a unit's record, oldest first: the latest `limit` entries, the
   * page that ends before `before`, or the oldest `limit` entries after
   * `after` (a full one may not be all: ask again after its last entry). Read from
   * the end of the file, so the latest page costs what it holds, not what the
   * record holds.
   */
  async read(ref: UnitRef, query: PageQuery): Promise<RecordPage> {
    const key = unitKeyOf(ref);
    await this.tails.get(key)?.catch(() => undefined);
    const file = this.pathOf(ref);
    const { limit, before, after } = query;
    const newestFirst: AgentEntry[] = [];
    let skipped = 0;
    let older = false;

    for await (const line of linesBackward(file)) {
      const entry = entryOf(line);
      if (entry === undefined) continue;
      if (entry === null) {
        skipped += 1;
        continue;
      }
      if (after !== undefined) {
        if (entry.id <= after) {
          older = true;
          break;
        }
        newestFirst.push(entry);
        continue;
      }
      if (before !== undefined && entry.id >= before) continue;
      if (newestFirst.length === limit) {
        older = true;
        break;
      }
      newestFirst.push(entry);
    }

    const oldestFirst = newestFirst.reverse();
    const entries = after !== undefined ? oldestFirst.slice(0, limit) : oldestFirst;
    if (skipped > 0) {
      this.options.warn?.(`${file}: ${skipped} line(s) of the agent's session could not be read and were left out`);
    }
    return { entries, earlier: older && entries.length > 0 ? entries[0]!.id : null, skipped };
  }

  private async write<E extends NewEntry>(ref: UnitRef, key: string, fields: E, before?: (id: EntryId) => Promise<void>): Promise<Stamped<E>> {
    const folder = unitFolder(this.options.root, ref);
    if (!folder) throw new Error(`there is no unit ${key} in the library`);
    const file = join(folder, AGENT_SESSION_PATH);
    await mkdir(dirname(file), { recursive: true });

    const handle = await open(file, "a+");
    try {
      const { size } = await handle.stat();
      let known = this.known.get(key);
      // A line someone else left unfinished ends here, so the entry starts on its own.
      let prefix = "";
      if (!known || known.size !== size) {
        if (size > 0) {
          const byte = Buffer.alloc(1);
          await handle.read(byte, 0, 1, size - 1);
          if (byte[0] !== 0x0a) prefix = "\n";
        }
        known = { size, lastId: await lastIdIn(file) };
      }

      const now = Date.now();
      let id = ulid(now);
      if (known.lastId !== null && id <= known.lastId) id = successor(known.lastId);
      const entry: Stamped<E> = { id, at: new Date(now).toISOString(), ...fields };
      const line = `${prefix}${JSON.stringify(entry)}\n`;
      await before?.(id);
      await handle.appendFile(line, "utf-8");
      this.known.set(key, { size: size + Buffer.byteLength(line, "utf-8"), lastId: id });
      try {
        this.options.onAppend?.(ref, entry as AgentEntry);
      } catch { /* a listener's problem, not the record's */ }
      return entry;
    } finally {
      await handle.close();
    }
  }
}

/** The id of the last entry a file holds; null when it holds none. */
async function lastIdIn(file: string): Promise<string | null> {
  for await (const line of linesBackward(file)) {
    const entry = entryOf(line);
    if (entry) return entry.id;
  }
  return null;
}

// ── What the session managers publish, as entries ──────────────────────────

const str = (value: unknown): string | null => (typeof value === "string" && value.trim() ? value : null);

const usd = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

/**
 * What the backend says of a turn's end, when it says it: the session's
 * running cost (`costUsd`), the turn's own (`turnCostUsd`), and how many
 * model round trips the turn took (#214). A backend that says no cost in
 * money (`costKnown: false`, Codex) leaves both costs out: its 0 is no cost.
 */
function spent(data: Record<string, unknown>): { costUsd?: number; turnCostUsd?: number; turns?: number } {
  const known = data.costKnown !== false;
  return {
    ...(known && usd(data.costUsd) ? { costUsd: data.costUsd } : {}),
    ...(known && usd(data.turnCostUsd) ? { turnCostUsd: data.turnCostUsd } : {}),
    ...(Number.isInteger(data.turns) && (data.turns as number) >= 0 ? { turns: data.turns as number } : {}),
  };
}

/**
 * The entry an event of the agent's channel stands for, or null for one the
 * record does not keep. Only the fields named here are read: a tool's input
 * and output, and whatever else a backend sends, never reach the record.
 */
export function entryFromAgentEvent(type: string, data: Record<string, unknown>): NewEntry | null {
  switch (type) {
    case "agent_start": {
      const answers = typeof data.answers === "string" && ID.test(data.answers) ? data.answers : null;
      if (answers) return { kind: "turn-start", origin: "message", answers };
      return { kind: "turn-start", origin: data.origin === "review" ? "review" : "request" };
    }
    case "message_end": {
      const text = str(data.text);
      return text ? { kind: "agent", text, subagent: data.subagent === true } : null;
    }
    case "tool_execution_start": {
      const name = str(data.toolName);
      const toolUseId = str(data.toolUseId);
      return name && toolUseId ? { kind: "tool", name, toolUseId } : null;
    }
    case "tool_execution_end": {
      const toolUseId = str(data.toolUseId);
      return toolUseId ? { kind: "tool-end", toolUseId, failed: data.isError === true } : null;
    }
    case "agent_end": {
      if (data.isError === true) {
        const error = str(data.error) ?? str(data.result) ?? str(data.subtype) ?? "the agent's turn ended on an error";
        return { kind: "turn-end", outcome: "failed", ...spent(data), error };
      }
      return { kind: "turn-end", outcome: "done", ...spent(data) };
    }
    case "agent_error":
      return { kind: "turn-end", outcome: "failed", error: str(data.error) ?? "the agent's session failed" };
    case "agent_cancelled":
      return { kind: "turn-end", outcome: "stopped", ...spent(data) };
    default:
      return null;
  }
}

/**
 * Feeds the record from the bus: every event of the agent's channel that
 * stands for an entry, for a unit the library holds. A turn's end is kept
 * only while a turn is open, so an end the backend repeats (a stopped turn's
 * own result, an error after the session went idle) does not close a turn
 * twice; a session that closes with turns open ends them as failed. An end
 * that counts the sends still waiting (`queued`) leaves no more open than
 * that: sends the agent folded into the turn ended with it.
 *
 * That count cannot tell a send folded into the turn that ended from one
 * still on its way to the agent, so what the agent says or does is taken as
 * evidence that a turn is open: an `agent`, `tool` or `tool-end` entry with no
 * turn open opens one, and the end that follows is kept. No `turn-start` is
 * made up for it: a turn no send began has an end and no start.
 */
export class SessionFeed implements EventSubscriber {
  readonly channels = ["pi" as const];
  private alive = true;
  private readonly open = new Map<string, number>();

  constructor(private readonly record: SessionRecord, private readonly warn: (message: string) => void = () => {}) {}

  attach(bus: EventBus): this {
    bus.subscribe(this);
    return this;
  }

  detach(bus: EventBus): void {
    this.alive = false;
    bus.unsubscribe(this);
  }

  isAlive(): boolean {
    return this.alive;
  }

  close(): void {
    this.alive = false;
  }

  send(event: GatewayEvent): void {
    if (event.channel !== "pi") return;
    const key = event.episodeSlug ?? (typeof event.data.episodeSlug === "string" ? event.data.episodeSlug : null);
    const ref = key ? unitFromKey(key) : null;
    if (!key || !ref) return;

    if (event.type === "session-closed") {
      if ((this.open.get(key) ?? 0) > 0) this.keep(ref, key, { kind: "turn-end", outcome: "failed", error: "the agent's session closed during the turn" });
      this.open.delete(key);
      return;
    }

    const entry = entryFromAgentEvent(event.type, event.data);
    if (!entry) return;
    const open = this.open.get(key) ?? 0;
    if (entry.kind === "turn-start") {
      this.open.set(key, open + 1);
    } else if (entry.kind === "agent" || entry.kind === "tool" || entry.kind === "tool-end") {
      if (open === 0) this.open.set(key, 1);
    } else if (entry.kind === "turn-end") {
      if (open === 0) return;
      // An error ends the session, and with it every turn it had queued.
      const queued = typeof event.data.queued === "number" && event.data.queued >= 0 ? event.data.queued : Infinity;
      this.open.set(key, event.type === "agent_error" ? 0 : Math.min(open - 1, queued));
    }
    this.keep(ref, key, entry);
  }

  /** Appends, saying (never throwing) when the entry could not be written. */
  private keep(ref: UnitRef, key: string, entry: NewEntry): void {
    this.record.append(ref, entry).catch((error: unknown) => {
      this.warn(`the agent's session of ${key} could not be recorded: ${error instanceof Error ? error.message : String(error)}`);
    });
  }
}
