// ---------------------------------------------------------------------------
// A film at a glance: every scene and shot in order, and where each stands
// ---------------------------------------------------------------------------
// What the studio's film workspace draws and what the agent reads before it
// decides what to do next: the running order, each unit's manifest and its
// problems, whether it has a cut, whether its renders are still what it would
// render, how long the film runs. Read-only, and tolerant: a unit that cannot
// be read is in the tree with what is wrong with it.
// ---------------------------------------------------------------------------

import { referenceLook, type ReferenceLook } from "@studio/contracts/src/research.mjs";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { SCENES_CONTAINER, SHOTS_CONTAINER, filmPath, scenePath } from "@studio/contracts/src/layout.mjs";
import { unitTitle } from "@studio/contracts/src/unit-title.mjs";
import { approachInForce, type ApproachInForce, type FilmManifest, type ManifestProblem, type SceneManifest, type ShotManifest } from "@studio/contracts/src/film.mjs";
import { cutStatus, type CutStatus, type RenderState } from "./cut-render.js";
import {
  FilmError, filmUnit, levelOf, libraryRelative, listScenes, listShots, readManifest, sceneUnit, shotUnit, unitDir, unitKey,
  type FilmLevel, type UnitRef,
} from "./units.js";

export interface UnitNode<M> {
  level: FilmLevel;
  ref: UnitRef;
  /** `film/_/_`: what the gateway's routes and the agent's tools take. */
  key: string;
  slug: string;
  /** The manifest's title; null when it has none, and a reader shows the slug (#207, unitTitle). */
  title: string | null;
  /** The unit's directory, relative to the library. */
  path: string;
  manifest: M | null;
  manifestProblems: ManifestProblem[];
  /** How the unit is meant to be made, part by part: its scene's own part, else the film's, with where each comes from (#300). */
  approach: ApproachInForce;
  status: CutStatus;
  /** The unit's render to look at — the final when fresh, else the newest — as a path relative to the library. */
  render: { path: string; renderId: string; quality: "final" | "preview"; fresh: boolean; durationSeconds: number; poster: string | null } | null;
}

export interface ShotNode extends UnitNode<ShotManifest> {
  level: "shot";
}

export interface SceneNode extends UnitNode<SceneManifest> {
  level: "scene";
  sequence: string | null;
  act: string | null;
  shots: ShotNode[];
  /** Shots the scene's manifest names that are not on disk. */
  missingShots: string[];
}

export interface FilmTree extends UnitNode<FilmManifest> {
  level: "film";
  scenes: SceneNode[];
  /** Scenes the film's sequences name that are not on disk. */
  missingScenes: string[];
  totals: {
    scenes: number;
    shots: number;
    /** How long the film runs: its own cut's length, or the sum of its scenes' when it has none. */
    seconds: number;
    byState: Record<RenderState, number>;
  };
}

function renderOf(root: string, ref: UnitRef, status: CutStatus): UnitNode<unknown>["render"] {
  const pick = status.final?.fresh ? status.final : status.preview?.fresh ? status.preview : status.final ?? status.preview;
  if (!pick) return null;
  const output = join(unitDir(root, ref), "output");
  const poster = join(output, `${pick.renderId}.jpg`);
  return {
    path: libraryRelative(root, join(output, pick.path)),
    renderId: pick.renderId, quality: pick.quality, fresh: pick.fresh, durationSeconds: pick.durationSeconds,
    poster: existsSync(poster) ? libraryRelative(root, poster) : null,
  };
}

/** A unit as the tree has it; `approach` reads its manifest, when it is a scene's, before the film's (`approachOf`). */
function node<M extends { title?: string }>(root: string, ref: UnitRef, slug: string, approachOf: (manifest: M | null) => ApproachInForce, references: ReferenceLook): UnitNode<M> {
  const { manifest, problems } = readManifest<M>(root, ref);
  const status = cutStatus(root, ref, references);
  return {
    level: levelOf(ref), ref, key: unitKey(ref), slug,
    title: unitTitle(manifest),
    path: libraryRelative(root, unitDir(root, ref)),
    manifest, manifestProblems: problems, approach: approachOf(manifest), status, render: renderOf(root, ref, status),
  };
}

/** One scene with its shots. `filmManifest` is the film's, when the caller has read it. */
export function sceneNode(
  root: string, film: string, scene: string, placed: { sequence: string | null; act: string | null } = { sequence: null, act: null },
  filmManifest: FilmManifest | null = readManifest<FilmManifest>(root, filmUnit(film)).manifest,
  references: ReferenceLook = referenceLook(root, film),
): SceneNode {
  if (!existsSync(join(scenePath(root, film, scene)))) throw new FilmError(`there is no scene ${film}/${scene}`, "no-unit");
  const shots = listShots(root, film, scene);
  const self = node<SceneManifest>(root, sceneUnit(film, scene), scene, (manifest) => approachInForce(filmManifest, manifest), references) as UnitNode<SceneManifest> & { level: "scene" };
  // A shot is made the way its scene is.
  const approach = () => self.approach;
  return {
    ...self,
    ...placed,
    shots: shots.order.map((shot) => node<ShotManifest>(root, shotUnit(film, scene, shot), shot, approach, references) as ShotNode),
    missingShots: shots.missing,
  };
}

/** The whole film. */
export function filmTree(root: string, film: string): FilmTree {
  const ref = filmUnit(film);
  if (!existsSync(filmPath(root, film))) throw new FilmError(`there is no film ${film}`, "no-unit");
  // The film's reference pictures are read once for all its cuts.
  const references = referenceLook(root, film);
  const base = node<FilmManifest>(root, ref, film, (manifest) => approachInForce(manifest, null), references) as UnitNode<FilmManifest> & { level: "film" };
  const order = listScenes(root, film);
  const scenes = order.scenes.map(({ scene, sequence, act }) => sceneNode(root, film, scene, { sequence, act }, base.manifest, references));
  const byState = { "no-cut": 0, "invalid-cut": 0, blocked: 0, "not-rendered": 0, stale: 0, preview: 0, current: 0 } as Record<RenderState, number>;
  let shots = 0;
  for (const scene of scenes) {
    byState[scene.status.state] += 1;
    for (const shot of scene.shots) {
      byState[shot.status.state] += 1;
      shots += 1;
    }
  }
  const sceneSeconds = scenes.reduce((sum, scene) => sum + (scene.status.cut.seconds || scene.shots.reduce((s, shot) => s + (shot.status.cut.seconds || shot.manifest?.durationSeconds || 0), 0)), 0);
  return {
    ...base,
    scenes,
    missingScenes: order.missing,
    totals: { scenes: scenes.length, shots, seconds: base.status.cut.seconds || sceneSeconds, byState },
  };
}

/** What a unit should do next, in a sentence: the first thing in the way of the film's final render. */
export function nextSteps(tree: FilmTree, limit = 12): { unit: string; state: RenderState; todo: string }[] {
  const steps: { unit: string; state: RenderState; todo: string }[] = [];
  const consider = (unit: UnitNode<unknown>) => {
    if (unit.status.state === "current") return;
    steps.push({ unit: unit.key, state: unit.status.state, todo: unit.status.reason });
  };
  for (const scene of tree.scenes) {
    for (const shot of scene.shots) consider(shot);
    consider(scene);
  }
  consider(tree);
  return steps.slice(0, limit);
}

export const CONTAINERS = { scenes: SCENES_CONTAINER, shots: SHOTS_CONTAINER } as const;
