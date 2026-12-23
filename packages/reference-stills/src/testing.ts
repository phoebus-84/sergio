// A provider that is nobody's, for tests: a few made-up stills, searched in
// memory, and a `fetch` that serves their pictures and refuses every other
// address. Nothing here reaches the network.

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
  searches: ["words", "film", "director", "cinematographer", "year"],
  downloadHosts: [FAKE_HOST],
  async search(query, { limit }) {
    return FAKE_STILLS.filter(({ film, caption }) => has(`${caption} ${film.title}`, query.words) && has(film.title, query.film) && has(film.director, query.director) &&
      has(film.cinematographer, query.cinematographer) && (query.year === undefined || film.year === query.year))
      .slice(0, limit).map(({ imageUrl: _imageUrl, ...found }) => found);
  },
  async item(id) {
    const found = FAKE_STILLS.find((one) => one.id === id);
    if (!found) throw new Error(`Fake stills has no ${id}`);
    return { ...found };
  },
};

/** Serves `/large/<id>.png` of the fake's stills; any other address is an error, said in `asked`. */
export function fakeFetch(asked: string[] = []): typeof fetch {
  return (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    asked.push(url);
    const id = new RegExp(`^https://${FAKE_HOST.replaceAll(".", "\\.")}/large/([a-z0-9-]+)\\.png$`).exec(url)?.[1];
    if (!id) throw new Error(`a test asked the network for ${url}`);
    return new Response(new Uint8Array(fakePicture(1920, 1080, id)), { headers: { "content-type": "image/png" } });
  }) as typeof fetch;
}
