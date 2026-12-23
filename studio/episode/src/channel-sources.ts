// ---------------------------------------------------------------------------
// A channel's sources, listed (ADR-0035)
// ---------------------------------------------------------------------------
// Material made once and pinned by the episodes that use it,
// library/<channel>/sources/<name>/. What each is, its README says: the one
// reading of it, for the agent's tools and for the gateway's routes.
// ---------------------------------------------------------------------------

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { load as parseYaml } from "js-yaml";
import { channelPath, sourcePath } from "@studio/contracts/src/layout.mjs";

export const SOURCE_README = "README.md";

export interface SourceInfo {
  name: string;
  title: string | null;
  status: "draft" | "ready" | null;
  procedure: string | null;
  /** Why it cannot be used, when it cannot. */
  problem?: string;
}

/** A source's README frontmatter: kind source, title, status draft|ready, the procedure that makes it. */
export function readSource(libraryRoot: string, channel: string, name: string): SourceInfo {
  const file = join(sourcePath(libraryRoot, channel, name), SOURCE_README);
  if (!existsSync(file)) return { name, title: null, status: null, procedure: null, problem: `no ${SOURCE_README}: a source says what it holds and how to use it` };
  const text = readFileSync(file, "utf-8");
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text);
  let meta: Record<string, unknown> = {};
  try {
    meta = (front ? parseYaml(front[1]!) : {}) as Record<string, unknown> ?? {};
  } catch {
    return { name, title: null, status: null, procedure: null, problem: `${SOURCE_README}'s frontmatter is not YAML` };
  }
  const status = meta.status === "draft" || meta.status === "ready" ? meta.status : null;
  return {
    name,
    title: typeof meta.title === "string" ? meta.title : null,
    status,
    procedure: typeof meta.procedure === "string" ? meta.procedure : null,
    ...(status ? {} : { problem: `${SOURCE_README} has no status (draft or ready)` }),
  };
}

/** Every source of a channel, by name; none when it keeps none. */
export function listSources(libraryRoot: string, channel: string): SourceInfo[] {
  const dir = join(channelPath(libraryRoot, channel), "sources");
  if (!existsSync(dir)) return [];
  const isFolder = (name: string): boolean => statSync(join(dir, name), { throwIfNoEntry: false })?.isDirectory() ?? false;
  return readdirSync(dir).filter((name) => !name.startsWith(".") && isFolder(name)).sort().map((name) => readSource(libraryRoot, channel, name));
}
