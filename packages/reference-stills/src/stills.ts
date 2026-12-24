// Asking every provider that is ready, and saving one still: read again from
// its provider, downloaded only from the hosts the provider names, no larger
// than the limit, and a picture by its bytes, whatever the server called it.

import { rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ArchiveError, asDrawn, createHttp, extensionOf, imageSize, Line, MAX_PREVIEW_BYTES, type Asking, type DrawnPicture, type HttpOptions, type PreviewOptions } from "@av/archive-media";
import { guardedFetch } from "@av/public-fetch";
import { filmGrab } from "./film-grab.js";
import { QUERY_FIELDS, type QueryField, type Still, type StillsHttp, type StillsProvider, type StillsQuery } from "./types.js";

export const PROVIDERS: readonly StillsProvider[] = [filmGrab];

/** A still is a picture to look at: larger than this is something else. */
export const MAX_STILL_BYTES = 40 * 1024 * 1024;

/** How long a still's preview is waited for: its site is asked one thing at a time, and what comes after it waits as long. */
export const STILL_PREVIEW_WITHIN_MS = 5_000;

/** The most read of one answer. The largest seen is under 1 MB: ten films of film-grab.com, each with its page. */
export const MAX_ANSWER_BYTES = 4 * 1024 * 1024;

export class StillsError extends Error {
  constructor(readonly code: "empty-query" | "provider-unknown" | "not-ready" | "no-provider" | "no-file" | "bad-answer" | "wrong-type", message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "StillsError";
  }
}

export interface ProviderState {
  id: string;
  label: string;
  site: string;
  ready: boolean;
  searches: readonly QueryField[];
  genres?: readonly string[];
  /** What must be found out first, of one that is not ready. */
  unverified?: readonly string[];
}

export interface StillsFound {
  stills: Still[];
  /** The providers asked, and what of the query each did not look at. */
  asked: { provider: string; ignored: QueryField[] }[];
  /** Those not asked, and why. */
  notAsked: { provider: string; why: string }[];
  /** What a provider says of its own answer. */
  said: { provider: string; message: string }[];
  /** Those that failed: one failing never sinks the others. */
  errors: { provider: string; message: string }[];
}

export interface SavedStill {
  still: Still;
  file: string;
  hash: string;
  bytes: number;
  mime: string;
  width: number;
  height: number;
}

const web = (value: unknown): value is string => typeof value === "string" && /^https?:\/\/\S+$/.test(value);

/** What a provider answered, held to what a still is: a page and a film, or it is not one. */
function checked(provider: StillsProvider, still: Still): Still {
  if (typeof still?.id !== "string" || !still.id || !web(still.pageUrl) || typeof still.film?.title !== "string" || !still.film.title) {
    throw new StillsError("bad-answer", `${provider.label} answered a still with no id, page or film`);
  }
  return { ...still, provider: provider.id };
}

interface Pace {
  /** When the last request was answered, or failed. */
  last: number;
  line: Line;
}
const monotonic = (): number => performance.now();
/** Each site's, by the clock it is told by: the process's own is one for all. */
const paces = new WeakMap<() => number, Map<string, Pace>>();

/**
 * A provider's own pace, one for every `createStills` of a process. What is
 * asked of its site is asked one at a time (`inTurn`), previews after the rest, and each request that
 * leaves, a retry, a redirect and a picture among them (`fetch`), waits from
 * when the one before was answered: when it was only asked for, it may still
 * have been waiting for its connection. It connects only to public addresses.
 */
function paceOf({ site }: StillsProvider, interval: number, { fetch: send, now = monotonic, sleep = delay }: HttpOptions) {
  const sites = paces.get(now) ?? new Map<string, Pace>();
  paces.set(now, sites);
  const pace = sites.get(site) ?? { last: Number.NEGATIVE_INFINITY, line: new Line() };
  sites.set(site, pace);
  const wait = async (): Promise<void> => {
    while (pace.last + interval > now()) await sleep(pace.last + interval - now());
  };
  return {
    fetch: (async (input, init) => {
      await wait();
      try {
        return await (send ?? guardedFetch)(input, init);
      } finally {
        pace.last = now();
      }
    }) as typeof fetch,
    /** The wait is here too, before the request's own time to be answered begins. */
    inTurn: <T>(ask: () => Promise<T>, behind = false): Promise<T> => pace.line.take(ask, { ready: wait, behind }),
  };
}

export function createStills(options: HttpOptions & { registry?: readonly StillsProvider[] }) {
  const { registry = PROVIDERS, ...httpOptions } = options;
  const shared = createHttp(httpOptions);
  /** What a provider is asked with, and saved from: its own hosts and no other, wherever an answer sends it. */
  const reaches = new Map(registry.map((provider) => {
    const pace = provider.minIntervalMs ? paceOf(provider, Math.max(provider.minIntervalMs, httpOptions.minIntervalMs ?? 0), httpOptions) : null;
    const http = pace ? createHttp({ ...httpOptions, fetch: pace.fetch }) : shared;
    const inTurn = pace?.inTurn ?? (<T>(ask: () => Promise<T>, _behind?: boolean) => ask());
    const asking: StillsHttp = { userAgent: http.userAgent, json: (url, more) => inTurn(() => http.json(url, { ...more, allowedHosts: [...provider.hosts], maxBytes: MAX_ANSWER_BYTES })) };
    const download = (url: string, file: string, maxBytes: number, more: Asking = {}) => inTurn(() => http.download(url, file, { ...more, maxBytes, allowedHosts: [...provider.downloadHosts] }), more.behind);
    return [provider, { asking, download }] as const;
  }));
  const isReady = (provider: StillsProvider): boolean => !provider.unverified?.length;
  const whyNot = (provider: StillsProvider): string => `${provider.label} cannot be asked yet. To be found out first: ${provider.unverified!.join("; ")}`;

  const providerOf = (id: string): StillsProvider => {
    const provider = registry.find((one) => one.id === id);
    if (!provider) throw new StillsError("provider-unknown", `there is no provider "${id}" (${registry.map((one) => one.id).join(", ") || "none"})`);
    return provider;
  };

  return {
    providers: (): ProviderState[] => registry.map((provider) => ({
      id: provider.id, label: provider.label, site: provider.site, ready: isReady(provider), searches: provider.searches,
      ...(provider.genres ? { genres: provider.genres } : {}), ...(isReady(provider) ? {} : { unverified: provider.unverified! }),
    })),

    /** Ask the providers that are ready, or those named. One that can look for nothing of the query is not asked. */
    async search(query: StillsQuery, { limit = 12, providers }: { limit?: number; providers?: readonly string[] } = {}): Promise<StillsFound> {
      const given = QUERY_FIELDS.filter((field) => query[field] !== undefined && String(query[field]).trim() !== "");
      if (given.length === 0) throw new StillsError("empty-query", `say what to look for: ${QUERY_FIELDS.join(", ")}`);
      const found: StillsFound = { stills: [], asked: [], notAsked: [], said: [], errors: [] };
      const lists = await Promise.all((providers ? providers.map(providerOf) : registry).map(async (provider): Promise<Still[]> => {
        const sought = given.filter((field) => provider.searches.includes(field));
        if (!isReady(provider)) found.notAsked.push({ provider: provider.id, why: whyNot(provider) });
        else if (sought.length === 0) found.notAsked.push({ provider: provider.id, why: `${provider.label} is searched by ${provider.searches.join(", ")}, and none was given` });
        else {
          found.asked.push({ provider: provider.id, ignored: given.filter((field) => !sought.includes(field)) });
          try {
            const most = Math.min(Math.max(Math.trunc(limit), 1), 50);
            const asked = Object.fromEntries(sought.map((field) => [field, query[field]])) as StillsQuery;
            const { stills, said = [] } = await provider.search(asked, { limit: most }, reaches.get(provider)!.asking);
            const held = stills.slice(0, most).map((still) => checked(provider, still));
            found.said.push(...said.map((message) => ({ provider: provider.id, message })));
            return held;
          } catch (error) {
            found.errors.push({ provider: provider.id, message: error instanceof Error ? error.message : String(error) });
          }
        }
        return [];
      }));
      return { ...found, stills: lists.flat() };
    },

    /**
     * Save the small picture a search gave as a still's `previewUrl`: asked once, at the provider's pace, after the searches
     * and the saves that wait, only from the
     * hosts its pictures are on, and a picture by its bytes. The time it is waited for begins when its turn has come.
     */
    async preview(providerId: string, url: string, { file, maxBytes = MAX_PREVIEW_BYTES, withinMs = STILL_PREVIEW_WITHIN_MS, drawWithinMs, signal }: PreviewOptions): Promise<DrawnPicture> {
      const provider = providerOf(providerId);
      if (!isReady(provider)) throw new StillsError("not-ready", whyNot(provider));
      await reaches.get(provider)!.download(url, file, maxBytes, { withinMs, retries: 0, behind: true, ...(signal ? { signal } : {}) });
      try {
        return await asDrawn(file, { ...(drawWithinMs ? { withinMs: drawWithinMs } : {}), ...(signal ? { signal } : {}) });
      } catch (error) {
        rmSync(file, { force: true });
        throw !signal?.aborted && error instanceof ArchiveError ? new StillsError("wrong-type", `${provider.label}: ${error.message}`, { cause: error.cause }) : error;
      }
    },

    /** Save one still into `dir` as `<name>.<ext>`. Nothing is left there when it is refused. */
    async save(providerId: string, id: string, { dir, name, maxBytes = MAX_STILL_BYTES }: { dir: string; name: string; maxBytes?: number }): Promise<SavedStill> {
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) throw new StillsError("bad-answer", `"${name}" is not a file name (letters, digits, _ -)`);
      const provider = providerOf(providerId);
      if (!isReady(provider)) throw new StillsError("not-ready", whyNot(provider));
      const still = checked(provider, await provider.item(id, reaches.get(provider)!.asking));
      if (!still.imageUrl) throw new StillsError("no-file", `${provider.label} ${id} names no picture`);
      const staged = join(dir, `${name}.download`);
      const got = await reaches.get(provider)!.download(still.imageUrl, staged, maxBytes);
      // The bytes say what it is, not the header: a 200 with a login page is not a still.
      const size = imageSize(staged);
      if (!size) {
        rmSync(staged, { force: true });
        throw new StillsError("wrong-type", `${provider.label} ${id}: what was downloaded is not a picture (sent as ${got.mime || "nothing"})`);
      }
      return { still, file: staged, hash: got.sha256, bytes: got.bytes, ...size };
    },
  };
}

export type Stills = ReturnType<typeof createStills>;

/** The extension of a saved still, by what its bytes are. */
export const stillExtension = (mime: string): string => extensionOf(mime, "https://none.invalid/x.img");
export { ArchiveError };
