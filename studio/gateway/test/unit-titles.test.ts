// An untitled unit has one name: its slug (#207).
//
// A unit whose manifest has no title was answered under two names: the film
// routes gave its slug ("first-light"), the library's lists the slug in
// words ("First Light"), so a client showed one unit under two names. And a
// channel, a series or an episode was always given its slug in words, even
// when its channel.json, series.json or episode.json had a title.
//
// Now every route that answers a title takes it by one rule, unitTitle in
// @studio/contracts/src/unit-title.mjs: the manifest's title, or null when it
// has none. A client shows the slug for null (unitName).

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, createScene, createShot } from "@studio/film";
import { validateLibraryAnswer } from "@studio/contracts/src/library-answers.mjs";
import { unitName, unitTitle } from "@studio/contracts/src/unit-title.mjs";
import { registerFilmRoutes } from "../src/routes/films.js";
import { FileSystemWorkspaceService } from "../src/workspace/filesystem-service.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

/** Removes the `title:` line of a unit's manifest. */
async function untitle(file: string, replacement = ""): Promise<void> {
  const text = await readFile(file, "utf-8");
  await writeFile(file, text.replace(/^title:.*$/m, replacement));
}

async function library() {
  const root = await mkdtemp(join(tmpdir(), "gw-unit-titles-"));
  roots.push(root);
  // A titled film, and one whose film.yaml, a scene.yaml and a shot.yaml have none.
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createFilm(root, { slug: "first-light", title: "placeholder", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "first-light", slug: "010-dawn", title: "placeholder" });
  createShot(root, { film: "first-light", scene: "010-dawn", slug: "010-sun-rises", title: "placeholder", source: "generated" });
  createShot(root, { film: "first-light", scene: "010-dawn", slug: "020-gulls", title: "Gulls", source: "generated" });
  await untitle(join(root, "first-light", "film.yaml"));
  await untitle(join(root, "first-light", "scenes", "010-dawn", "scene.yaml"));
  await untitle(join(root, "first-light", "scenes", "010-dawn", "shots", "010-sun-rises", "shot.yaml"), 'title: ""');
  // A channel with a title in channel.json, series.json and episode.json, and one with none.
  const lessons = join(root, "lessons");
  await mkdir(join(lessons, "series", "poems", "episodes", "ep02"), { recursive: true });
  await writeFile(join(lessons, "channel.json"), JSON.stringify({ version: 1, slug: "lessons", title: "Lessons of the sea" }));
  await writeFile(join(lessons, "series", "poems", "series.json"), JSON.stringify({ slug: "poems", title: "Poems at night" }));
  await writeFile(join(lessons, "series", "poems", "episodes", "ep02", "episode.json"), JSON.stringify({ slug: "ep02", title: "The second one" }));
  await mkdir(join(root, "drafts", "series", "first-try", "episodes", "ep-01"), { recursive: true });
  const app = Fastify();
  registerFilmRoutes(app, { root });
  await app.ready();
  return { root, app, workspace: new FileSystemWorkspaceService([root]) };
}

describe("an untitled unit's title (#207)", () => {
  it("is null in the library's lists, and a titled one is its manifest's", async () => {
    const { workspace } = await library();
    const channels = await workspace.listChannels();
    expect(validateLibraryAnswer("ChannelList", channels)).toEqual([]);
    expect(channels.map((c) => [c.slug, c.title])).toEqual([
      ["drafts", null],
      ["first-light", null],
      ["lessons", "Lessons of the sea"],
      ["tide", "Tide"],
    ]);
    const scenes = await workspace.listSeries("first-light");
    expect(validateLibraryAnswer("SeriesList", scenes)).toEqual([]);
    expect(scenes.map((s) => [s.slug, s.title])).toEqual([["010-dawn", null]]);
    const shots = await workspace.listEpisodes("first-light", "010-dawn");
    expect(validateLibraryAnswer("EpisodeList", shots)).toEqual([]);
    expect(shots.map((s) => [s.slug, s.title])).toEqual([["010-sun-rises", null], ["020-gulls", "Gulls"]]);
    expect((await workspace.listSeries("lessons")).map((s) => [s.slug, s.title])).toEqual([["poems", "Poems at night"]]);
    expect((await workspace.listSeries("drafts")).map((s) => [s.slug, s.title])).toEqual([["first-try", null]]);
    expect((await workspace.listEpisodes("lessons", "poems")).map((e) => [e.slug, e.title])).toEqual([["ep02", "The second one"]]);
    expect((await workspace.listEpisodes("drafts", "first-try")).map((e) => [e.slug, e.title])).toEqual([["ep-01", null]]);
  });

  it("is null in a unit's detail", async () => {
    const { workspace } = await library();
    expect((await workspace.getEpisode("first-light", "_", "_"))?.title).toBeNull();
    expect((await workspace.getEpisode("first-light", "010-dawn", "_"))?.title).toBeNull();
    expect((await workspace.getEpisode("first-light", "010-dawn", "010-sun-rises"))?.title).toBeNull();
    expect((await workspace.getEpisode("first-light", "010-dawn", "020-gulls"))?.title).toBe("Gulls");
    expect((await workspace.getEpisode("drafts", "first-try", "ep-01"))?.title).toBeNull();
    expect((await workspace.getEpisode("lessons", "poems", "ep02"))?.title).toBe("The second one");
  });

  it("is null in the films' list and in the film's tree, as in the lists", async () => {
    const { app } = await library();
    const films = (await app.inject({ method: "GET", url: "/api/films" })).json();
    expect(validateLibraryAnswer("FilmList", films)).toEqual([]);
    expect(films.map((f: { slug: string; title: string | null }) => [f.slug, f.title])).toEqual([["first-light", null], ["tide", "Tide"]]);
    const tree = (await app.inject({ method: "GET", url: "/api/films/first-light/tree" })).json();
    expect(validateLibraryAnswer("FilmTree", tree)).toEqual([]);
    expect(tree.title).toBeNull();
    expect(tree.scenes[0].title).toBeNull();
    expect(tree.scenes[0].shots.map((s: { title: string | null }) => s.title)).toEqual([null, "Gulls"]);
  });

  it("is never the slug in words, anywhere", async () => {
    const { app, workspace } = await library();
    const said = JSON.stringify([
      await workspace.listChannels(),
      await workspace.listSeries("first-light"),
      await workspace.listEpisodes("first-light", "010-dawn"),
      await workspace.listSeries("drafts"),
      await workspace.listEpisodes("drafts", "first-try"),
      await workspace.getEpisode("first-light", "_", "_"),
      (await app.inject({ method: "GET", url: "/api/films" })).json(),
      (await app.inject({ method: "GET", url: "/api/films/first-light/tree" })).json(),
    ]);
    for (const words of ["Drafts", "First Light", "010 Dawn", "010 Sun Rises", "First Try", "Ep 01"]) expect(said).not.toContain(words);
  });
});

describe("the rule (#207)", () => {
  it("takes a manifest's title when it is a string with something in it, else null", () => {
    expect(unitTitle({ title: "Tide" })).toBe("Tide");
    expect(unitTitle({ title: "" })).toBeNull();
    expect(unitTitle({ title: "   " })).toBeNull();
    expect(unitTitle({ title: 7 })).toBeNull();
    expect(unitTitle({})).toBeNull();
    expect(unitTitle(null)).toBeNull();
    expect(unitTitle([])).toBeNull();
  });

  it("names a unit by its title, else by its slug", () => {
    expect(unitName({ slug: "first-light", title: null })).toBe("first-light");
    expect(unitName({ slug: "tide", title: "Tide" })).toBe("Tide");
  });
});
