// ---------------------------------------------------------------------------
// What a unit takes on disk beside its files, and what freeing it would drop
// (ADR-0088, ADR-0094)
// ---------------------------------------------------------------------------
// What a change replaces is kept in the unit's `.revisions`, whatever its
// size, and nothing removes it by itself. One tool says how much there is,
// with the previews, the media index and the turns' records; the other says
// what a person would drop by a rule. Dropping it is not a tool: what goes
// cannot be brought back, so only the operator does it, from the application.
// ---------------------------------------------------------------------------

import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { join } from "node:path";
import { parse as parseYaml } from "yaml";
import type { KeptFile, SpaceFreed, UnitSpace } from "@studio/contracts/bindings/ts/unit-space.js";
import { FREE_SPACE_DEFAULTS, freeSpace, sourceSpace, unitSpace } from "@studio/contracts/src/unit-space.mjs";
import { WORKSPACE_PARAMS, workspaceOf } from "./workspace-target.js";

export const KEPT_VERSIONS_TOOL = "pva_kept_versions";
export const PLAN_FREE_SPACE_TOOL = "pva_plan_free_space";

/** How many files the words name; the details hold every one. */
const NAMED = 12;

const size = (bytes: number): string => {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes, at = 0;
  while (value >= 1024 && at < units.length - 1) { value /= 1024; at += 1; }
  return `${at === 0 ? value : value.toFixed(1)} ${units[at]}`;
};
const some = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

function named(asked: string, files: readonly KeptFile[]): string[] {
  return [
    ...files.slice(0, NAMED).map((file) => `- ${file.unit === asked ? "" : `${file.unit}: `}${file.path}: ${some(file.count, "version")}, ${size(file.bytes)}, kept from ${file.oldest.slice(0, 10)} to ${file.newest.slice(0, 10)}${file.folder === undefined ? "" : `, really in ${file.folder ?? "a folder out of the library, where nothing is freed"}`}${file.why === "history" ? ", never freed: its history is read" : ""}`),
    ...(files.length > NAMED ? [`- and ${files.length - NAMED} smaller`] : []),
  ];
}

/** What someone put in the engine's folders. */
function describeStrays(strays: UnitSpace["strays"]): string[] {
  if (strays.length === 0) return [];
  const shown = strays.slice(0, NAMED).map(({ of, path }) => `${of}: ${path}`);
  return [`${some(strays.length, "file")} in the engine's folders that it did not make, left where they are: ${shown.join("; ")}${strays.length > NAMED ? "; and more" : ""}`];
}

type SectionFile = UnitSpace["sections"]["cited"][number];
/** Files of sections, by name, an episode's own by its path alone. */
const listed = (asked: string, files: readonly SectionFile[]): string => `${files.slice(0, NAMED).map(({ unit, path }) => (unit === asked ? path : `${unit}: ${path}`)).join(", ")}${files.length > NAMED ? `, and ${files.length - NAMED} more` : ""}`;
const unreadCuts = (asked: string, units: readonly string[]): string => (units.length === 1 && units[0] === asked ? "its cut cannot be read" : `the cut of ${units.join(", ")} cannot be read`);
/** What of the sections' files the cuts cite: freeing space leaves those, unless a person asks for them too. */
const citedOf = (asked: string, { files, cited, unread }: UnitSpace["sections"]): string =>
  (files === 0 ? "" : `${cited.length === 0 ? "" : `, ${cited.length} of them cited by a cut, which freeing space leaves unless a person asks for them too: ${listed(asked, cited)}`}${unread.length === 0 ? "" : `; ${unreadCuts(asked, unread)}, so all of its sections are left as if it cited each`}`);

function describeSectionsGoing(asked: string, sections: NonNullable<SpaceFreed["sections"]>): string[] {
  const { files, bytes, kept, cited, unread, again } = sections;
  const [byCut, unknown] = [kept.each.filter(({ why }) => why === "cited"), kept.each.filter(({ why }) => why === "unread")];
  return [
    `The files of the episodes' sections: ${some(files, "file")} (${size(bytes)})${cited.length > 0 ? `, ${cited.length} of them cited by a cut, which has no picture for ${cited.length === 1 ? "it" : "them"} until each is rendered again: ${listed(asked, cited)}` : ""}. ${again.how}`,
    ...(kept.files > 0 ? [`- ${kept.files} ${kept.files === 1 ? "stays" : "stay"} (${size(kept.bytes)}), unless a person asks for them too:`] : []),
    ...(byCut.length > 0 ? [`  - a cut cites ${listed(asked, byCut)}`] : []),
    ...(unknown.length > 0 ? [`  - ${unreadCuts(asked, unread)}, so each of its sections is taken as cited: ${listed(asked, unknown)}`] : []),
  ];
}

export function describeSpace(space: UnitSpace): string {
  const { unit, keptVersions: kept, previews, mediaIndex, proxies, mediaMeasures, cutHistory, sections, turnRecords, recovered } = space;
  return [
    kept.count === 0 ? `${unit} keeps no earlier version of its files`
      : `${unit} keeps ${some(kept.count, "version")} of ${some(kept.files.length, "file")}: ${size(kept.bytes)}. None is removed by itself, and none can be made again`,
    ...named(unit, kept.files),
    ...(previews.files > 0 ? [`${some(previews.files, "preview")} (${size(previews.bytes)}). ${previews.again.how}`] : []),
    ...(mediaIndex.files > 0 ? [`The index of what the media of ${mediaIndex.of} show, one for all its units (${size(mediaIndex.bytes)}). ${mediaIndex.again.how}`] : []),
    ...(proxies.files > 0 ? [`${some(proxies.files, "proxy").replace(/proxys$/, "proxies")} of the files of ${proxies.of}, the light copies a cut's draft is played from, for all its units (${size(proxies.bytes)}). ${proxies.again.how}`] : []),
    ...(proxies.halfMade.files > 0 ? [`${some(proxies.halfMade.files, "light copy").replace(/copys$/, "copies")} half made (${size(proxies.halfMade.bytes)}): being made now, or left by a gateway that was killed, and then removed when one starts`] : []),
    ...(mediaMeasures.files > 0 ? [`What is measured of the files of ${mediaMeasures.of}, their posters, sheets and drawings of sound, for all its units: ${some(mediaMeasures.files, "file")} (${size(mediaMeasures.bytes)}). ${mediaMeasures.again.how}`] : []),
    ...(mediaMeasures.halfMade.files > 0 ? [`${some(mediaMeasures.halfMade.files, "file")} of measures half made (${size(mediaMeasures.halfMade.bytes)}): being made now, or left by a gateway that was killed, and then removed when one starts`] : []),
    ...(cutHistory.files > 0 ? [`The cuts that edits replaced, ${some(cutHistory.files, "file")} (${size(cutHistory.bytes)}). ${cutHistory.again.how}`] : []),
    ...(sections.files > 0 ? [`The files of the episode's sections: ${some(sections.files, "file")} (${size(sections.bytes)})${citedOf(unit, sections)}. ${sections.again.how}`] : []),
    ...(turnRecords.files > 0 ? [`${some(turnRecords.files, "record")} of the agent's turns (${size(turnRecords.bytes)}), never freed`] : []),
    ...(recovered.files > 0 ? [`${some(recovered.files, "file")} (${size(recovered.bytes)}, the oldest of ${recovered.oldest!.slice(0, 10)}) that tools made and could not be put in place: in .cache/recovered/, each run's folder with a files.jsonl that says what each was to be called. None is removed by itself: put back what is wanted, and clear the rest`] : []),
    ...describeStrays(space.strays),
    "Not counted here:", ...space.notMeasured.map(({ why }) => `- ${why}`),
  ].join("\n");
}

const WHY: Record<SpaceFreed["spared"][number]["why"], string> = {
  last: "among the last of its file", recent: "replaced too recently", history: "the history of a record that is read as such, and never goes", step: "named by a step that was stopped, to be finished or undone", held: "what the file holds now", approval: "a stage's review stands on it",
  take: "a take stands on it", release: "a character's release stands on it", record: "a record names it",
};

export function describePlan(plan: SpaceFreed): string {
  const { unit, rule, keptVersions: kept, previews, mediaIndex, proxies, mediaMeasures, sections } = plan;
  return [
    `Nothing was dropped. Asked by a person, this would free ${size(plan.bytes)} of ${unit}, for good:`,
    ...(rule.keptVersions ? [`${some(kept.count, "version")} of ${some(kept.files.length, "file")} (${size(kept.bytes)}), replaced over ${some(rule.olderThanDays, "day")} ago, the last ${rule.keepLast} of each file left`, ...named(unit, kept.files)] : []),
    ...plan.spared.map(({ why, count, bytes }) => `- ${count} ${count === 1 ? "stays" : "stay"} (${size(bytes)}): ${WHY[why]}`),
    ...(previews ? [`${some(previews.files, "preview")} (${size(previews.bytes)}). ${previews.again.how}`] : []),
    ...(mediaIndex ? [`The media index (${size(mediaIndex.bytes)}). ${mediaIndex.again.how}`] : []),
    ...(proxies ? [`${some(proxies.files, "proxy").replace(/proxys$/, "proxies")} of the files (${size(proxies.bytes)}). ${proxies.again.how}`] : []),
    ...(mediaMeasures ? [`What is measured of the files (${size(mediaMeasures.bytes)}). ${mediaMeasures.again.how}`] : []),
    ...(sections ? describeSectionsGoing(unit, sections) : []),
    ...plan.skipped.filter(({ why }) => why === "elsewhere").map(({ unit }) => `- ${unit ?? "the media index"} is out of the library: left as it is`),
    ...describeStrays(plan.strays),
    "Only a person frees space, from the application",
  ].join("\n");
}

const libraryRoot = () => process.env.AVG_LIBRARY_ROOT || join(process.cwd(), "library");
const inLibrary = <T>(answer: T | null, label: string): T => {
  if (answer === null) throw new Error(`there is no unit ${label} in the library`);
  return answer;
};

export function registerKeptTools(pi: ExtensionAPI): void {
  pi.registerTool({
    name: KEPT_VERSIONS_TOOL,
    label: "Kept Versions",
    description:
      "What a unit takes on disk beside its files, a film with its scenes and shots: the earlier versions of its files (what is replaced or deleted is kept, whatever its size, so that it can be put back), " +
      "how many, their bytes, and for each file its versions and when the oldest and the newest were kept; the editor's previews; the index media are found by; the records of the agent's turns; " +
      "and the files tools made and could not put in place. Says of each whether it can be made again, and what that costs; and what it does not count. Reads only: it removes nothing.",
    parameters: Type.Object({ ...WORKSPACE_PARAMS }),
    async execute(_id, params) {
      const root = libraryRoot();
      const unit = workspaceOf(root, params);
      const space = inLibrary(unit.kind === "source" ? await sourceSpace(root, unit.channel, unit.source) : await unitSpace(root, unit), unit.label);
      return { content: [{ type: "text" as const, text: describeSpace(space) }], details: space };
    },
  });

  pi.registerTool({
    name: PLAN_FREE_SPACE_TOOL,
    label: "Plan Free Space",
    description:
      "What a person would drop by freeing space of a unit, a film with its scenes and shots: file by file, the kept versions replaced over olderThanDays ago, but the last keepLast of each file and any that an approval, a take, a release or another record still points at; " +
      "with previews, mediaIndex, proxies, mediaMeasures or sections, those too. Changes nothing: only a person frees space, from the application, and what goes cannot be brought back. Say so when you propose it.",
    parameters: Type.Object({
      channel: WORKSPACE_PARAMS.channel,
      series: Type.String({ description: "Series slug; in a film, the scene, or _ for the film itself" }),
      episode: Type.String({ description: "Episode slug; in a film, the shot, or _ for the scene itself" }),
      olderThanDays: Type.Optional(Type.Integer({ minimum: 1, maximum: 36_500, description: `Only versions replaced more than this many days ago. Default ${FREE_SPACE_DEFAULTS.olderThanDays}` })),
      keepLast: Type.Optional(Type.Integer({ minimum: 1, maximum: 10_000, description: `How many of the last versions of each file always stay. Default ${FREE_SPACE_DEFAULTS.keepLast}` })),
      keptVersions: Type.Optional(Type.Boolean({ description: "False to leave the kept versions alone. Default true" })),
      previews: Type.Optional(Type.Boolean({ description: "The editor's previews too. Default false" })),
      mediaIndex: Type.Optional(Type.Boolean({ description: "The channel's or the film's media index too. Default false" })),
      proxies: Type.Optional(Type.Boolean({ description: "The proxies of the channel's or the film's files too, the light copies a cut's draft is played from: each is made again when asked for. Default false" })),
      mediaMeasures: Type.Optional(Type.Boolean({ description: "What is measured of the channel's or the film's files too, their posters, sheets and drawings of sound: each is made again when the file is shown. Default false" })),
      sections: Type.Optional(Type.Boolean({ description: "The files of the episode's sections too, but for those its cut cites, which stay and are named: each is made again by pva_render_sections. Default false" })),
      citedSections: Type.Optional(Type.Boolean({ description: "With `sections`: those its cut cites too, and all of them when that cut cannot be read. The cut has no picture for one until it is rendered again. Default false" })),
    }),
    async execute(_id, { channel, series, episode, ...asked }, signal) {
      const root = libraryRoot();
      const { label } = workspaceOf(root, { channel, series, episode });
      const plan = inLibrary(await freeSpace(root, { channel, series, episode }, { ...asked, dryRun: true }, { parseYaml, signal }), label);
      return { content: [{ type: "text" as const, text: describePlan(plan) }], details: plan };
    },
  });
}
