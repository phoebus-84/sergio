// A provider that is nobody's, for tests: a few made-up stills, searched in
// memory, and a `fetch` that serves their pictures and refuses every other
// address; one that cannot be asked yet; and a `fetch` that answers as
// film-grab.com did when its answers were recorded. Nothing here reaches the
// network.

import { readFileSync } from "node:fs";
import type { Still, StillsProvider } from "./types.js";

export const FAKE_HOST = "stills.example.org";

/** A PNG header of a size, and bytes of its own: enough to be measured, and to be told from another. */
export function fakePicture(width: number, height: number, mark = ""): Buffer {
  const head = Buffer.alloc(24);
  head.writeUInt32BE(0x89504e47, 0);
  head.writeUInt32BE(0x0d0a1a0a, 4);
  head.writeUInt32BE(13, 8);
  head.write("IHDR", 12, "ascii");
  head.writeUInt32BE(width, 16);
  head.writeUInt32BE(height, 20);
  return Buffer.concat([head, Buffer.from(mark)]);
}

const still = (id: string, title: string, director: string, cinematographer: string, year: number, caption: string): Still => ({
  provider: "fake-stills", id, film: { title, director, cinematographer, year }, caption, width: 1920, height: 1080,
  pageUrl: `https://${FAKE_HOST}/films/${id}`, previewUrl: `https://${FAKE_HOST}/small/${id}.png`, imageUrl: `https://${FAKE_HOST}/large/${id}.png`,
  terms: "made up for a test",
});

export const FAKE_STILLS: readonly Still[] = [
  still("ferry-1", "The Night Ferry", "Ada Rowe", "Tom Vail", 1975, "a lamp on the water"),
  still("ferry-2", "The Night Ferry", "Ada Rowe", "Tom Vail", 1975, "faces behind wet glass"),
  still("salt-1", "Salt Road", "Ivo Lenz", "Mara Quill", 1962, "a white plain at noon"),
];

const has = (value: string | undefined, sought: string | undefined): boolean => sought === undefined || (value ?? "").toLowerCase().includes(sought.toLowerCase());

export const fakeStills: StillsProvider = {
  id: "fake-stills",
  label: "Fake stills",
  site: `https://${FAKE_HOST}`,
  hosts: [FAKE_HOST],
  searches: ["words", "film", "director", "cinematographer", "year"],
  downloadHosts: [FAKE_HOST],
  async search(query, { limit }) {
    return { stills: FAKE_STILLS.filter(({ film, caption }) => has(`${caption} ${film.title}`, query.words) && has(film.title, query.film) && has(film.director, query.director) &&
      has(film.cinematographer, query.cinematographer) && (query.year === undefined || film.year === query.year))
      .slice(0, limit).map(({ imageUrl: _imageUrl, ...found }) => found) };
  },
  async item(id) {
    const found = FAKE_STILLS.find((one) => one.id === id);
    if (!found) throw new Error(`Fake stills has no ${id}`);
    return { ...found };
  },
};

/** One that is declared and cannot be asked yet: whatever asks it fails. */
export const waitingStills: StillsProvider = {
  id: "waiting-stills", label: "Waiting stills", site: "https://waiting.example.org", searches: [], hosts: [], downloadHosts: [],
  unverified: ["whether its terms allow a program", "what its robots file asks"],
  search: async () => { throw new Error("it was asked"); },
  item: async () => { throw new Error("it was asked"); },
};

/** Serves `/large/<id>.png` of the fake's stills, and `/small/<id>.png`, their previews; any other address is an error, said in `asked`. */
export function fakeFetch(asked: string[] = []): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    asked.push(url);
    const found = new RegExp(`^https://${FAKE_HOST.replaceAll(".", "\\.")}/(large|small)/([a-z0-9-]+)\\.png$`).exec(url);
    if (!found) throw new Error(`a test asked the network for ${url}`);
    return new Response(new Uint8Array(found[1] === "large" ? fakePicture(1920, 1080, found[2]) : fakePicture(480, 270, found[2])), { headers: { "content-type": "image/png" } });
  }) as typeof fetch;
}

type RecordedPage = { id: number; link: string; title: { rendered: string }; content: { rendered: string } };
/** What film-grab.com answered, trimmed (test/fixtures/film-grab/README.md): of this package's checkout, never published. */
export const recordedFilmGrab = (name: "search-cinematographer" | "page-of-films" | "film"): unknown =>
  JSON.parse(readFileSync(new URL(`../test/fixtures/film-grab/${name}.json`, import.meta.url), "utf-8"));

/** Where the site keeps its pictures. */
const PICTURE = "/wp-content/uploads/photo-gallery/";

/** Answers as film-grab.com: any search with the recorded one, a film's page by its number, and a made-up picture for a still's address; any other address is an error, said in `asked`. */
export function filmGrabFetch(asked: string[] = []): typeof fetch {
  const found = recordedFilmGrab("search-cinematographer") as RecordedPage[];
  const pages = [...found, ...(recordedFilmGrab("page-of-films") as RecordedPage[]), recordedFilmGrab("film") as RecordedPage];
  return (async (input: string | URL | Request) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    asked.push(url.href);
    if (url.origin === "https://film-grab.com") {
      if (url.pathname === "/wp-json/wp/v2/posts") return Response.json(found);
      const post = /^\/wp-json\/wp\/v2\/posts\/(\d+)$/.exec(url.pathname)?.[1];
      const page = pages.find((one) => String(one.id) === post);
      if (post) return page ? Response.json(page) : Response.json({ code: "rest_post_invalid_id", message: "Invalid post ID.", data: { status: 404 } }, { status: 404 });
      if (url.pathname.startsWith(PICTURE)) return new Response(new Uint8Array(fakePicture(1920, 1036, url.pathname)), { headers: { "content-type": "image/jpeg" } });
    }
    throw new Error(`a test asked the network for ${url.href}`);
  }) as typeof fetch;
}
