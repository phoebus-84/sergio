// What a provider of stills is asked and answers. A still is a frame of
// somebody's film: it is found to be looked at, and nothing here says, or
// can say, that it may be used.

import type { ArchiveHttp } from "@av/archive-media";

/** What to look for: at least one. */
export interface StillsQuery {
  /** Words: what is seen, a mood, anything the provider searches by. */
  words?: string;
  film?: string;
  director?: string;
  cinematographer?: string;
  year?: number;
  genre?: string;
}

export const QUERY_FIELDS = ["words", "film", "director", "cinematographer", "year", "genre"] as const satisfies readonly (keyof StillsQuery)[];
export type QueryField = (typeof QUERY_FIELDS)[number];

/** The film a still is of, as far as the provider says. */
export interface FilmCredits {
  title: string;
  director?: string;
  cinematographer?: string;
  year?: number;
}

export interface Still {
  provider: string;
  /** The provider's own id: what `item` takes. */
  id: string;
  film: FilmCredits;
  /** The page a person opens to see it. */
  pageUrl: string;
  /** A small picture of it, to choose by. */
  previewUrl?: string;
  /** The picture itself. A search may leave it out; `item` gives it. */
  imageUrl?: string;
  caption?: string;
  width?: number;
  height?: number;
  /** What the provider says of who owns it and of what may be done with it. */
  terms?: string;
}

/** A provider's reach: `json` of @av/archive-media, which says who asks, spaces and retries the requests, here held to the provider's own hosts, its pace and a size. */
export type StillsHttp = Pick<ArchiveHttp, "json" | "userAgent">;

export interface StillsAnswer {
  stills: Still[];
  /** What whoever asked should know of the answer, each in a sentence: films left out, and why there are none. */
  said?: string[];
}

export interface StillsProvider {
  id: string;
  label: string;
  /** Where a person looks at it. */
  site: string;
  /** What it can be searched by. */
  searches: readonly QueryField[];
  /** The genres it has, of one searched by genre that has a list of its own and takes no other. */
  genres?: readonly string[];
  /** The only hosts it is asked at, over https, at every redirect. */
  hosts: readonly string[];
  /** The only hosts a picture is downloaded from, a preview too, at every redirect. */
  downloadHosts: readonly string[];
  /**
   * The least time from the answer of one request to it to the next, of any kind: what its robots
   * file asks, or what is polite where that says nothing. Whoever uses the
   * package may ask for a slower pace, never a faster one.
   */
  minIntervalMs?: number;
  /**
   * What must be found out before it can be asked, each in a sentence. While
   * there is any the provider is not ready: nothing calls it, and whoever
   * asks for it is told.
   */
  unverified?: readonly string[];
  search(query: StillsQuery, options: { limit: number }, http: StillsHttp): Promise<StillsAnswer>;
  /** The authoritative still, read again before it is saved. */
  item(id: string, http: StillsHttp): Promise<Still>;
}
