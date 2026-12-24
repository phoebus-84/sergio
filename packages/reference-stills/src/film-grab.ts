// film-grab.com (FILMGRAB): stills chosen by hand from some 4,200 films, each
// film a page with its credits and a gallery.
//
// It is a WordPress site, and is asked by the interface WordPress gives
// (/wp-json/wp/v2/posts), whose answer is the film's page as HTML. What was read
// of its terms, its robots file and its answers, on 23 December 2026, is in
// ADR-0095. What it means here:
//
// - Its search looks for words in a film's title and credits. Nothing says what
//   is seen in a still, so it is not searched by `words`.
// - It finds anyone credited, a costume designer too: what it answers is held
//   to the credits that were asked for.
// - One search is one request, of ten films at most. Of each, stills from the
//   whole of its gallery are given, not the first ones: those are one scene.
// - A page shows the first 65 stills of its film. The rest are behind the
//   site's own viewer, which is not asked.

import type { FilmCredits, Still, StillsAnswer, StillsHttp, StillsProvider, StillsQuery } from "./types.js";

const HOST = "film-grab.com";
const POSTS = `https://${HOST}/wp-json/wp/v2/posts`;
const FIELDS = "id,link,title,content";
/** The films one search asks for: each comes with its whole page, some 70 kB. */
const FILMS = 10;
/** With more words than this WordPress looks for the whole phrase instead, and finds nothing. */
const MOST_WORDS = 9;

/** In its author's words, read on 23 December 2026. */
const TERMS = `FILMGRAB does not own it and says so (https://${HOST}/about/): “The images are presented under fair use, for education and reference purposes only. I don’t sell anything on the site, as I know I don’t own the imagery.” At the foot of each page: “Fair Dealing for Educational and Research purposes”.`;

/** The site's genres, as its Genre page lists them, and the number it files each by. */
const GENRES: Readonly<Record<string, number>> = {
  "A Nightmare on Elm St.": 5117442,
  "Action": 1030,
  "American Civil War": 89892,
  "Animation": 555013987,
  "Biography": 555013964,
  "Comedy": 6234,
  "Comic": 2251,
  "Crime": 555013965,
  "Czech New Wave": 333680,
  "Documentary": 8105,
  "Drama": 555013966,
  "Fantasy": 7224,
  "French New Wave": 639570,
  "German New Wave": 16133794,
  "Giallo": 32210,
  "Harry Potter": 1024,
  "Hollywood New Wave": 61333907,
  "Horror": 1252,
  "Japanese New Wave": 7777639,
  "Lone Wolf & Cub": 6582000,
  "Martial Arts": 15031,
  "MCU": 555014004,
  "Musical": 4805,
  "Neo-Noir": 1697931,
  "New Wave": 57153,
  "Noir": 35498,
  "Romance": 555013967,
  "Sci Fi": 1733,
  "Silent": 5362,
  "Spaghetti": 154051,
  "Sports": 555013976,
  "Star Wars": 1172,
  "Thriller": 555013985,
  "War": 3934,
  "Western": 11880,
  "WW1": 150227,
  "WW2": 106715,
  "Zombie": 555022593,
};
/** What a genre is also called. */
const ALSO: Readonly<Record<string, string>> = { sciencefiction: "scifi", filmnoir: "noir", spaghettiwestern: "spaghetti" };

interface Page { id: number; link: string; title: { rendered: string }; content: { rendered: string } }
interface Shown { image: string; preview: string; picture: string; place: number }

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", lt: "<", gt: ">", quot: "\"", apos: "'", nbsp: " " };
const ACCENTS: Readonly<Record<string, string>> = { grave: "\u0300", acute: "\u0301", circ: "\u0302", tilde: "\u0303", uml: "\u0308", ring: "\u030a", cedil: "\u0327", caron: "\u030c" };
/** `oacute` and its like: a letter and its accent. */
const accented = (name: string): string | undefined => (ACCENTS[name.slice(1)] ? `${name[0]}${ACCENTS[name.slice(1)]}`.normalize("NFC") : undefined);
const decoded = (text: string): string => text.replace(/&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|([a-z]{2,8}));/gi, (whole, hex?: string, number?: string, name?: string) => {
  if (name) return ENTITIES[name.toLowerCase()] ?? accented(name) ?? whole;
  const code = hex ? parseInt(hex, 16) : Number(number);
  return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
});
/** A name or a title is no longer than this: what is longer is not one. */
const MOST_LETTERS = 300;
/**
 * The text of a piece of a page: no markup, whether written as such or as
 * entities, and no control character. Every pattern here and below reads what
 * it is given once, however it is made: a tag ends at the next `<` or `>`.
 */
const textOf = (html: string): string =>
  decoded(html).replace(/<[^<>]*>/g, "").replace(/[<>]/g, "").replace(/\s+/g, " ").replace(/\p{C}+/gu, "").replace(/ +/g, " ").trim().slice(0, MOST_LETTERS);

const APOSTROPHES = /['’‘ʼ`´′]/g;
/** Lowercase words with no accents and no apostrophes, `&` a word like "and": the site, and whoever asks, write them either way. */
const wordsOf = (text: string): string[] =>
  text.normalize("NFD").replace(/\p{M}/gu, "").replace(APOSTROPHES, "").replaceAll("&", " and ").toLowerCase().replaceAll("ł", "l").replaceAll("ø", "o").match(/[\p{L}\p{N}]+/gu) ?? [];

/** Whether all the words sought are among others, whole and in that order. */
const within = (words: readonly string[], sought: readonly string[], same: (word: string, one: string) => boolean = (word, one) => word === one): boolean => {
  let next = 0;
  for (const word of words) if (next < sought.length && same(word, sought[next]!)) next++;
  return next === sought.length;
};
/** The people of a credit, or of what is asked, each by the words of their name. */
const peopleOf = (credit: string): string[][] =>
  credit.replace(/,(?=\s?(?:jr|sr)\b)/gi, " ").split(/[&,/]|\sand\s/i).map(wordsOf).filter((name) => name.length > 0);

/** Whether each person sought is one of a credit's: a letter alone is an initial, so "P. T. Anderson" is Paul Thomas Anderson. */
const names = (credit: string | undefined, sought: string | undefined): boolean => {
  if (sought === undefined) return true;
  const there = peopleOf(credit ?? "");
  return peopleOf(sought).every((person) => there.some((name) => within(name, person, (word, one) => (one.length === 1 ? word.startsWith(one) : word === one))));
};
const titled = (title: string, sought: string | undefined): boolean => sought === undefined || within(wordsOf(title), wordsOf(sought));

/** A film's page as the site answers it, or null for what is none: one with no title, or a link that is not the site's own. */
function pageOf(value: unknown): Page | null {
  const page = value as Page | null;
  if (!Number.isSafeInteger(page?.id) || typeof page?.title?.rendered !== "string" || typeof page.content?.rendered !== "string") return null;
  const link = own(page.link);
  return link && textOf(page.title.rendered) ? { ...page, link } : null;
}

/** The credits are the lines before the gallery, `Director: …`; a film with no such line has no such credit. */
function creditsOf(page: Page): FilmCredits {
  const lines = page.content.rendered.split(/<\/p>|<br\s*\/?>/i).map(textOf);
  const credit = (label: RegExp): string | undefined => lines.map((line) => label.exec(line)?.[1]?.trim()).find(Boolean);
  const director = credit(/^Directors?\s*:(.*)$/i);
  const cinematographer = credit(/^Directors? of Photography\s*:(.*)$/i);
  const year = /^\d{4}$/.exec(credit(/^Year\s*:(.*)$/i) ?? "")?.[0];
  return { title: textOf(page.title.rendered), ...(director ? { director } : {}), ...(cinematographer ? { cinematographer } : {}), ...(year ? { year: Number(year) } : {}) };
}

/** An address of the site's own, written as one: some of its files have spaces in their names. */
function own(address: unknown): string | undefined {
  if (typeof address !== "string") return undefined;
  try {
    const url = new URL(decoded(address));
    return url.protocol === "https:" && url.host === HOST && !url.username && !url.password ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/** The stills a film's page shows, in the film's order: each the first picture in a link that has its number. */
function galleryOf(page: Page): Shown[] {
  const attribute = (tag: string, name: string): string | undefined => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1];
  const shown: Shown[] = [];
  let link: { image: string; picture: string | undefined } | null = null;
  let place = 0;
  for (const [, name, rest] of page.content.rendered.matchAll(/<(a|\/a|img)(?=[\s>])([^<>]*)>/g)) {
    if (name === "a") {
      const image = attribute(rest!, "data-image-id");
      link = image && /^\d+$/.test(image) ? { image, picture: own(attribute(rest!, "href")) } : null;
    } else if (name === "/a") link = null;
    else if (link) {
      place++;
      const preview = own(attribute(rest!, "src"));
      if (link.picture && preview) shown.push({ image: link.image, picture: link.picture, preview, place });
      link = null;
    }
  }
  return shown;
}

const stillOf = (page: Page, film: FilmCredits, { image, picture, preview, place }: Shown): Still => ({
  provider: "film-grab", id: `${page.id}-${image}`, film, pageUrl: page.link, previewUrl: preview, imageUrl: picture, caption: `still ${place} of its page`, terms: TERMS,
});

/** `count` of a list, from the whole of it: one is its middle, since a film opens on its titles. */
const spread = <T>(list: readonly T[], count: number): T[] =>
  count >= list.length ? [...list] : Array.from({ length: count }, (_, i) => list[Math.floor(((i + 0.5) * list.length) / count)]!);

function genreOf(asked: string): number {
  const key = (name: string): string => wordsOf(name).join("");
  const sought = ALSO[key(asked)] ?? key(asked);
  const found = Object.entries(GENRES).find(([name]) => key(name) === sought);
  if (!found) throw new Error(`${HOST} has no genre "${asked}": it has ${Object.keys(GENRES).join(", ")}`);
  return found[1];
}

/** The one address a search asks, or null when what was given has no word to look for. */
function searchUrl({ film, director, cinematographer, year, genre }: StillsQuery): string | null {
  const url = new URL(POSTS);
  const split = (text: string | number | undefined): string[] => (text === undefined ? [] : String(text).normalize("NFC").match(/[\p{L}\p{N}]+/gu) ?? []);
  // The site looks for the letters as they are written there: "and" may be an "&", and an "s" may have an apostrophe before it.
  const title = split(film);
  const loose = title.length > 1 ? title.map((word) => (word.length > 4 && /[^s]s$/i.test(word) ? word.slice(0, -1) : word)) : title;
  const all = [...loose, ...[director, cinematographer, year].flatMap(split)];
  // WordPress leaves a letter alone out, unless there is nothing else.
  const telling = [...new Set(all.filter((word) => !/^(?:[a-z]|and)$/i.test(word)))];
  const words = (telling.length > 0 ? telling : all).slice(0, MOST_WORDS);
  if (words.length > 0) {
    url.searchParams.set("search", words.join(" "));
    url.searchParams.set("orderby", "relevance");
  }
  if (genre !== undefined) {
    url.searchParams.set("categories[terms]", String(genreOf(genre)));
    url.searchParams.set("categories[include_children]", "true");
  } else if (words.length === 0) return null;
  url.searchParams.set("per_page", String(FILMS));
  url.searchParams.set("_fields", FIELDS);
  return url.href;
}

/** So many films, in words. */
const films = (count: number): string => `${count} film${count === 1 ? "" : "s"}`;

export const filmGrab: StillsProvider = {
  id: "film-grab",
  label: "FILMGRAB",
  site: `https://${HOST}`,
  searches: ["film", "director", "cinematographer", "year", "genre"],
  genres: Object.keys(GENRES),
  hosts: [HOST],
  downloadHosts: [HOST],
  // Its robots file names no pace: one request a second, then.
  minIntervalMs: 1000,

  async search(query: StillsQuery, { limit }, http: StillsHttp): Promise<StillsAnswer> {
    const url = searchUrl(query);
    if (url === null) return { stills: [], said: ["there is no word in what was asked"] };
    const answer = await http.json(url);
    if (!Array.isArray(answer)) throw new Error(`${HOST} did not answer a list of films`);
    const came = answer.slice(0, FILMS);
    const read = came.map(pageOf).filter((page) => page !== null).map((page) => ({ page, film: creditsOf(page) }));
    const asked = read.filter(({ film }) => titled(film.title, query.film) && names(film.director, query.director) && names(film.cinematographer, query.cinematographer) &&
      (query.year === undefined || film.year === query.year));
    const shown = asked.map((one) => ({ ...one, gallery: galleryOf(one.page) })).filter(({ gallery }) => gallery.length > 0).slice(0, limit);

    const said: string[] = [];
    if (read.length < came.length) said.push(`${came.length - read.length} of the ${films(came.length)} it answered could not be read, and are left out`);
    if (read.length > 0 && asked.length === 0) {
      const sought = (["film", "director", "cinematographer", "year"] as const).filter((field) => query[field] !== undefined).map((field) => `${field === "film" ? "title" : field} ${query[field]}`);
      said.push(`it answered ${films(read.length)}, and none has the credits asked for (${sought.join(", ")}): ask for less, or in the words the site writes`);
    }
    if (asked.length > 0 && shown.length === 0) said.push(`it has ${films(asked.length)} with these credits, and no still of ${asked.length === 1 ? "it" : "them"} could be read`);
    return {
      stills: shown.flatMap(({ page, film, gallery }, index) =>
        spread(gallery, Math.floor(limit / shown.length) + (index < limit % shown.length ? 1 : 0)).map((one) => stillOf(page, film, one))),
      said,
    };
  },

  async item(id: string, http: StillsHttp): Promise<Still> {
    const [, post, image] = /^(\d+)-(\d+)$/.exec(id) ?? [];
    if (!post) throw new Error(`"${id}" is not the id of a still of ${HOST}: it is as the search gave it`);
    const page = pageOf(await http.json(`${POSTS}/${post}?_fields=${FIELDS}`));
    if (!page) throw new Error(`${HOST} did not answer a film's page`);
    const shown = galleryOf(page).find((one) => one.image === image);
    if (!shown) throw new Error(`${page.link} does not show the still ${id}: search again`);
    return stillOf(page, creditsOf(page), shown);
  },
};
