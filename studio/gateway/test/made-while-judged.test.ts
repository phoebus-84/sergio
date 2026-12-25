// ---------------------------------------------------------------------------
// A person's move, judged while units are made with no pause
// ---------------------------------------------------------------------------
// A move is judged by the library as it is, and again where something was
// changed meanwhile that counts for it, a few times at most (contracts
// file-history.mjs). A unit made is nothing to it: whoever makes it says where
// it writes. Here one is made each time the move is judged, so that no pause
// is ever there: no clock is counted on.
// ---------------------------------------------------------------------------

import { afterAll, beforeAll, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askedThrough, atTheDoors, inOneGo } from "@studio/contracts/src/doors.mjs";
import { moveFile } from "@studio/contracts/src/file-history.mjs";
import { putFile, putMade } from "@studio/contracts/src/guarded-write.mjs";
import { madeAtOnce } from "@studio/contracts/src/one-at-a-time.mjs";
import { createFilm, createScene, createShot, editCut, shotUnit } from "@studio/film";
import { applyStyle } from "@studio/style";
import { createChannelWorkspace, createEpisodeWorkspace, createSeriesWorkspace } from "../../agent/src/workspace-authoring.js";
import { createEpisode } from "../src/workspace/create-episode.js";
import { createChannel, createSeries } from "../src/workspace/create-units.js";

const text = { title: "New", description: "x" };
let root: string;
beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "gw-while-judged-")));
  await createChannelWorkspace({ slug: "harbour", ...text }, root);
  await createSeriesWorkspace({ channel: "harbour", slug: "boats", ...text }, root);
  createFilm(root, { slug: "tide", title: "Tide" });
  createScene(root, { film: "tide", slug: "storm", title: "Storm" });
  createShot(root, { film: "tide", scene: "storm", slug: "sea", title: "Sea", source: "stock" });
  writeFileSync(join(root, "harbour/notes.md"), "a person's");
  // A person's settings, kept elsewhere: what is written there counts.
  mkdirSync(join(root, "harbour/series/linked"));
  symlinkSync(join(root, "harbour/kept-settings.md"), join(root, "harbour/series/linked/settings.yaml"));
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

/** Move a person's file, with `make` done each time the move is judged; how it ended, and how often it was judged. */
async function movedWhile(make: (n: number) => Promise<unknown> | unknown) {
  let judged = 0;
  const [from, to] = existsSync(join(root, "harbour/notes.md")) ? ["notes.md", "moved.md"] : ["moved.md", "notes.md"];
  const { outcome } = await moveFile({ root, levelDir: join(root, "harbour"), unit: null, origin: "human", writer: "gateway" }, {
    from, to,
    allow: async () => {
      judged += 1;
      await askedThrough({ by: "agent", entry: "a test" }, () => make(judged));
      return null;
    },
  });
  return [outcome, judged];
}

it.each<[string, (slug: string) => Promise<unknown>]>([
  ["a channel, by the agent's tool", (slug) => createChannelWorkspace({ slug, ...text }, root)],
  ["a series, by the agent's tool", (slug) => createSeriesWorkspace({ channel: "harbour", slug, ...text }, root)],
  ["an episode, by the agent's tool", (slug) => createEpisodeWorkspace({ channel: "harbour", series: "boats", slug, ...text }, root)],
  ["a channel, by the gateway's route", (slug) => createChannel(root, { slug, ...text })],
  ["a series, by the gateway's route", (slug) => createSeries(root, "harbour", { slug, ...text })],
  ["an episode, by the gateway's route", (slug) => createEpisode(root, "harbour", "boats", { slug, ...text })],
  ["a film", (slug) => inOneGo(root, () => createFilm(root, { slug, title: "New" }))],
  ["a scene that joins a sequence", (slug) => inOneGo(root, () => createScene(root, { film: "tide", slug, title: "New", sequence: "one" }))],
  ["a shot", (slug) => inOneGo(root, () => createShot(root, { film: "tide", scene: "storm", slug, title: "New", source: "stock" }))],
  ["a film with its style", async (slug) => { await inOneGo(root, () => createFilm(root, { slug, title: "New" })); await applyStyle(root, { project: slug }, { style: "risograph" }); }],
])("%s, made each time a person's move is judged, is no reason to judge it again", async (what, make) => {
  const word = what.replace(/[^a-z]+/g, "-");
  for (const again of [1, 2]) expect(await movedWhile((n) => make(`${word}-${again}-${n}`)), String(again)).toEqual(["moved", 1]);
});

it("a move is judged by many units as by one", async () => {
  expect(await movedWhile(() => { for (let i = 0; i < 20_000; i += 1) madeAtOnce(root, { places: [join(root, `harbour/series/boats/episodes/e${i >> 3}/file-${i % 8}.json`)] }); })).toEqual(["moved", 1]);
});

it.each<[string, () => Promise<unknown>]>([
  ["a file where a link has it read as a person's settings", () => askedThrough({ by: "human", entry: "a test" }, () => inOneGo(root, () => putFile(join(root, "harbour/kept-settings.md"), "agent:\n  mode: free\n")))],
  ["settings that say something", () => askedThrough({ by: "human", entry: "a test" }, () => inOneGo(root, () => putFile(join(root, "harbour/series/boats/settings.yaml"), "agent:\n  mode: free\n")))],
  ["settings told by their place", async () => madeAtOnce(root, { places: [join(root, "harbour/series/boats/settings.yaml")] })],
  ["a cut's record", () => inOneGo(root, () => editCut(root, shotUnit("tide", "storm", "sea"), [{ op: "add-clip", track: "v1", clip: { id: "a", source: { color: "#101820" }, duration: 24 } }], { editor: "agent" }))],
  ["a reference picture's record", () => askedThrough({ by: "human", entry: "a test" }, () => inOneGo(root, () => putFile(join(root, "harbour/references/one.reference.json"), "{}")))],
  ["a film made of a channel", () => askedThrough({ by: "human", entry: "a test" }, () => inOneGo(root, () => putFile(join(root, "harbour/film.yaml"), "slug: harbour\n"))).finally(() => rmSync(join(root, "harbour/film.yaml"), { force: true }))],
  ["a folder with a link in it", () => atTheDoors(root, () => {
    mkdirSync(join(root, "harbour/.made"));
    symlinkSync(join(root, "harbour/kept-settings.md"), join(root, "harbour/.made/settings.md"));
    putMade(join(root, "harbour/.made"), join(root, "harbour/with-a-link"));
  })],
  ["a file in the place of another", async () => {
    writeFileSync(join(root, "harbour/was.md"), "x");
    writeFileSync(join(root, "harbour/.made.md"), "y");
    await atTheDoors(root, () => putMade(join(root, "harbour/.made.md"), join(root, "harbour/was.md")));
  }],
])("%s, made while a person's move is judged, has it judged again", async (_what, make) => {
  expect(await movedWhile((n) => (n === 1 ? make() : undefined))).toEqual(["moved", 2]);
});
