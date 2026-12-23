// film-grab.com, on what it answered when it was read (fixtures/film-grab):
// nothing here asks the site.

import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStills, filmGrab, PROVIDERS, type StillsQuery } from "../src/index.js";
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
  const { stills, asked: who, errors } = await clocked((async (url: string) => { urls.push(url); return Response.json(answer); }) as typeof fetch).stills.search(query, { limit });
  return { stills, who, errors, urls, parameters: urls.map((url) => Object.fromEntries(new URL(url).searchParams)) };
}
const titles = (found: { stills: { film: { title: string } }[] }): string[] => [...new Set(found.stills.map((still) => still.film.title))];

describe("searching film-grab", () => {
  it("is ready, and is the provider asked", () => {
    expect(PROVIDERS).toEqual([filmGrab]);
    expect(clocked().stills.providers()).toEqual([{ id: "film-grab", label: "FILMGRAB", site: "https://film-grab.com", ready: true, searches: ["film", "director", "cinematographer", "year", "genre"] }]);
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

  it("says a search the site would read as words: no sign it takes for its own, nine at most, no letter alone", async () => {
    const sought = async (query: StillsQuery) => (await search(query)).parameters.map((one) => one.search);
    expect(await sought({ film: "Spider-Man", director: "\"Sam\" -Raimi" })).toEqual(["Spider Man Sam Raimi"]);
    expect(await sought({ director: "Paul T. Anderson" })).toEqual(["Paul Anderson"]);
    expect(await sought({ film: "The Assassination of Jesse James by the Coward Robert Ford", director: "Andrew Dominik" })).toEqual(["The Assassination of Jesse James by the Coward Robert"]);
    expect(await sought({ film: "M" })).toEqual(["M"]);
    expect(await sought({ film: "?!" })).toEqual([]);
  });

  it("says it does not look for what is seen, and that an answer is no list of films", async () => {
    const found = await clocked().stills.search({ words: "wet glass" });
    expect(found).toMatchObject({ stills: [], asked: [], notAsked: [{ provider: "film-grab", why: expect.stringContaining("searched by film, director, cinematographer, year, genre") }] });
    expect(asked).toEqual([]);
    expect((await search({ film: "x" }, { code: "odd" })).errors).toEqual([{ provider: "film-grab", message: "film-grab.com did not answer a list of films" }]);
    expect((await search({ film: "x" }, [{ id: 1 }])).errors).toHaveLength(1);
    expect((await search({ film: "x" }, []))).toMatchObject({ stills: [], errors: [] });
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
