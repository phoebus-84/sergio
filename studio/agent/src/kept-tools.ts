// ---------------------------------------------------------------------------
// What a unit's kept versions take (ADR-0088)
// ---------------------------------------------------------------------------
// What a change replaces is kept in the unit's `.revisions`, whatever its
// size, and nothing removes it by itself. This says how much there is, per
// file, so that a person can decide. Removing any is not a tool.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { join } from "node:path";
import { keptVersions, type KeptVersions } from "@studio/contracts/src/file-revisions.mjs";
import { recoveredFiles, type RecoveredFiles } from "@studio/contracts/src/recovered.mjs";
import { WORKSPACE_PARAMS, workspaceOf } from "./workspace-target.js";

export const KEPT_VERSIONS_TOOL = "pva_kept_versions";

/** How many files the words name; the details hold every one. */
const NAMED = 12;

const size = (bytes: number): string => {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes, at = 0;
  while (value >= 1024 && at < units.length - 1) { value /= 1024; at += 1; }
  return `${at === 0 ? value : value.toFixed(1)} ${units[at]}`;
};
const versions = (count: number) => `${count} ${count === 1 ? "version" : "versions"}`;

/** What the unit keeps of runs that could not put it in place, in words; nothing when there is none. */
export function describeRecovered(recovered: RecoveredFiles): string[] {
  if (recovered.count === 0) return [];
  const { count, bytes, oldest } = recovered;
  return [`${count} ${count === 1 ? "file" : "files"} (${size(bytes)}, the oldest of ${oldest!.slice(0, 10)}) that tools made and could not be put in place: in .cache/recovered/, each run's folder with a files.jsonl that says what each was to be called. None is removed by itself: put back what is wanted, and clear the rest`];
}

export function describeKept(label: string, kept: KeptVersions): string {
  if (kept.count === 0) return `${label} keeps no earlier version of its files`;
  const files = kept.files.slice(0, NAMED).map((file) => `- ${file.path}: ${versions(file.count)}, ${size(file.bytes)}, from ${file.oldest.slice(0, 10)} to ${file.newest.slice(0, 10)}`);
  return [
    `${label} keeps ${versions(kept.count)} of ${kept.files.length} ${kept.files.length === 1 ? "file" : "files"}: ${size(kept.bytes)}. None is removed by itself`,
    ...files, ...(kept.files.length > NAMED ? [`- and ${kept.files.length - NAMED} smaller`] : []),
  ].join("\n");
}

export function registerKeptTools(pi: ExtensionAPI): void {
  pi.registerTool({
    name: KEPT_VERSIONS_TOOL,
    label: "Kept Versions",
    description:
      "How much the earlier versions of a unit's files take: what is replaced or deleted is kept in the unit, whatever its size, so that it can be put back. " +
      "Says how many there are, their size, and for each file its versions, their bytes and the dates of the oldest and the newest; and what the unit's recovered files take, which tools made and could not put in place. " +
      "In a film each level keeps its own: ask the film, the scene and the shot apart. Reads only: it removes nothing.",
    parameters: Type.Object({ ...WORKSPACE_PARAMS }),
    async execute(_id, params) {
      const unit = workspaceOf(process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library"), params);
      const kept = await keptVersions(unit.dir);
      const recovered = await recoveredFiles(unit.dir);
      return { content: [{ type: "text" as const, text: [describeKept(unit.label, kept), ...describeRecovered(recovered)].join("\n") }], details: { ...kept, recovered } };
    },
  });
}
