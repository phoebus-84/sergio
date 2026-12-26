// A channel, a series and an episode asked for where a link that leads to
// nothing has the name, or is the folder such units are kept in: refused in
// words that say so, by the agent's tool and by the route, and nothing is made
// where the link says. (A film, a scene and a shot: film/tests/unit-place.test.ts.)

import { afterEach, beforeEach, expect, it } from "vitest";
import { existsSync, lstatSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { askedThrough, inOneGo } from "@studio/contracts/src/doors.mjs";
import { createFilm } from "@studio/film";
import { createChannelWorkspace, createEpisodeWorkspace, createSeriesWorkspace } from "../../agent/src/workspace-authoring.js";
import { createEpisode } from "../src/workspace/create-episode.js";
import { createChannel, createSeries } from "../src/workspace/create-units.js";

const text = { title: "New", description: "x" };
let top: string;
let root: string;
beforeEach(async () => {
  top = mkdtempSync(join(tmpdir(), "gw-at-a-link-"));
  root = join(top, "library");
  await createChannelWorkspace({ slug: "harbour", ...text }, root);
  await createSeriesWorkspace({ channel: "harbour", slug: "tides", ...text }, root);
});
afterEach(() => rmSync(top, { recursive: true, force: true }));

const channel = [() => createChannelWorkspace({ slug: "new", ...text }, root), () => createChannel(root, { slug: "new", ...text })] as const;
const series = [() => createSeriesWorkspace({ channel: "harbour", slug: "new", ...text }, root), () => createSeries(root, "harbour", { slug: "new", ...text })] as const;
const episode = [() => createEpisodeWorkspace({ channel: "harbour", series: "tides", slug: "new", ...text }, root), () => createEpisode(root, "harbour", "tides", { slug: "new", ...text })] as const;

it.each([
  ["a channel", "new", channel, /already/],
  ["a series", "harbour/series/new", series, /already/],
  ["an episode", "harbour/series/tides/episodes/new", episode, /already/],
  ["the first series of a channel", "harbour/series", series, /leads to nothing/],
  ["the first episode of a series", "harbour/series/tides/episodes", episode, /leads to nothing/],
  ["a film", "new", [() => inOneGo(root, () => createFilm(root, { slug: "new", title: "New" })), async () => { throw new Error("already"); }], /already/],
] as const)("%s where a link leads to nothing", async (_what, at, [tool, route], said) => {
  for (const nowhere of [join(top, "outside"), join(root, "harbour", "nowhere")]) {
    for (const by of ["agent", "human"] as const) {
      rmSync(join(root, at), { recursive: true, force: true });
      symlinkSync(nowhere, join(root, at));
      const asked = (make: () => Promise<unknown>) => askedThrough({ by, entry: "a test" }, make);
      await expect(asked(tool)).rejects.toThrow(new RegExp(`${at}( is not made: a symbolic link is there, and|, a symbolic link,) leads to nothing`));
      await expect(asked(route)).rejects.toThrow(said);
      expect([existsSync(nowhere), lstatSync(join(root, at)).isSymbolicLink()]).toEqual([false, true]);
    }
  }
});
