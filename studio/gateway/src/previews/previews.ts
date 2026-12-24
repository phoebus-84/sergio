// ---------------------------------------------------------------------------
// The small picture of each result of a search, from the engine (ADR-0109)
// ---------------------------------------------------------------------------
// A result of a search of the archives names its picture on its provider's
// host. Whoever shows the results asks the gateway for it instead: when a
// search ends each result is given an address here, whose name is a digest, and
// what it stands for stays in this process. So the one address that can be
// fetched is one a search's own result named.
//
// A picture is fetched when it is first asked for, by its provider's own client
// (@studio/agent/mcp/archives.mjs), which holds where it is asked, its size,
// its pace and that it is a picture; asked by several at once, once. It is
// kept in the engine's own cache in the person's folder, never in the library,
// up to a size and an age.
// ---------------------------------------------------------------------------

import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { ARCHIVE_TOOLS, PREVIEW_PREFIX } from "@studio/contracts/src/archives.mjs";
import type { NamedPreview, PreviewErrorLike, savePreview } from "@studio/agent/mcp/archives.mjs";
import type { PreviewErrorCode, PreviewReason } from "../contracts/types.js";

/** The most the previews kept take on the disk, all together: some thousands of pictures of tens of kB. */
export const MAX_KEPT_BYTES = 256 * 1024 * 1024;
/** How long one is kept from when it was fetched: a site may change it, or take it away. */
export const MAX_KEPT_AGE_MS = 7 * 24 * 3600 * 1000;
/** How many a gateway knows by name, the latest named: more than all the searches whose runs it keeps can have named (tools/tool-runs.ts). */
export const MAX_NAMED = 20_000;
/** The folder is looked through this often, when something is written there; another process may write there too. */
const SWEEP_EVERY_MS = 3600 * 1000;

/** Where the results are in each search's answer, and which archives they are of. */
const RESULTS: Readonly<Record<keyof typeof ARCHIVE_TOOLS, { list: string; of: NamedPreview["of"] }>> = {
  pva_search_media: { list: "candidates", of: "media" },
  pva_search_reference_pictures: { list: "stills", of: "stills" },
};
/** The types a preview has, by the end of the name it is kept under. */
const TYPES = [["png", "image/png"], ["jpg", "image/jpeg"], ["gif", "image/gif"], ["webp", "image/webp"]] as const;
/** What this keeps, whole or in the making: nothing else in the folder is touched. */
const OURS = /^[A-Za-z0-9_-]{43}\.(?:(?:png|jpg|gif|webp)|.+\.part)$/;

const REFUSED: Readonly<Record<PreviewErrorLike["why"], readonly [PreviewErrorCode, string]>> = {
  unavailable: ["PREVIEW_UNAVAILABLE", "did not give this preview"],
  "host-refused": ["PREVIEW_HOST_REFUSED", "names this preview, or sends to it, where its previews are not"],
  "too-large": ["PREVIEW_TOO_LARGE", "answered more than a preview may be"],
  "not-a-picture": ["PREVIEW_NOT_A_PICTURE", "answered what is not a picture that can be shown"],
  "not-started": ["PREVIEW_DRAWING_UNAVAILABLE", "gave a preview that is drawn here, and what draws did not start"],
};

/** Why a preview is not given: said to the client as it is. */
export class PreviewRefused extends Error {
  constructor(readonly status: 404 | 502, readonly code: PreviewErrorCode, message: string, readonly retryable = false, readonly reason?: PreviewReason) {
    super(message);
    this.name = "PreviewRefused";
  }
}

export interface PreviewsOptions {
  /** Where they are kept. */
  dir: string;
  /** The archives whose results come with a picture. */
  shown: () => Promise<ReadonlySet<string>>;
  fetch: typeof savePreview;
  warn: (message: string) => void;
  now?: () => number;
  maxBytes?: number;
  maxAgeMs?: number;
  maxNamed?: number;
}

export interface Preview {
  bytes: Buffer;
  mime: string;
}

/** The engine's own cache, beside the archives' answers, which the tools keep there. */
export const previewsDir = (): string => join(homedir(), ".cache", "sergio", "archive-previews");

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

export class Previews {
  /** What each name stands for, the one named longest ago first. */
  private readonly named = new Map<string, NamedPreview>();
  private readonly fetching = new Map<string, Promise<Preview>>();
  private readonly stopping = new AbortController();
  private readonly now: () => number;
  private readonly most: { bytes: number; ageMs: number; named: number };
  /** What the folder takes, as last looked at and what was written since; null before it was. */
  private taken: number | null = null;
  private sweptAt = 0;
  private saidNotStarted = false;
  private sweeping: Promise<void> = Promise.resolve();

  constructor(private readonly options: PreviewsOptions) {
    this.now = options.now ?? Date.now;
    this.most = { bytes: options.maxBytes ?? MAX_KEPT_BYTES, ageMs: options.maxAgeMs ?? MAX_KEPT_AGE_MS, named: options.maxNamed ?? MAX_NAMED };
  }

  /** What a tool answered, each result of a search with the address of its picture here (`preview`), or null when it has none. */
  async name(tool: string, details: unknown): Promise<unknown> {
    const found = Object.hasOwn(RESULTS, tool) ? RESULTS[tool as keyof typeof RESULTS] : null;
    if (!found || !isObject(details) || !Array.isArray(details[found.list])) return details;
    const shown = await this.options.shown();
    const results = (details[found.list] as unknown[]).map((result) => {
      if (!isObject(result)) return result;
      const { provider } = result;
      const url = result.previewUrl ?? result.clientPreviewUrl;
      const has = typeof provider === "string" && shown.has(provider) && typeof url === "string" && url !== "";
      return { ...result, preview: has ? `${PREVIEW_PREFIX}${this.know({ of: found.of, provider, url })}` : null };
    });
    return { ...details, [found.list]: results };
  }

  private know(preview: NamedPreview): string {
    const id = createHash("sha256").update(JSON.stringify([preview.of, preview.provider, preview.url])).digest("base64url");
    this.named.delete(id);
    this.named.set(id, preview);
    if (this.named.size > this.most.named) this.named.delete(this.named.keys().next().value!);
    return id;
  }

  /** The picture a name stands for: the one kept, or fetched now. Rejects with a PreviewRefused. */
  async read(id: string): Promise<Preview> {
    const preview = this.named.get(id);
    if (!preview) throw new PreviewRefused(404, "PREVIEW_NOT_KNOWN", "No search made since the gateway started names this preview, or many have been made since: search again.");
    let asked = this.fetching.get(id);
    if (!asked) {
      asked = this.keptOrFetched(id, preview).finally(() => this.fetching.delete(id));
      this.fetching.set(id, asked);
    }
    return asked;
  }

  private async keptOrFetched(id: string, preview: NamedPreview): Promise<Preview> {
    const { dir } = this.options;
    for (const [end, mime] of TYPES) {
      const file = join(dir, `${id}.${end}`);
      const at = await stat(file).catch(() => null);
      if (!at?.isFile() || at.mtimeMs + this.most.ageMs < this.now()) continue;
      const bytes = await readFile(file).catch(() => null);
      if (bytes) return { bytes, mime };
    }
    const making = join(dir, `${id}.${randomUUID()}.part`);
    try {
      this.stopping.signal.throwIfAborted();
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const { mime } = await this.options.fetch(preview, { file: making, signal: this.stopping.signal });
      const end = TYPES.find(([, type]) => type === mime)?.[0];
      if (!end) throw new Error(`a preview came as ${mime}`);
      const bytes = await readFile(making);
      await rename(making, join(dir, `${id}.${end}`));
      await this.hold(bytes.length);
      return { bytes, mime };
    } catch (error) {
      await rm(making, { force: true }).catch(() => undefined);
      const { why = "unavailable", retryable = true, reason, message } = error as Partial<PreviewErrorLike>;
      // What is wrong with this installation is said once, and not for each picture.
      if (why !== "not-started" || !this.saidNotStarted) this.options.warn(`a preview of ${preview.provider} was not given: ${message ?? String(error)}`);
      if (why === "not-started") this.saidNotStarted = true;
      const [code, words] = REFUSED[why];
      throw new PreviewRefused(502, code, reason ? `${preview.provider}'s preview is an SVG that was not drawn: ${reason}.` : `${preview.provider} ${words}.`, retryable, reason);
    }
  }

  /** Hold the folder to its bounds after `bytes` more were written there. */
  private async hold(bytes: number): Promise<void> {
    if (this.taken !== null) this.taken += bytes;
    if (this.taken === null || this.taken > this.most.bytes || this.sweptAt + SWEEP_EVERY_MS < this.now()) await this.sweep();
  }

  /** Let go of what is past its age, then of the oldest until what is left is within the size. Never rejects. */
  sweep(): Promise<void> {
    this.sweeping = this.sweeping.then(() => this.swept()).catch((error: unknown) => {
      this.options.warn(`the previews kept could not be looked through: ${error instanceof Error ? error.message : String(error)}`);
    });
    return this.sweeping;
  }

  private async swept(): Promise<void> {
    const { dir } = this.options;
    const now = this.now();
    const names = await readdir(dir).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return []; throw error; });
    const files: { file: string; bytes: number; at: number }[] = [];
    for (const name of names.filter((one) => OURS.test(one))) {
      const file = join(dir, name);
      const found = await stat(file).catch(() => null);
      if (!found?.isFile()) continue;
      // One in the making is another's while it is young: a process that ended left it otherwise.
      const age = now - found.mtimeMs;
      if (age > (name.endsWith(".part") ? SWEEP_EVERY_MS : this.most.ageMs)) await rm(file, { force: true });
      else files.push({ file, bytes: found.size, at: found.mtimeMs });
    }
    files.sort((a, b) => a.at - b.at);
    let taken = files.reduce((sum, { bytes }) => sum + bytes, 0);
    // A little under the bound, so that the next one written does not have the folder looked through again.
    const least = taken > this.most.bytes ? this.most.bytes * 0.9 : this.most.bytes;
    for (const { file, bytes } of files) {
      if (taken <= least) break;
      await rm(file, { force: true });
      taken -= bytes;
    }
    this.taken = taken;
    this.sweptAt = now;
  }

  /** The gateway stops: what is being fetched is told to stop, and waited for. */
  async close(): Promise<void> {
    this.stopping.abort(new Error("the gateway is stopping"));
    await Promise.allSettled(this.fetching.values());
    await this.sweeping;
  }
}
