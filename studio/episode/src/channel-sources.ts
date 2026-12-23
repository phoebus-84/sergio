// ---------------------------------------------------------------------------
// A channel's sources, listed (ADR-0035)
// ---------------------------------------------------------------------------
// Material made once and pinned by the episodes that use it,
// library/<channel>/sources/<name>/. What each is, its README says: the one
// reading of it, for the agent's tools and for the gateway's routes.
//
// A README is a file of the source, of a README's size, or it is not read
// (ADR-0099): never a link, a folder or a pipe. A source whose README cannot
// be read is listed with why, and keeps no other from being listed.
// ---------------------------------------------------------------------------

import { constants } from "node:fs";
import { lstat, open, readdir } from "node:fs/promises";
import { join } from "node:path";
import { load as parseYaml } from "js-yaml";
import { channelPath, sourcePath } from "@studio/contracts/src/layout.mjs";
import { linkedSource, sourceLink } from "@studio/contracts/src/source-pins.mjs";

export const SOURCE_README = "README.md";

/** The most a README is read, in bytes. */
const README_LIMIT = 1024 * 1024;

export interface SourceInfo {
  name: string;
  title: string | null;
  status: "draft" | "ready" | null;
  procedure: string | null;
  /** Why it cannot be used, when it cannot. */
  problem?: string;
}

/** The README's text, or why it is not read. */
async function readReadme(file: string): Promise<{ text: string } | { problem: string }> {
  const there = await lstat(file).catch(() => null);
  if (!there) return { problem: `no ${SOURCE_README}: a source says what it holds and how to use it` };
  if (there.isSymbolicLink()) return { problem: `${SOURCE_README} is a link, and is not followed: a source's own file says what it is` };
  if (!there.isFile()) return { problem: `${SOURCE_README} is not a file` };
  let handle;
  try {
    // Not followed, and not waited for, if it was changed for a link or a pipe since it was looked at.
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const now = await handle.stat();
    if (!now.isFile()) return { problem: `${SOURCE_README} is not a file` };
    if (now.size > README_LIMIT) return { problem: `${SOURCE_README} is over ${README_LIMIT / 1024 / 1024} MiB: it says what the source is, it does not hold it` };
    return { text: await handle.readFile("utf-8") };
  } catch (error) {
    return { problem: `${SOURCE_README} cannot be read (${(error as NodeJS.ErrnoException).code ?? "unknown"})` };
  } finally {
    await handle?.close();
  }
}

/** A source's README frontmatter: kind source, title, status draft|ready, the procedure that makes it. */
export async function readSource(libraryRoot: string, channel: string, name: string): Promise<SourceInfo> {
  const none = (problem: string): SourceInfo => ({ name, title: null, status: null, procedure: null, problem });
  const link = sourceLink(libraryRoot, channel, { kind: "channel-source", name });
  if (link) return none(linkedSource(link));
  const read = await readReadme(join(sourcePath(libraryRoot, channel, name), SOURCE_README));
  if ("problem" in read) return none(read.problem);
  const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(read.text);
  let meta: Record<string, unknown> = {};
  try {
    meta = (front ? parseYaml(front[1]!) : {}) as Record<string, unknown> ?? {};
  } catch {
    return none(`${SOURCE_README}'s frontmatter is not YAML`);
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

/** Every source of a channel, by name, one that is a link among them, said so; none when it keeps none. */
export async function listSources(libraryRoot: string, channel: string): Promise<SourceInfo[]> {
  const dir = join(channelPath(libraryRoot, channel), "sources");
  const entries = await readdir(dir, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return [];
    throw error;
  });
  const names = entries.filter((entry) => !entry.name.startsWith(".") && (entry.isDirectory() || entry.isSymbolicLink())).map((entry) => entry.name).sort();
  const sources: SourceInfo[] = [];
  for (const name of names) sources.push(await readSource(libraryRoot, channel, name));
  return sources;
}
