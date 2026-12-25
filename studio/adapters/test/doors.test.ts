// Every place an adapter writes at is asked for (contracts doors.mjs): one
// where a person's settings are kept is not the agent's to write, and one where
// the engine keeps a record is nobody's; and the stage says so, rather than end
// with nothing made. The places are found by letting each adapter write.

import { afterAll, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { everyPlace } from "../../contracts/scripts/lib/every-place.mjs";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { specEpisode } from "@studio/episode/testing";
import { assembleCut, createFilm, createScene, createShot, editCut, filmUnit, sceneUnit, shotUnit } from "@studio/film";
import { STUDIO_ADAPTERS } from "../src/index.js";
import { REF, wav } from "./helpers.js";

const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));
const library = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "adapter-doors-")));
  roots.push(root);
  return root;
};
const AN_EPISODE = "childrens/series/fairy-tales/episodes/ep";
const put = (root: string, file: string, content: string | Buffer) => {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), content);
};
const episode = (files: Record<string, string | Buffer>) => () => {
  const root = library();
  mkdirSync(join(root, AN_EPISODE, "artifacts"), { recursive: true });
  for (const [file, content] of Object.entries(files)) put(root, `${AN_EPISODE}/${file}`, content);
  return root;
};
const NARRATED = {
  "artifacts/narration/s1.wav": wav(1),
  "artifacts/narration/narration-manifest.json": JSON.stringify({ entries: [{ segmentId: "s1", wav: { path: "artifacts/narration/s1.wav", durationSeconds: 1 } }], captions: [{ segmentId: "s1", text: "Once" }] }),
};
const film = async () => {
  const root = library();
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "010", title: "One" });
  createShot(root, { film: "tide", scene: "010", slug: "a", title: "A", source: "graphics" });
  editCut(root, shotUnit("tide", "010", "a"), [{ op: "add-clip", track: "v1", clip: { id: "c", source: { color: "#204060" }, duration: 12 } }]);
  await assembleCut(root, sceneUnit("tide", "010"));
  await assembleCut(root, filmUnit("tide"));
  return root;
};
const spec = () => {
  const root = library();
  specEpisode(join(root, "sample/series/poetry/episodes/morning"), { channel: "sample", series: "poetry", episode: "morning" });
  return root;
};

const CASES: [id: string, make: () => string | Promise<string>, ref: { channel: string; series: string; episode: string }, place: string][] = [
  ["illustrations-from-assets", episode({ "assets/images/s1.png": "a picture" }), REF, `${AN_EPISODE}/artifacts/frames/s1.png`],
  ["narration-captions", episode(NARRATED), REF, `${AN_EPISODE}/artifacts/captions.srt`],
  ["narration-timing", episode(NARRATED), REF, `${AN_EPISODE}/artifacts/timing.json`],
  ["render-qa", episode({}), REF, `${AN_EPISODE}/artifacts/qa-report.json`],
  ["render-qa", episode({ "output/one.mp4": "no video" }), REF, `${AN_EPISODE}/artifacts/qa-report.json`],
  ["series-check", spec, { channel: "sample", series: "poetry", episode: "morning" }, "sample/series/poetry/episodes/morning/artifacts/series-check.json"],
  ["cut-render", film, filmUnit("tide"), "tide/artifacts/cut-render.json"],
];

it.each(CASES)("%s", async (id, make, ref, place) => {
  const adapter = STUDIO_ADAPTERS.find((each) => each.id === id)!;
  const answers = await everyPlace({
    make, project: ref.channel, film: ref.channel === "tide", only: new RegExp(`^${place.replace(/[.]/g, "\\.")}$`),
    run: (root) => adapter.perform({ episodeDir: episodePath(root, ref.channel, ref.series, ref.episode), ref, log: () => undefined }),
  });
  // A film's render is there by then, and stays.
  const beside = id === "cut-render" ? expect.any(Array) : [];
  expect(answers).toEqual([
    { file: place, kept: "a person", by: "agent", code: "operator", whole: true, beside },
    { file: place, kept: "the engine", by: "human", code: "ENGINE_RECORD", whole: true, beside },
  ]);
}, 60_000);
