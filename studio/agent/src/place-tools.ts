// ---------------------------------------------------------------------------
// The places of a channel and of its series (ADR-0133)
// ---------------------------------------------------------------------------
// A place that several episodes go back to: what it is called, what it is, its
// pictures, kept once in the channel or the series (`locations/<id>/`). These
// tools read, make and change its record by @studio/cast's functions, which a
// person's application goes by too, and say in an episode's own record which
// places it uses. A film's places are its bible's entries and have none of this.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { PlaceError, createPlace, findPlace, listPlaces, ownerLabel, placeOwner, placeOwners, updatePlace, type Place, type PlaceLevel, type SeenOnDisk } from "@studio/cast";
import { changeEpisodeManifest } from "@studio/episode";
import { journalChange } from "@studio/contracts/src/file-history.mjs";
import { episodePath, isLevelName, seriesPath } from "@studio/contracts/src/layout.mjs";
import { statSync } from "node:fs";
import { resolveConfig } from "./config.js";
import { runBy } from "./run-context.js";

const LEVEL = {
  channel: Type.String({ description: "The channel" }),
  series: Type.Optional(Type.String({ description: "A series of the channel, for the places it sees or for one of its own. Omitted: the channel itself" })),
};
const PICTURES = Type.Array(Type.Object({
  path: Type.String({ description: "A file of the place's own folder, by its path from there: pictures/quay.png is locations/<id>/pictures/quay.png" }),
  note: Type.Optional(Type.String({ description: "What it shows: from where, at what hour" })),
}));

const isFolder = (dir: string): boolean => statSync(dir, { throwIfNoEntry: false })?.isDirectory() ?? false;

/** The level a call names: there, and no film's. */
function levelOf(root: string, { channel, series }: { channel: string; series?: string }): PlaceLevel {
  // Taken as left out, a name that is none would change the channel's for one series.
  if (series !== undefined && !isLevelName(series)) throw new PlaceError(`${JSON.stringify(String(series).slice(0, 80))} is no name of a series: give its own, or, for the channel itself, leave \`series\` out`, "bad-slug");
  const level: PlaceLevel = { channel, ...(series === undefined ? {} : { series }) };
  placeOwners(root, level);
  return level;
}

const labelOf = (level: PlaceLevel): string => ownerLabel(placeOwner(level));

function describe(owner: string, place: Place): string {
  return [
    `${place.name} (${owner}/${place.id})${place.tags?.length ? ` · ${place.tags.join(", ")}` : ""}`,
    ...(place.text ? [place.text] : ["  no text yet: say what it is, what it looks like and what never changes about it"]),
    ...(place.pictures ?? []).map(({ path, note }) => `  ▸ locations/${place.id}/${path}${note ? ` — ${note}` : ""}`),
  ].join("\n");
}

function line({ id, owner, read, hides, instead }: SeenOnDisk): string {
  const at = ownerLabel(owner);
  if (read.state === "usable") return `● ${id} — ${read.place.name}, of ${at}${hides ? `, seen in place of ${ownerLabel(hides)}'s` : ""} · ${read.place.pictures?.length ?? 0} picture(s)`;
  if (read.state === "not-read") return `? ${id}, of ${at}: ${read.problem.message}. Which place it is, is not known`;
  return `✗ ${id}, of ${at}: it cannot be used: ${read.problems.map((p) => `${p.path} ${p.message}`).slice(0, 3).join("; ")}${instead ? `. ${ownerLabel(instead)}'s is used instead` : ""}`;
}

export function registerPlaceTools(pi: ExtensionAPI): void {
  const root = async (): Promise<string> => (await resolveConfig()).libraryRoot;
  const ok = (text: string, details: Record<string, unknown>) => ({ content: [{ type: "text" as const, text }], details });

  pi.registerTool({
    name: "pva_places",
    label: "Places",
    description:
      "The places a channel or a series has for its episodes to go back to, or with id one in full: its text and its pictures. " +
      "A series sees its own and its channel's; its own of the same id is seen in place of the channel's, whole. " +
      "Read a place before writing, drawing or filming in it. A film's places are its locations/<name>.md and pva_location_sets.",
    parameters: Type.Object({ ...LEVEL, id: Type.Optional(Type.String({ description: "A place's id: show it in full. Omitted: list them" })) }),
    async execute(_id, params) {
      const library = await root();
      const level = levelOf(library, params);
      if (params.id !== undefined) {
        const found = await findPlace(library, level, params.id);
        if ("missing" in found) throw new PlaceError(found.missing, "no-place");
        return ok(describe(ownerLabel(found.owner), found.place), { place: found.place, owner: ownerLabel(found.owner) });
      }
      const { places, unread } = await listPlaces(library, level);
      const lines = [...places.map(line), ...unread.map((each) => `? ${each}`)];
      return ok(lines.length === 0 ? `${labelOf(level)} has no place yet: make one with pva_create_place` : [`Places ${labelOf(level)} sees:`, ...lines].join("\n"), {
        places: places.map(({ id, owner, read, hides, instead }) => ({ id, owner: ownerLabel(owner), state: read.state, name: read.state === "usable" ? read.place.name : null, hides: hides && ownerLabel(hides), instead: instead && ownerLabel(instead) })),
      });
    },
  });

  pi.registerTool({
    name: "pva_create_place",
    label: "Create Place",
    description:
      "Make a place that several episodes go back to, in a channel or, with series, in one of its series: locations/<id>/location.yaml, with its name, its text, its pictures and its tags. " +
      "A series' place of the same id as its channel's is seen in its place, whole: nothing of the channel's is added to it. " +
      "Never overwrites. The record is changed with pva_update_place, never by its file.",
    parameters: Type.Object({
      ...LEVEL,
      id: Type.String({ description: "Lowercase slug, stable: episodes name the place by it" }),
      name: Type.String({ description: "What it is called" }),
      text: Type.Optional(Type.String({ description: "What it is, what it looks like, its light, and what never changes about it" })),
      pictures: Type.Optional(PICTURES),
      tags: Type.Optional(Type.Array(Type.String())),
    }),
    async execute(_id, params) {
      const library = await root();
      const { channel, series, ...input } = params;
      const level = levelOf(library, { channel, ...(series === undefined ? {} : { series }) });
      const place = await createPlace(library, level, input);
      return ok(`✅ made\n${describe(labelOf(level), place)}`, { place, owner: labelOf(level) });
    },
  });

  pi.registerTool({
    name: "pva_update_place",
    label: "Update Place",
    description:
      "Change a place of a channel or, with series, of the series itself. What is not named stays; what is given takes the whole place of what was, and null takes it away. " +
      "A channel's place changed is changed for every series that sees it. What it replaces is kept in the history.",
    parameters: Type.Object({
      ...LEVEL,
      id: Type.String({ description: "The place's id" }),
      name: Type.Optional(Type.String()),
      text: Type.Optional(Type.Union([Type.String(), Type.Null()])),
      pictures: Type.Optional(Type.Union([PICTURES, Type.Null()], { description: "All its pictures, in their order" })),
      tags: Type.Optional(Type.Union([Type.Array(Type.String()), Type.Null()], { description: "All its tags" })),
    }),
    async execute(_id, params) {
      const library = await root();
      const { channel, series, id, ...patch } = params;
      const level = levelOf(library, { channel, ...(series === undefined ? {} : { series }) });
      if (Object.values(patch).every((value) => value === undefined)) throw new PlaceError("nothing to change: give a name, a text, pictures or tags", "bad-input");
      const place = await updatePlace(library, level, id, patch);
      return ok(`✅ changed\n${describe(labelOf(level), place)}`, { place, owner: labelOf(level) });
    },
  });

  pi.registerTool({
    name: "pva_use_places",
    label: "Places of an Episode",
    description:
      "Say which places an episode uses, by the ids its series sees them by (pva_places): what a person sees each place is used in. " +
      "All of them: the list takes the place of the one there was, and an empty one takes it away.",
    parameters: Type.Object({
      channel: Type.String({ description: "The channel" }),
      series: Type.String({ description: "The series of the episode" }),
      episode: Type.String({ description: "The episode" }),
      places: Type.Array(Type.String(), { description: "The ids of the places it uses, all of them" }),
    }),
    async execute(_id, params) {
      const library = await root();
      const { channel, series, episode, places } = params;
      const level = levelOf(library, { channel, series });
      if (!isFolder(seriesPath(library, channel, series)) || !isFolder(episodePath(library, channel, series, episode))) throw new PlaceError(`there is no episode ${channel}/${series}/${episode}`, "no-unit");
      const missing: string[] = [];
      for (const id of new Set(places)) {
        const found = await findPlace(library, level, id);
        if ("missing" in found) missing.push(`${id}: ${found.missing}`);
      }
      if (missing.length > 0) throw new PlaceError(`nothing was changed. ${missing.join("; ")}`, "no-place");
      const ref = { channel, series, episode };
      const { keys } = await changeEpisodeManifest(library, ref, { places: [...new Set(places)] });
      if (keys.length > 0) {
        const by = runBy();
        await journalChange(library, ref, { type: "manifest-changed", data: { document: "manifest", keys, origin: by.origin } }, { writer: by.writer, correlationId: by.correlationId });
      }
      return ok(`${keys.length > 0 ? "✅ changed" : "● nothing to change"}: ${channel}/${series}/${episode} uses ${places.length > 0 ? [...new Set(places)].join(", ") : "no place of its series or its channel"}`, { places: [...new Set(places)] });
    },
  });
}
