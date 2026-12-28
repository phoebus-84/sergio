// ---------------------------------------------------------------------------
// A film, a scene and a shot, made on disk by the gateway's routes (ADR-0125)
// ---------------------------------------------------------------------------
// Made once and whole, as a channel, a series and an episode are
// (create-units.ts, ADR-0083): built beside its place and given its name in
// one rename, or refused with nothing of it kept. A name that something has is
// refused, whatever the unit there lacks: to fill in what a unit lacks is not
// to make it. What each is made of is @studio/film's, which the agent's tools
// write too, and they ensure a unit instead.
// ---------------------------------------------------------------------------

import { dirname, join, relative } from "node:path";
import { projectKind, scenePath, shotPath } from "@studio/contracts/src/layout.mjs";
import {
  assertSlug, manifestName, newFilm, newScene, newShot,
  type CreateFilmInput, type CreateResult, type CreateSceneInput, type CreateShotInput, type NewUnit,
} from "@studio/film";
import { makeUnit, pathTaken, projectHolder, refuseTaken, withoutPlaces, type BeforeWrite, type NameHolder } from "./create-units.js";
import { listedEntry } from "./listed.js";

type Level = "film" | "scene" | "shot";

/** A unit of a film made: what is said of it, and which folder it is (Placed). */
export interface MadeFilmUnit<L extends Level> { created: CreateResult<L>; folder: string | null }

async function make<L extends Level>(root: string, level: L, unit: string, holder: () => NameHolder | null, layout: () => NewUnit<L>, beforeWrite?: BeforeWrite): Promise<MadeFilmUnit<L>> {
  return withoutPlaces(root, async () => {
    const taken = holder();
    if (taken) refuseTaken(level, taken, unit);
    const { path, ref, files, folders, joins } = layout();
    await beforeWrite?.(unit);
    const written = await makeUnit(root, path, level, unit, () => holder() ?? "folder", files, folders, level === "film" ? undefined : dirname(path), joins);
    return { created: { level, ref, path, createdFiles: written.files.map((file) => relative(root, file)), existingFiles: [] }, folder: written.place?.folder ?? null };
  });
}

/** What has the name of a scene or a shot: one of them, or a file, a link or a folder that is none. */
const holderAt = (at: string, name: string, level: "scene" | "shot") => (): NameHolder | null =>
  (!pathTaken(at) ? null : listedEntry(name, pathTaken(join(at, manifestName(level)))) ? level : "folder");

/** Make a film: refused when its name is taken by a film, a channel, or anything else at the library's top. */
export async function makeFilm(root: string, input: CreateFilmInput, beforeWrite?: BeforeWrite): Promise<MadeFilmUnit<"film">> {
  assertSlug("film", input.slug);
  return make(root, "film", input.slug, () => projectHolder(root, input.slug), () => newFilm(root, input), beforeWrite);
}

/** Make a scene of a film that is there. */
export async function makeScene(root: string, input: CreateSceneInput, beforeWrite?: BeforeWrite): Promise<MadeFilmUnit<"scene">> {
  assertSlug("film", input.film);
  assertSlug("scene", input.slug);
  const holder = projectKind(root, input.film) === "film" ? holderAt(scenePath(root, input.film, input.slug), input.slug, "scene") : () => null;
  return make(root, "scene", `${input.film}/${input.slug}`, holder, () => newScene(root, input), beforeWrite);
}

/** Make a shot of a scene that is there. */
export async function makeShot(root: string, input: CreateShotInput, beforeWrite?: BeforeWrite): Promise<MadeFilmUnit<"shot">> {
  assertSlug("film", input.film);
  assertSlug("scene", input.scene);
  assertSlug("shot", input.slug);
  const holder = projectKind(root, input.film) === "film" ? holderAt(shotPath(root, input.film, input.scene, input.slug), input.slug, "shot") : () => null;
  return make(root, "shot", `${input.film}/${input.scene}/${input.slug}`, holder, () => newShot(root, input), beforeWrite);
}
