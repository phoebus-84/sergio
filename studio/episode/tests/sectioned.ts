// A small episode in three sections, on disk: compiled by a release whose own
// code wraps poetry-short's, one section for each picture, drawn at 64×36
// unless another size is asked for.

import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sealTemplateCode } from "../src/template-code.js";
import { editSpec, releaseCodeEpisode, type SpecEpisodeOptions } from "../src/testing.js";

export const REF = { channel: "sample", series: "poetry", episode: "morning" };
export const seriesOf = (root: string) => join(root, REF.channel, "series", REF.series);
export const dirOf = (root: string) => join(seriesOf(root), "episodes", REF.episode);

/** One section a picture, cut in the middle of the crossfades; and a picture small enough to draw in a test. */
const wrapping = (fit: string, version: string, [width, height]: readonly [number, number]) => `
import { compiler as base } from "./base";
export const compiler = {
  ...base, version: "${version}",
  compile(input) {
    const made = base.compile(input);
    if (!made.ok) return made;
    const { timeline } = made;
    const panels = timeline.tracks.find((track) => track.id === "panels").items;
    const cuts = panels.map((panel, i) => (i === 0 ? 0 : panel.from + (panel.transitionIn ? 6 : 0)));
    timeline.sections = panels.map((panel, i) => ({ id: ["opening", "cup", "cat"][i] ?? "more-" + i, from: cuts[i], duration: (cuts[i + 1] ?? timeline.durationInFrames) - cuts[i], ...(i === 0 ? { chapter: { title: "The room" } } : {}) }));
    for (const panel of panels) panel.props = { ...panel.props, fit: "${fit}" };
    timeline.derivedFrom.compiler.version = "${version}";
    timeline.resolution = { width: ${width}, height: ${height} };
    timeline.profile = { ...timeline.profile, id: "tiny", width: ${width}, height: ${height}, safeZone: { top: 1, right: 1, bottom: 1, left: 1 } };
    return made;
  },
};
`;

async function seal(root: string, version: string, fit: string, size: readonly [number, number] = [64, 36]): Promise<void> {
  const release = join(seriesOf(root), "templates", "poetry-short", version);
  writeFileSync(join(release, "compiler", "index.ts"), wrapping(fit, version, size));
  const file = join(release, "series-template.json");
  const manifest = JSON.parse(readFileSync(file, "utf-8"));
  manifest.version = version;
  manifest.compiler = { ...manifest.compiler, version };
  // poetry-short's rules are of its own timeline, and of its own size.
  delete manifest.validator;
  rmSync(join(release, "validator"), { recursive: true, force: true });
  writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`);
  const spec = join(dirOf(root), "episode-spec.json");
  renameSync(spec, `${spec}.aside`);
  const sealed = await sealTemplateCode(seriesOf(root), "poetry-short", version);
  renameSync(`${spec}.aside`, spec);
  editSpec(dirOf(root), (doc) => { doc.template = { id: "poetry-short", version, hash: sealed.hash }; });
}

/** A library with the episode in it; its media are a few words each, and no pictures or sounds, unless they are given. */
export async function sectioned({ size, ...media }: SpecEpisodeOptions & { size?: readonly [number, number] } = {}): Promise<string> {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "episode-sections-")));
  const { releaseDir } = await releaseCodeEpisode(dirOf(root), REF, media);
  cpSync(join(releaseDir, "compiler", "index.ts"), join(releaseDir, "compiler", "base.ts"));
  await seal(root, "1.0.0", "cover", size);
  mkdirSync(join(dirOf(root), "journal"), { recursive: true });
  return root;
}

/** The same episode on a new release of its series' template, which places its pictures by `fit`. */
export async function restyled(root: string, fit: string): Promise<void> {
  const templates = join(seriesOf(root), "templates", "poetry-short");
  cpSync(join(templates, "1.0.0"), join(templates, "1.1.0"), { recursive: true });
  await seal(root, "1.1.0", fit);
}
