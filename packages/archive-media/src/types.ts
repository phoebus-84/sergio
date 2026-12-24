// What every provider's item becomes: one shape, its licence normalized, the
// provider's own response kept beside it as the evidence anyone can check.

/** `animation`: an inert Lottie JSON; `font`: a WOFF2, WOFF, TTF or OTF file. */
export type MediaType = "image" | "video" | "audio" | "animation" | "font";

/**
 * A licence in one vocabulary:
 * - `public-domain`, with `basis` saying why (PDM-1.0, an institution's flag, NASA…);
 * - `CC0-1.0`, or `CC-<BY|BY-SA|BY-NC|BY-NC-SA|BY-ND|BY-NC-ND>-<version>`;
 * - `provider:<name>` for a provider's own licence (Pexels, Pixabay, Unsplash);
 * - `unknown`: never fetched.
 */
export interface Licence {
  id: string;
  /** For public-domain: why it is (PDM-1.0, "aic:is_public_domain", "NASA media guidelines"…). */
  basis?: string;
  /** Where the licence, or the statement, is written. */
  url?: string;
  attributionRequired: boolean;
  /** What the provider said, as it said it. */
  statement: string;
}

export interface ArchiveRendition {
  /** Stable provider rendition key accepted by fetch({ rendition }). */
  id: string;
  fileUrl: string;
  /** When the rendition is a different medium than the item's default (a Lottie PNG still). */
  mediaType?: MediaType;
  mime?: string;
  width?: number;
  height?: number;
  bytes?: number;
  label?: string;
  /** When fileUrl is a ZIP: the pattern naming the one file inside it that is the medium. */
  zipEntry?: string;
}

export interface ArchiveItem {
  provider: string;
  /** The provider's own id: what `item(provider, id)` takes. */
  id: string;
  mediaType: MediaType;
  title: string;
  creator?: string;
  date?: string;
  /** The holding institution, or the platform the item is from. */
  institution?: string;
  /** The page a person opens to see the item and its licence. */
  landingUrl: string;
  /** The original file: never a thumbnail. Empty in a search result that must be completed by `item`. */
  fileUrl: string;
  previewUrl?: string;
  /** A small picture only this package's client can ask (`preview`), when a viewer cannot: its server wants a header. */
  clientPreviewUrl?: string;
  /** When the file is not the uploaded original, which rendition it is (Freesound's "preview-hq-ogg" without OAuth). */
  rendition?: string;
  /** Alternative provider renditions. The default fileUrl remains the quality-first choice. */
  renditions?: ArchiveRendition[];
  mime?: string;
  width?: number;
  height?: number;
  bytes?: number;
  durationSeconds?: number;
  licence: Licence;
  /** A credit line ready to print: title, creator, institution, licence. */
  attribution: string;
  /** When fileUrl is a ZIP (ambientCG): the pattern naming the one file inside it that is the medium. */
  zipEntry?: string;
  /** Headers the file's host requires (AIC's IIIF wants AIC-User-Agent). */
  fileHeaders?: Record<string, string>;
  /** The provider's response for this item, kept as evidence. */
  raw: unknown;
}

export interface SearchOptions {
  mediaType?: MediaType;
  /** Per provider. Default 10. */
  limit?: number;
}

/**
 * The hosts an address may be at (one that begins with a dot: any under it), or
 * `any-public`: any at a public address. Over https either way, and checked at
 * every redirect.
 */
export type Hosts = readonly string[] | "any-public";

/** The HTTP a provider is given: polite, retried, cached. */
export interface Http {
  /**
   * `allowedHosts`: the only hosts asked, over https, checked at every redirect (a provider is always held
   * to its `hosts`); left out, only the host of `url`. `maxBytes`: the most that is read of an answer,
   * `MAX_ANSWER_BYTES` when left out. `key`: the key the request carries, wherever it is (a provider's is
   * always said): it is sent to the host of `url` alone, and taken out of the answer.
   */
  json(url: string, options?: { headers?: Record<string, string>; cache?: boolean; method?: "GET" | "POST"; body?: unknown; allowedHosts?: Hosts; maxBytes?: number; key?: string }): Promise<unknown>;
  userAgent: string;
  /** Provider-required download accounting, never cached or automatically retried. */
  notify?(url: string, options: { method: "PATCH"; headers?: Record<string, string>; allowedHosts?: Hosts }): Promise<void>;
}

export interface Provider {
  id: string;
  label: string;
  mediaTypes: MediaType[];
  /** The environment variable holding its key; absent for providers with none. */
  keyEnv?: string;
  /** The only hosts it is asked at, over https, at every redirect. */
  hosts: readonly string[];
  /** The only hosts its files are downloaded from; `any-public` for one that gathers what others keep on theirs. */
  downloadHosts: Hosts;
  /** The only hosts its small pictures (`previewUrl`) are shown from, at every redirect. None: it gives no picture to choose by. */
  previewHosts: readonly string[];
  /** The headers that server documents for its small pictures. No key. */
  previewHeaders?(userAgent: string): Record<string, string>;
  /** Where a person looks at it. */
  site: string;
  /** What its one text is: words, or a place on the map (its name, or "lat,lng"). */
  searchedBy: "words" | "place";
  /** The kinds of licence its items can have, as a policy names them (`licenceKind`). */
  licences: readonly string[];
  /** Whether each item says its own, and one that says none is `unknown`; false when what it gives always has the one licence. */
  licencePerItem: boolean;
  /** Called only after policy/quality checks, immediately before download. */
  beforeDownload?(item: ArchiveItem, http: Http, key?: string): Promise<void>;
  search(query: string, options: Required<SearchOptions>, http: Http, key?: string): Promise<ArchiveItem[]>;
  /** The authoritative record, read again at fetch time. */
  item(id: string, http: Http, key?: string): Promise<ArchiveItem>;
}
