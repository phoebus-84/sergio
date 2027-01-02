// ---------------------------------------------------------------------------
// The engine's records of rented machines, on disk (ADR-0060, ADR-0115)
// ---------------------------------------------------------------------------
// What is kept in the library's .render of a machine that is rented: its lease
// (@av/machines), its stop not yet settled, the terms a person was asked to
// approve. They are the engine's alone to write (contracts engine-records.mjs,
// `rentals`), and they say what may be running and what is owed. So a record
// that is there and cannot be read is never "none": it is said, by its file,
// and no rented machine starts until a person has looked at it.
// ---------------------------------------------------------------------------

import { mkdirSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { MachineError, readLeases, type Lease } from "@av/machines";
import { HeldUnread, askHeldTextSync } from "@studio/contracts/src/held-files.mjs";

export const LEASES_RELATIVE = join(".render", "leases");
/** Machines stopped whose cost is not yet settled in every ledger their lease named (rented-ledger.ts). */
export const UNSETTLED_RELATIVE = join(".render", "unsettled");
/** What was last asked of a person for each rented machine (rented-approval.ts). */
export const APPROVALS_RELATIVE = join(".render", "approvals");

const why = (e: unknown): string => (e instanceof Error ? e.message : String(e));
const isGone = (e: unknown): boolean => (e as NodeJS.ErrnoException | null)?.code === "ENOENT";
const shown = (libraryRoot: string, file: string): string => relative(libraryRoot, file).split(sep).join("/");

/** Where the record of `id` is, in a folder of them. */
export const recordAt = (libraryRoot: string, folder: string, id: string): string => join(libraryRoot, folder, `${id.replace(/[^A-Za-z0-9._-]/g, "_")}.json`);

/** Write a record whole: no reader sees half of it. */
export function writeRecord(file: string, record: unknown): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`);
  renameSync(tmp, file);
}

/** A record, or null when there is none. One that is there and is not what `is` says throws, naming it. */
export function readRecord<T>(libraryRoot: string, file: string, is: (value: any) => boolean): T | null {
  let value: unknown;
  try {
    const text = askHeldTextSync("record", file, shown(libraryRoot, file));
    if (text === null) return null;
    value = JSON.parse(text);
    if (!is(value)) throw new Error("it is not a record of its kind");
  } catch (e) {
    if (e instanceof HeldUnread) throw new MachineError("bad-record", e.message);
    throw new MachineError("bad-record", `${shown(libraryRoot, file)} cannot be read: ${why(e)}`);
  }
  return value as T;
}

export interface Records<T> {
  found: T[];
  /** What is there and cannot be read, one line each, by its file. */
  problems: string[];
}

/** Every record of a folder, by its files' names. */
export function readRecords<T>(libraryRoot: string, folder: string, is: (value: any) => boolean): Records<T> {
  const dir = join(libraryRoot, folder);
  let names: string[];
  try {
    names = readdirSync(dir).filter((name) => name.endsWith(".json")).sort();
  } catch (e) {
    return { found: [], problems: isGone(e) ? [] : [`${shown(libraryRoot, dir)} cannot be read: ${why(e)}`] };
  }
  const all: Records<T> = { found: [], problems: [] };
  for (const name of names) {
    try {
      const record = readRecord<T>(libraryRoot, join(dir, name), is);
      if (record !== null) all.found.push(record);
    } catch (e) {
      all.problems.push(why(e));
    }
  }
  return all;
}

/** The leases of the library's machines: those that say which, and what is there and cannot be read. */
export function readLibraryLeases(libraryRoot: string): Records<Lease> {
  let leases: Lease[];
  try {
    leases = readLeases(join(libraryRoot, LEASES_RELATIVE));
  } catch (e) {
    return { found: [], problems: [why(e).replaceAll(libraryRoot + sep, "")] };
  }
  return {
    found: leases.filter((lease) => lease.unreadable === undefined),
    problems: leases.flatMap((lease) => (lease.unreadable === undefined ? [] : [`${shown(libraryRoot, lease.file)} cannot be read: ${lease.unreadable}`])),
  };
}

/** What a person does about a record that cannot be read. */
export const UNREAD_WAY_OUT = "It may name a machine that still runs and bills, or a cost not yet recorded: look for it in the provider's console, then mend that file or take it away";
