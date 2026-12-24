// film-grab.com, on what it answered when it was read (fixtures/film-grab):
// nothing here asks the site.

import { createServer, type AddressInfo } from "node:net";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createGuardedFetch } from "@av/public-fetch";
import { createStills, filmGrab, PROVIDERS, type StillsProvider, type StillsQuery } from "../src/index.js";
import { filmGrabFetch, recordedFilmGrab } from "../src/testing.js";

let dir: string;
let asked: string[];
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "film-grab-")); asked = []; });
afterEach(() => { rmSync(dir, { recursive: true, force: true }); });

/** A clock nobody waits for: sleeping moves it. */
function clocked(fetch: typeof globalThis.fetch = filmGrabFetch(asked)) {
  let time = 0;
  const at: number[] = [];
  const stills = createStills({
    userAgent: "test/1", now: () => time, sleep: async (ms) => { time += ms; }, fetch: ((url: string, init?: RequestInit) => { at.push(time); return fetch(url, init); }) as typeof fetch,
  });
  return { stills, at };
}
/** What a search finds in an answer, and the one address it asked. */
async function search(query: StillsQuery, answer: unknown = recordedFilmGrab("search-cinematographer"), limit = 12) {
  const urls: string[] = [];
  const { stills, asked: who, errors, said } = await clocked((async (url: string) => { urls.push(url); return Response.json(answer); }) as typeof fetch).stills.search(query, { limit });
  return { stills, who, errors, said: said?.map((one) => one.message), urls, parameters: urls.map((url) => Object.fromEntries(new URL(url).searchParams)) };
}
const titles = (found: { stills: { film: { title: string } }[] }): string[] => [...new Set(found.stills.map((still) => still.film.title))];

describe("searching film-grab", () => {
  it("is ready, and is the provider asked", () => {
    expect(PROVIDERS).toEqual([filmGrab]);
    expect(clocked().stills.providers()).toEqual([{ id: "film-grab", label: "FILMGRAB", site: "https://film-grab.com", ready: true, searches: ["film", "director", "cinematographer", "year", "genre"], genres: filmGrab.genres }]);
  });

  it("asks one page, and gives stills of each film with its credits, its page, a preview and whose it is said to be", async () => {
    const found = await search({ cinematographer: "Roger Deakins" });
    expect(found.parameters).toEqual([{ search: "Roger Deakins", orderby: "relevance", per_page: "10", _fields: "id,link,title,content" }]);
    expect(found.urls[0]).toMatch(/^https:\/\/film-grab\.com\/wp-json\/wp\/v2\/posts\?/);
    expect(titles(found)).toEqual(["In Time", "Kundun", "1917"]);
    expect(found.stills).toHaveLength(12);
    expect(found.stills[0]).toEqual({
      provider: "film-grab", id: expect.stringMatching(/^154816-\d+$/), caption: "still 1 of its page", pageUrl: "https://film-grab.com/2026/06/22/in-time/",
      film: { title: "In Time", director: "Andrew Niccol", cinematographer: "Roger Deakins", year: 2011 },
      previewUrl: "https://film-grab.com/wp-content/uploads/photo-gallery/thumb/In_Time_01.jpg?bwg=1700836295",
      imageUrl: "https://film-grab.com/wp-content/uploads/photo-gallery/In_Time_01.jpg?bwg=1700836295",
      terms: expect.stringMatching(/fair use, for education and reference purposes only.*don’t own the imagery.*Fair Dealing for Educational and Research purposes/),
    });
  });

  it("gives no more than asked, from every film, and from the whole of each", async () => {
    const places = async (limit: number) => (await search({ cinematographer: "deakins" }, undefined, limit)).stills.map((still) => `${still.film.title} ${/\d/.exec(still.caption!)![0]}`);
    expect(await places(5)).toEqual(["In Time 2", "In Time 4", "Kundun 2", "Kundun 4", "1917 3"]);
    expect(await places(2)).toEqual(["In Time 3", "Kundun 3"]);
  });

  it("reads the credits as they are written: two directors, no cinematographer, a title with an entity, accents or none", async () => {
    const page = recordedFilmGrab("page-of-films");
    const films = (await search({ genre: "drama" }, page)).stills.map((still) => still.film);
    expect(films).toContainEqual({ title: "Blow The Man Down", director: "Bridget Savage Cole & Danielle Krudy", cinematographer: "Todd Banhazl", year: 2019 });
    expect(films).toContainEqual({ title: "I’m Thinking of Ending Things", director: "Charlie Kaufman", cinematographer: "Lukasz Zal", year: 2020 });
    expect(films).toContainEqual({ title: "Wolfwalkers", director: "Tomm Moore & Ross Stewart", year: 2020 });
    expect(titles(await search({ film: "i'm thinking" }, page))).toEqual(["I’m Thinking of Ending Things"]);
    expect(titles(await search({ cinematographer: "Łukasz Żal" }, page))).toEqual(["I’m Thinking of Ending Things"]);
    expect(titles(await search({ director: "krudy" }, page))).toEqual(["Blow The Man Down"]);
  });

  it("answers only what was asked for: the site finds a word anywhere in a page", async () => {
    // Credited there, and not for this: a costume designer, a title that is a year.
    expect(titles(await search({ director: "Roger Deakins" }))).toEqual([]);
    expect(titles(await search({ year: 1917 }))).toEqual([]);
    expect(titles(await search({ year: 2019 }))).toEqual(["1917"]);
    expect(titles(await search({ film: "1917", director: "mendes", year: 2019 }))).toEqual(["1917"]);
    expect(titles(await search({ film: "M" }))).toEqual([]);
  });

  it("asks a genre by the site's own number, with what else is sought, and says which there are of one it lacks", async () => {
    expect((await search({ genre: "Sci-Fi" })).parameters).toEqual([{ "categories[terms]": "1733", "categories[include_children]": "true", per_page: "10", _fields: "id,link,title,content" }]);
    expect((await search({ genre: "film noir", year: 1955 })).parameters).toEqual([expect.objectContaining({ search: "1955", "categories[terms]": "35498" })]);
    const none = await search({ genre: "slapstick" });
    expect(none.urls).toEqual([]);
    expect(none.errors).toEqual([{ provider: "film-grab", message: expect.stringMatching(/no genre "slapstick": it has .*Neo-Noir.*Western/) }]);
  });

  it("lists the genres it has, each of which it takes", async () => {
    expect(filmGrab.genres).toContain("Noir");
    for (const genre of filmGrab.genres!) {
      const asked: string[] = [];
      await filmGrab.search({ genre }, { limit: 1 }, { userAgent: "test", json: async (url) => { asked.push(url); return []; } });
      expect(new URL(asked[0]!).searchParams.get("categories[terms]"), genre).toMatch(/^\d+$/);
    }
  });

  it("says a search the site would read as words: no sign it takes for its own, nine at most, no letter alone", async () => {
    const sought = async (query: StillsQuery) => (await search(query)).parameters.map((one) => one.search);
    expect(await sought({ film: "Spider-Man", director: "\"Sam\" -Raimi" })).toEqual(["Spider Man Sam Raimi"]);
    expect(await sought({ director: "Paul T. Anderson" })).toEqual(["Paul Anderson"]);
    expect(await sought({ film: "The Assassination of Jesse James by the Coward Robert Ford", director: "Andrew Dominik" })).toEqual(["The Assassination of Jesse Jame by the Coward Robert"]);
    expect(await sought({ film: "M" })).toEqual(["M"]);
    expect(await sought({ film: "?!" })).toEqual([]);
  });

  it("says it does not look for what is seen, and that an answer is no list of films", async () => {
    const found = await clocked().stills.search({ words: "wet glass" });
    expect(found).toMatchObject({ stills: [], asked: [], notAsked: [{ provider: "film-grab", why: expect.stringContaining("searched by film, director, cinematographer, year, genre") }] });
    expect(asked).toEqual([]);
    expect((await search({ film: "x" }, { code: "odd" })).errors).toEqual([{ provider: "film-grab", message: "film-grab.com did not answer a list of films" }]);
    expect((await search({ film: "x" }, []))).toMatchObject({ stills: [], errors: [] });
  });
});

/** A film's page as the site writes one, made up. */
const page = (id: number, title: string, credits: Record<string, string>, more: Record<string, unknown> = {}) => ({
  id, link: `https://film-grab.com/2020/01/01/film-${id}/`, title: { rendered: title },
  content: { rendered: `${Object.entries(credits).map(([label, name]) => `<p>${label}: <a href="http://film-grab.com/category/x/">${name}</a></p>`).join("\n")}
<a class="bwg-a bwg_lightbox" data-image-id="${id}1" href="https://film-grab.com/wp-content/uploads/photo-gallery/a ${id}.jpg?bwg=1"><div class="bwg-item0"><img src="https://film-grab.com/wp-content/uploads/photo-gallery/thumb/a ${id}.jpg?bwg=1" /></div></a>` }, ...more,
});

describe("the films of film-grab that are what was asked for", () => {
  const COENS = page(1, "Made Up", { Director: "Joel Coen &amp; Ethan Coen", "Director of Photography": "Angela Leeson", Year: "1996" });
  const PAIR = page(2, "Thelma &amp; Louise", { Director: "Tomm Moore &#038; Ross Stewart" });
  const LIST = page(3, "Schindler&#8217;s List", { Director: "Paul Thomas Anderson, Winton C. Hoch and Robert Downey, Jr." });
  const HERCULES = page(4, "Hercules", { Director: "Nobody Known" });
  const all = [COENS, PAIR, LIST, HERCULES];
  const found = async (query: StillsQuery) => titles(await search(query, all));

  it("are found however two names are joined, and with an apostrophe or none", async () => {
    for (const director of ["Joel and Ethan Coen", "Joel & Ethan Coen", "Ethan Coen, Joel Coen", "coen"]) expect(await found({ director }), director).toEqual(["Made Up"]);
    for (const film of ["Thelma and Louise", "thelma & louise", "Louise"]) expect(await found({ film }), film).toEqual(["Thelma & Louise"]);
    for (const film of ["Schindlers List", "Schindler's List", "Schindler’s list"]) expect(await found({ film }), film).toEqual(["Schindler’s List"]);
    for (const director of ["Paul Anderson", "P. T. Anderson", "Winton Hoch", "Robert Downey Jr.", "Robert Downey, Jr."]) expect(await found({ director }), director).toEqual(["Schindler’s List"]);
  });

  it("are found by a name whose accents the site writes as entities", async () => {
    const accented = [page(9, "Volver a &Eacute;l", { Director: "Pedro Almod&oacute;var &amp; Fran&ccedil;ois Nu&ntilde;ez" })];
    for (const director of ["Almodóvar", "almodovar", "François Nunez"]) {
      expect((await search({ director }, accented)).stills[0]?.film, director).toEqual({ title: "Volver a Él", director: "Pedro Almodóvar & François Nuñez" });
    }
  });

  it("are asked for by words the site has either way", async () => {
    const sought = async (query: StillsQuery) => (await search(query, [])).parameters[0]!.search;
    expect(await sought({ film: "Thelma and Louise" })).toBe("Thelma Louise");
    expect(await sought({ film: "Schindler's List" })).toBe("Schindler List");
    expect(await sought({ film: "Schindlers List", director: "Steven Spielbergs" })).toBe("Schindler List Steven Spielbergs");
    expect(await sought({ film: "Brothers" })).toBe("Brothers");
  });

  it("are not those with a name that only begins so, or made of two people's", async () => {
    expect(await found({ cinematographer: "Ang Lee" })).toEqual([]);
    for (const director of ["Ross Moore", "Tomm Stewart", "Ethan Coen Joel", "Anderson Paul"]) expect(await found({ director }), director).toEqual([]);
    expect(await found({ film: "Her" })).toEqual([]);
    const slashed = [page(9, "Slashed", { Director: "Tomm Moore / Ross Stewart" })];
    expect(titles(await search({ director: "Tomm Stewart" }, slashed))).toEqual([]);
    expect(titles(await search({ director: "Ross Stewart" }, slashed))).toEqual(["Slashed"]);
  });

  it("are said to be none of those the site answered, when they are", async () => {
    const none = await search({ director: "Ang Lee", year: 1996 }, all);
    expect(none.stills).toEqual([]);
    expect(none.said).toEqual([expect.stringMatching(/^it answered 4 films, and none has the credits asked for \(director Ang Lee, year 1996\)/)]);
    expect((await search({ director: "Ang Lee" }, [])).said).toEqual([]);
    expect((await search({ film: "Hercules" }, all)).said).toEqual([]);
  });

  it("are given without those that cannot be read, which are counted", async () => {
    const bad = [page(5, "", { Director: "x" }), page(6, "No page", {}, { link: "https://evil.example/6" }), { id: 7 }, null, page(8, "No text", {}, { content: null })];
    const some = await search({ film: "Hercules" }, [...bad, ...all]);
    expect(titles(some)).toEqual(["Hercules"]);
    expect(some.errors).toEqual([]);
    expect(some.said).toEqual([expect.stringMatching(/^5 of the 9 films it answered could not be read/)]);
  });
});

describe("a page of film-grab that is not what it should be", () => {
  it("gives no markup and no control character in a title or a name, and no page of another host", async () => {
    const odd = page(1, "A &lt;script&gt;alert(1)&lt;/script&gt;\u001b[31m Film\u0000 &#27;&#x202e;&amp; &lt;&lt;b&gt;i&gt;Co", { Director: "Jo&#0;hn &lt;img src=x&gt;Doe" });
    const { stills } = await search({ genre: "drama" }, [odd]);
    expect(stills[0]!.film).toEqual({ title: "A alert(1)[31m Film & iCo", director: "John Doe" });
    expect((await search({ genre: "drama" }, [page(1, "X", {}, { link: "https://evil.example/x" })])).stills).toEqual([]);
    for (const link of ["https://u:p@film-grab.com/x", "https://film-grab.com:8443/x", "http://film-grab.com/x"]) expect((await search({ genre: "drama" }, [page(1, "X", {}, { link })])).stills, link).toEqual([]);
    const elsewhere = clocked((async () => Response.json(page(1, "X", {}, { link: "https://evil.example/x" }))) as typeof fetch);
    await expect(elsewhere.stills.save("film-grab", "1-11", { dir, name: "a" })).rejects.toThrow(/did not answer a film's page/);
  });

  it("costs no more to read, however it is made, than an honest one of its size", async () => {
    const SIZE = Number(process.env.HOSTILE_BYTES ?? 200_000);
    const honest = (recordedFilmGrab("film") as { content: { rendered: string } }).content.rendered;
    const cost = async (rendered: string, title = "X"): Promise<number> => {
      let least = Infinity;
      for (let n = 0; n < 3; n++) {
        const start = performance.now();
        await filmGrab.search({ film: "x" }, { limit: 12 }, { userAgent: "x", json: async () => [{ ...page(1, title, {}), content: { rendered } }] });
        least = Math.min(least, performance.now() - start);
      }
      return least;
    };
    const fill = (piece: string) => piece.repeat(Math.ceil(SIZE / piece.length));
    const quiet = await cost(fill(honest));
    for (const piece of ["<", "<a ", "<a >", "<a ><div >", "<img ", "<a href=\"", " ", "<br ", "</p", "&", "&lt;", "Director ", "Director: ", "<a data-image-id=\"1\" "]) {
      expect(await cost(fill(piece)) / quiet, piece).toBeLessThan(60);
      expect(await cost(honest, fill(piece)) / quiet, `a title of ${piece}`).toBeLessThan(60);
    }
  });
});

describe("a request to film-grab at an address that is not public", () => {
  /** A place on this machine that counts who connects to it, and a `fetch` that finds film-grab.com there. */
  async function here(refused?: readonly string[]) {
    let connected = 0;
    const server = createServer((socket) => { connected++; socket.on("error", () => undefined); socket.end("HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\n[]"); });
    await new Promise<void>((resolve) => { server.listen(0, "127.0.0.1", resolve); });
    const lookup = ((_name: string, _options: unknown, done: (error: null, found: { address: string; family: number }[]) => void) => done(null, [{ address: "127.0.0.1", family: 4 }])) as never;
    const guarded = createGuardedFetch({ lookup, ...(refused ? { refused } : {}) });
    const fetch = ((url: string, init?: RequestInit) => guarded(url.replace("https://film-grab.com/", `http://film-grab.com:${(server.address() as AddressInfo).port}/`), init)) as typeof globalThis.fetch;
    return { fetch, connected: () => connected, close: () => server.close() };
  }
  const id = `6-${/data-image-id="(\d+)"/.exec((recordedFilmGrab("film") as { content: { rendered: string } }).content.rendered)![1]}`;
  const refusal = { code: "host-refused", message: expect.stringMatching(/not at a public address/) };

  it("is refused where its name leads, for a search, a film's page and a picture, and nothing is connected to", async () => {
    const place = await here();
    const open = await here([]);
    try {
      expect((await clocked(place.fetch).stills.search({ film: "x" })).errors).toEqual([{ provider: "film-grab", message: refusal.message }]);
      await expect(clocked(place.fetch).stills.save("film-grab", id, { dir, name: "a" })).rejects.toMatchObject(refusal);
      const picture = ((url: string, init?: RequestInit) => (url.includes("/wp-json/") ? filmGrabFetch(asked)(url, init) : place.fetch(url, init))) as typeof fetch;
      await expect(clocked(picture).stills.save("film-grab", id, { dir, name: "a" })).rejects.toMatchObject(refusal);
      expect(asked).toHaveLength(1);
      expect(place.connected()).toBe(0);
      expect(readdirSync(dir)).toEqual([]);
      // The place is there: who may connect to this machine does.
      expect((await clocked(open.fetch).stills.search({ film: "x" })).errors).toEqual([]);
      expect(open.connected()).toBe(1);
    } finally {
      place.close();
      open.close();
    }
  });

  it("is refused by the fetch a provider is asked with when none is given, by a name and as numbers", async () => {
    vi.stubGlobal("fetch", async () => { throw new Error("the process's own fetch was asked"); });
    try {
      for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
        const moved: StillsProvider = {
          ...filmGrab, site: `https://${host}`, hosts: [host], downloadHosts: [host],
          search: async (_query, _options, http) => { await http.json(`https://${host}/wp-json/wp/v2/posts`); return { stills: [] }; },
          item: async () => ({ provider: "film-grab", id, film: { title: "X" }, pageUrl: "https://film-grab.com/x", imageUrl: `https://${host}/a.jpg` }),
        };
        const stills = createStills({ userAgent: "test/1", registry: [moved], sleep: async () => undefined, now: (() => { let time = 0; return () => (time += 1000); })() });
        expect((await stills.search({ film: "x" })).errors, host).toEqual([{ provider: "film-grab", message: refusal.message }]);
        await expect(stills.save("film-grab", id, { dir, name: "a" }), host).rejects.toMatchObject(refusal);
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe("saving a still of film-grab", () => {
  it("reads its page again, and downloads that picture from the site, one request a second", async () => {
    const { stills, at } = clocked();
    const { id, title } = (() => { const page = recordedFilmGrab("film") as { id: number; title: { rendered: string }; content: { rendered: string } }; return { id: `${page.id}-${/data-image-id="(\d+)"/.exec(page.content.rendered)![1]}`, title: page.title.rendered }; })();
    await stills.search({ film: title });
    const saved = await stills.save("film-grab", id, { dir, name: "a" });
    expect(saved).toMatchObject({ width: 1920, height: 1036, still: { id, film: { title: "Wendy and Lucy", director: "Kelly Reichardt", cinematographer: "Sam Levy", year: 2008 }, terms: expect.stringContaining("fair use") } });
    // Its file has a space and brackets in its name.
    expect(asked.slice(1)).toEqual(["https://film-grab.com/wp-json/wp/v2/posts/6?_fields=id,link,title,content", "https://film-grab.com/wp-content/uploads/photo-gallery/01%20(1288).jpg?bwg=1547480256"]);
    expect(at).toEqual([0, 1000, 2000]);
  });

  it("follows no address to another host, in the page or by a redirect, and leaves nothing", async () => {
    const page = recordedFilmGrab("film") as { content: { rendered: string } };
    const id = `6-${/data-image-id="(\d+)"/.exec(page.content.rendered)![1]}`;
    const sent: string[] = [];
    const from = (rendered: string, picture: Response) => clocked((async (url: string) => { sent.push(url); return url.includes("/wp-json/") ? Response.json({ ...page, content: { rendered } }) : picture; }) as typeof fetch).stills.save("film-grab", id, { dir, name: "a" });
    for (const elsewhere of ["https://127.0.0.1/", "http://film-grab.com/", "https://film-grab.com.example.org/", "https://example.org/film-grab.com/"]) {
      await expect(from(page.content.rendered.replaceAll("https://film-grab.com/", elsewhere), new Response("x")), elsewhere).rejects.toThrow(/does not show the still/);
    }
    await expect(from(page.content.rendered, new Response(null, { status: 302, headers: { location: "https://example.org/a.jpg" } }))).rejects.toThrow(/allowlist/);
    expect(new Set(sent.map((url) => new URL(url).host))).toEqual(new Set(["film-grab.com"]));
    expect(readdirSync(dir)).toEqual([]);
  });

  it("refuses what is no id of a still, and one its page does not show", async () => {
    const save = (id: string) => clocked().stills.save("film-grab", id, { dir, name: "a" });
    for (const id of ["6", "../users/2", "6-1?x"]) await expect(save(id)).rejects.toThrow(/is not the id of a still/);
    expect(asked).toEqual([]);
    await expect(save("6-1")).rejects.toThrow(/wendy-and-lucy\/ does not show the still 6-1/);
    await expect(save("999999999-1")).rejects.toMatchObject({ code: "not-found" });
  });
});
