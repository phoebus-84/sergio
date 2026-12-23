// Asking every provider that is ready, and saving one still: read again from
// its provider, downloaded only from the hosts the provider names, no larger
// than the limit, and a picture by its bytes, whatever the server called it.

import { rmSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { ArchiveError, createHttp, extensionOf, imageSize, type HttpOptions } from "@av/archive-media";
import { filmGrab } from "./film-grab.js";
import { QUERY_FIELDS, type QueryField, type Still, type StillsProvider, type StillsQuery } from "./types.js";

export const PROVIDERS: readonly StillsProvider[] = [filmGrab];

/** A still is a picture to look at: larger than this is something else. */
export const MAX_STILL_BYTES = 40 * 1024 * 1024;

export class StillsError extends Error {
  constructor(readonly code: "empty-query" | "provider-unknown" | "not-ready" | "no-provider" | "no-file" | "bad-answer" | "wrong-type", message: string) {
    super(message);
    this.name = "StillsError";
  }
}

export interface ProviderState {
  id: string;
  label: string;
  site: string;
  ready: boolean;
  searches: readonly QueryField[];
  /** What must be found out first, of one that is not ready. */
  unverified?: readonly string[];
}

export interface StillsFound {
  stills: Still[];
  /** The providers asked, and what of the query each did not look at. */
  asked: { provider: string; ignored: QueryField[] }[];
  /** Those not asked, and why. */
  notAsked: { provider: string; why: string }[];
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

/** When each provider may be asked next, by the clock it is told by: the process's own is one for all. */
const nextTurns = new WeakMap<() => number, Map<string, number>>();

/**
 * A provider's own pace, held where a request leaves: a search, a still read
 * again, a retry, a redirect and a picture all wait their turn, and so do two
 * `createStills` of one process.
 */
function paced(provider: StillsProvider, { fetch: send, now = Date.now, sleep = delay }: HttpOptions): typeof fetch {
  const turns = nextTurns.get(now) ?? new Map<string, number>();
  nextTurns.set(now, turns);
  return async (input, init) => {
    const turn = Math.max(now(), turns.get(provider.id) ?? 0);
    turns.set(provider.id, turn + provider.minIntervalMs!);
    if (turn > now()) await sleep(turn - now());
    init?.signal?.throwIfAborted();
    return (send ?? fetch)(input, init);
  };
}

export function createStills(options: HttpOptions & { registry?: readonly StillsProvider[] }) {
  const { registry = PROVIDERS, ...httpOptions } = options;
  const shared = createHttp(httpOptions);
  const https = new Map(registry.map((provider) => [provider, provider.minIntervalMs ? createHttp({ ...httpOptions, minIntervalMs: Math.max(provider.minIntervalMs, httpOptions.minIntervalMs ?? 0), fetch: paced(provider, httpOptions) }) : shared]));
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
      ...(isReady(provider) ? {} : { unverified: provider.unverified! }),
    })),

    /** Ask the providers that are ready, or those named. One that can look for nothing of the query is not asked. */
    async search(query: StillsQuery, { limit = 12, providers }: { limit?: number; providers?: readonly string[] } = {}): Promise<StillsFound> {
      const given = QUERY_FIELDS.filter((field) => query[field] !== undefined && String(query[field]).trim() !== "");
      if (given.length === 0) throw new StillsError("empty-query", `say what to look for: ${QUERY_FIELDS.join(", ")}`);
      const found: StillsFound = { stills: [], asked: [], notAsked: [], errors: [] };
      const lists = await Promise.all((providers ? providers.map(providerOf) : registry).map(async (provider): Promise<Still[]> => {
        const sought = given.filter((field) => provider.searches.includes(field));
        if (!isReady(provider)) found.notAsked.push({ provider: provider.id, why: whyNot(provider) });
        else if (sought.length === 0) found.notAsked.push({ provider: provider.id, why: `${provider.label} is searched by ${provider.searches.join(", ")}, and none was given` });
        else {
          found.asked.push({ provider: provider.id, ignored: given.filter((field) => !sought.includes(field)) });
          try {
            const most = Math.min(Math.max(Math.trunc(limit), 1), 50);
            const asked = Object.fromEntries(sought.map((field) => [field, query[field]])) as StillsQuery;
            return (await provider.search(asked, { limit: most }, https.get(provider)!)).slice(0, most).map((still) => checked(provider, still));
          } catch (error) {
            found.errors.push({ provider: provider.id, message: error instanceof Error ? error.message : String(error) });
          }
        }
        return [];
      }));
      return { ...found, stills: lists.flat() };
    },

    /** Save one still into `dir` as `<name>.<ext>`. Nothing is left there when it is refused. */
    async save(providerId: string, id: string, { dir, name, maxBytes = MAX_STILL_BYTES }: { dir: string; name: string; maxBytes?: number }): Promise<SavedStill> {
      if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(name)) throw new StillsError("bad-answer", `"${name}" is not a file name (letters, digits, _ -)`);
      const provider = providerOf(providerId);
      if (!isReady(provider)) throw new StillsError("not-ready", whyNot(provider));
      const http = https.get(provider)!;
      const still = checked(provider, await provider.item(id, http));
      if (!still.imageUrl) throw new StillsError("no-file", `${provider.label} ${id} names no picture`);
      const staged = join(dir, `${name}.download`);
      const got = await http.download(still.imageUrl, staged, { maxBytes, allowedHosts: [...provider.downloadHosts] });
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
