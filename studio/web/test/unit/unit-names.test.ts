// An untitled unit is shown by its slug (#207). The gateway answers
// `title: null` for a unit whose manifest has none; the studio names it by
// its slug, by the contracts' one rule (unitName), in the library's tree and
// in a film's.

import { expect, test } from "vitest";
import { buildFixtureTree } from "$lib/fixtures";
import { nameUnits, type FilmTree } from "$lib/film-types";

test("the library's tree names an untitled channel, series and episode by its slug", () => {
  const tree = buildFixtureTree({
    channels: [{ slug: "first-light", title: null, seriesCount: 1, kind: "film" }, { slug: "lessons", title: "Lessons of the sea", seriesCount: 0, kind: "channel" }],
    seriesByChannel: { "first-light": [{ slug: "010-dawn", title: null, episodeCount: 1 }] },
    episodesBySeries: {
      "first-light/010-dawn": [{ slug: "010-sun-rises", title: null, status: "idle", currentDeliverable: false, blocked: false, lastActivity: "2026-12-15T00:00:00Z" }],
    },
  });
  expect(tree.channels.map((c) => c.title)).toEqual(["first-light", "Lessons of the sea"]);
  expect(tree.channels[0]!.series[0]!.title).toBe("010-dawn");
  expect(tree.channels[0]!.series[0]!.episodes[0]!.title).toBe("010-sun-rises");
});

test("a film's tree names each untitled unit by its slug", () => {
  const unit = (level: string, slug: string, title: string | null) => ({ level, slug, title, key: slug, ref: {}, path: slug, manifest: null, manifestProblems: [], status: {}, render: null, url: null, renderUrl: null, posterUrl: null });
  const answer = {
    ...unit("film", "first-light", null),
    scenes: [{ ...unit("scene", "010-dawn", null), sequence: null, act: null, missingShots: [], shots: [unit("shot", "010-sun-rises", null), unit("shot", "020-gulls", "Gulls")] }],
  } as unknown as FilmTree;
  const named = nameUnits(answer);
  expect(named.title).toBe("first-light");
  expect(named.scenes[0]!.title).toBe("010-dawn");
  expect(named.scenes[0]!.shots.map((s) => s.title)).toEqual(["010-sun-rises", "Gulls"]);
});
