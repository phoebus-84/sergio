// ---------------------------------------------------------------------------
// What the hold on a cut stands on is a person's, through the gateway's routes
// ---------------------------------------------------------------------------
// A cut changed outside the studio's tools against a person's lock is held
// until a person keeps it (ADR-0073). The hold stands on two files: the cut's
// record (a unit's artifacts/cut-record.json), which says what was stored,
// and the settings.yaml that sets the operator's `agent.mode`. The gateway's
// file routes write any file of a level, those two among them: with the
// agent's credential, deleting the record, forging it or writing
// `agent: {mode: free}` released a held cut, and the accept route that
// refuses the agent (403 `operator`) was beside the point.
//
// Through the studio's routes the credential is known, so those two are a
// person's: every route that writes, makes, uploads, moves, deletes or
// restores a file asks here first, and the agent's credential is refused a
// change of a cut's record, and a change of a settings.yaml whose result
// changes the mode (one that leaves the mode as it was is the agent's to make,
// so it can still edit other settings). A person's credential is not refused.
// A shell is still not held: this is the gateway's door, not a sandbox.
// ---------------------------------------------------------------------------

import type { FastifyReply, FastifyRequest } from "fastify";
import { randomUUID } from "node:crypto";
import { promises as fs, readFileSync } from "node:fs";
import path from "node:path";
import { parse as parseYaml } from "yaml";
import { agentModeOfFiles } from "@studio/contracts/src/agent-mode.mjs";
import { channelPath, projectKind, seriesPath } from "@studio/contracts/src/layout.mjs";
import { CUT_RECORD_PATH } from "@studio/film";
import { unitAt } from "../events/production-watch.js";
import { originOf } from "./edits.js";

/** A change a route is about to make: the file at `absolute` holds `after`, or is gone (null). */
export interface FileChange {
  absolute: string;
  after: Buffer | string | null;
  /** The path as the request named it, said in the refusal; `absolute` relative to the root when absent. */
  named?: string;
}

/** Why the agent's credential may not make these changes, with the path refused; null when it may, or the credential is a person's. */
export interface OperatorRefusal {
  message: string;
  path: string;
}

const SETTINGS = "settings.yaml";

/** The parts of `absolute` below the library's root, or null when it is not below it. */
function partsOf(root: string, absolute: string): string[] | null {
  const rel = path.relative(path.resolve(root), path.resolve(absolute));
  if (rel === "" || rel.startsWith("..") || path.isAbsolute(rel)) return null;
  return rel.split(path.sep);
}

/** Whether `absolute` is a film unit's cut record. */
export function isCutRecord(root: string, absolute: string): boolean {
  const parts = partsOf(root, absolute);
  const record = CUT_RECORD_PATH.split("/");
  if (!parts || parts.length < record.length + 1) return false;
  if (parts.slice(-record.length).join("/") !== CUT_RECORD_PATH) return false;
  try {
    if (projectKind(root, parts[0]!) !== "film") return false;
    const ref = unitAt(root, parts.slice(0, -record.length).join("/"));
    return ref !== null && ref !== undefined;
  } catch {
    return false;
  }
}

/**
 * The settings files the mode is read from when `absolute` is one of them,
 * nearest first, `absolute` first; null when it is not: a channel's or a
 * film's settings.yaml, and a series' (never a film's scene's).
 */
export function modeSettingsAt(root: string, absolute: string): string[] | null {
  const parts = partsOf(root, absolute);
  if (!parts || parts.at(-1) !== SETTINGS) return null;
  const channel = parts[0]!;
  const channelFile = path.join(channelPath(root, channel), SETTINGS);
  const at = path.resolve(absolute);
  if (at === path.resolve(channelFile)) return [channelFile];
  if (parts.length !== 4) return null;
  try {
    if (projectKind(root, channel) === "film") return null;
    const seriesFile = path.join(seriesPath(root, channel, parts[2]!), SETTINGS);
    return at === path.resolve(seriesFile) ? [seriesFile, channelFile] : null;
  } catch {
    return null;
  }
}

const gone = (file: string): never => {
  throw Object.assign(new Error(`${file} is not there`), { code: "ENOENT" });
};

/** The mode the settings `files` set, with `file` holding `text` (null: gone) instead of what is on disk. */
function modeWith(files: string[], file: string | null, text: string | null): string {
  const read = (candidate: string): string => {
    if (file !== null && path.resolve(candidate) === path.resolve(file)) return text ?? gone(candidate);
    return readFileSync(candidate, "utf-8");
  };
  return agentModeOfFiles(files, parseYaml, read).mode;
}

/**
 * Whether the request's credential may make `changes`: a person's may make
 * any; the agent's is refused a change of a cut's record, and one of a
 * settings.yaml that changes the operator's mode. Asked before anything is
 * changed. The one place the file routes and `PUT …/file/*` ask it.
 */
export function refusedToAgent(
  root: string, request: Pick<FastifyRequest, "principal">, changes: readonly FileChange[],
): OperatorRefusal | null {
  if (originOf(request) === "human") return null;
  for (const change of changes) {
    const named = change.named ?? path.relative(root, change.absolute).split(path.sep).join("/");
    if (isCutRecord(root, change.absolute)) {
      return {
        path: named,
        message: `${named} is the record a cut is held to (ADR-0073): it is a person's to change, not the agent's. Nothing was changed`,
      };
    }
    const files = modeSettingsAt(root, change.absolute);
    if (!files) continue;
    const before = modeWith(files, null, null);
    const text = change.after === null ? null : change.after.toString();
    const after = modeWith(files, change.absolute, text);
    if (before !== after) {
      return {
        path: named,
        message: `${named} would change the operator's agent.mode from ${before} to ${after} (ADR-0073): that is a person's to choose, not the agent's. Nothing was changed`,
      };
    }
  }
  return null;
}

/** The refusal, as the file routes send it: 403 `operator` (level-files.schema.json: FileRefusal). */
export function refuseToAgent(reply: FastifyReply, refusal: OperatorRefusal): FastifyReply {
  return reply.status(403).send({ error: "operator", message: refusal.message, correlationId: randomUUID(), details: { path: refusal.path } });
}

/**
 * The changes a move or a delete of a folder makes to the files that matter
 * here: each cut record and settings.yaml under `from` is gone, and, for a
 * move, is at its place under `to` with the same text. A file that is not a
 * folder is itself.
 */
export async function changesOfTree(from: string, to: string | null): Promise<FileChange[]> {
  const changes: FileChange[] = [];
  const add = async (file: string): Promise<void> => {
    changes.push({ absolute: file, after: null });
    if (to !== null) {
      const text = await fs.readFile(file).catch(() => null);
      changes.push({ absolute: path.join(to, path.relative(from, file)), after: text });
    }
  };
  const stat = await fs.lstat(from).catch(() => null);
  if (!stat) return changes;
  if (!stat.isDirectory()) {
    await add(from);
    return changes;
  }
  const walk = async (dir: string): Promise<void> => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true }).catch(() => [])) {
      const file = path.join(dir, entry.name);
      if (entry.isDirectory()) await walk(file);
      else if (entry.name === SETTINGS || entry.name === path.basename(CUT_RECORD_PATH)) await add(file);
    }
  };
  await walk(from);
  return changes;
}
