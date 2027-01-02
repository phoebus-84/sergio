// What a tool reads of a unit and of the levels above it is read by the one careful
// reader (ADR-0139): a pipe, a folder, a link to nothing or a file longer than its
// kind may be, in the place of one, is said by its name and not waited for, and is
// never taken for a file that is not there; nor is one whose path goes through a file.
// For an episode, and for a film's shot.

import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, rmdirSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { mostOf, type HeldKind } from "@studio/contracts/src/held-files.mjs";
import { compareVersions, initEpisodeSpec, proposeReference, upgradeEpisodeSpec, verifyTake } from "@studio/episode";
import { archiveSettings } from "../src/archive-tools.js";
import { readAtlasSettings } from "../src/atlas-settings.js";
import { canonicalNarrationPath } from "../src/capability-tools.js";
import { checkVoiceConsent } from "../src/comfyui-speech.js";
import { listGeneratedMusic } from "../src/comfyui-workflows.js";
import { libraryInstructions } from "../src/context.js";
import { faceOf } from "../src/face-shots.js";
import { buildFaceTimeline } from "../src/face-tools.js";
import { JOB_RUNS_RELATIVE, findJob, jobRunStatus } from "../src/job-tools.js";
import { loadSoundCueSheet } from "../src/multitrack-compose.js";
import { readReleasedForm } from "../src/release-tools.js";
import { rentedApproval } from "../src/rented-approval.js";
import { APPROVALS_RELATIVE, readRecords } from "../src/rented-records.js";
import { glbClipSeconds } from "../src/shot-frames.js";
import { discoverSkills } from "../src/skills.js";
import { loadVectorAnimationSpec } from "../src/vector-animation.js";
import { createEpisodeWorkspace, createSeriesWorkspace } from "../src/workspace-authoring.js";

const UNITS = {
  "an episode": { ref: { channel: "lessons", series: "physics", episode: "one" }, at: "lessons/series/physics/episodes/one", above: "lessons/series/physics" },
  "a film's shot": { ref: { channel: "tide", series: "shore", episode: "one" }, at: "tide/scenes/shore/shots/one", above: "tide" },
};
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

/** Each thing that may be at a file's name and is none that is read, for a file of `kind`. */
const BAD: Record<string, (at: string, kind: HeldKind) => void> = {
  "a folder": (at) => mkdirSync(at),
  "a link to nothing": (at) => symlinkSync(`${at}-gone`, at),
  "too long": (at, kind) => { writeFileSync(at, ""); truncateSync(at, mostOf(kind) + 1); },
  ...(process.platform === "win32" ? {} : { "a pipe": (at: string) => execFileSync("mkfifo", [at]) }),
};
/** A part of the path to it is a file: its folder, or what its name leads through where the folder holds something else. */
const THROUGH = "under a file";
BAD[THROUGH] = (at) => {
  if (readdirSync(dirname(at)).length > 0) { writeFileSync(`${at}-file`, ""); symlinkSync(`${at}-file/under`, at); return; }
  rmdirSync(dirname(at));
  writeFileSync(dirname(at), "");
};
const sha = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;

function library(what: keyof typeof UNITS) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tools-read-")));
  roots.push(root);
  const put = (file: string, text: string) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  put("lessons/channel.json", "{}");
  put("lessons/series/physics/episodes/one/episode.json", "{}");
  for (const [at, file] of [["tide", "film"], ["tide/scenes/shore", "scene"], ["tide/scenes/shore/shots/one", "shot"]]) put(`${at}/${file}.yaml`, "title: one\n");
  const { ref, at, above } = UNITS[what];
  return { root, ref, at, above, dir: join(root, at), put };
}
type Library = ReturnType<typeof library>;

/** A tool's own read: the file, its kind, what stands beside it, and what is asked. What is said names `said`. */
interface Read { kind: HeldKind; file: (l: Library) => string; said?: string; beside?: (l: Library) => void; ask: (l: Library) => unknown }
const takes = (l: Library, timing = "{}") => JSON.stringify({ takes: [{ id: "a", text: "a", audio: { path: "a.wav", hash: sha("sound"), durationSeconds: 1 }, timing: { path: "a.json", hash: sha(timing) } }] });
const versionOf = (l: Library) => compareVersions(l.dir, { old: "r1", new: "r1" });
const transcribe = async () => ({ text: "", words: [], model: "none", language: "en" });
const TAKES = "artifacts/narration/takes.json";
const READS: Record<string, Read> = {
  "the settings of the channel, for what an archive may give": { kind: "settings", file: (l) => `${l.ref.channel}/settings.yaml`, ask: (l) => archiveSettings(l.root, l.ref.channel) },
  "the narration's manifest": { kind: "record", file: (l) => `${l.at}/artifacts/narration/narration-manifest.json`, said: "artifacts/narration/narration-manifest.json", ask: (l) => canonicalNarrationPath(l.dir) },
  "the takes, for a face": { kind: "record", file: (l) => `${l.at}/${TAKES}`, said: TAKES, ask: (l) => buildFaceTimeline(l.dir, "a") },
  "a take's timing, for a face": { kind: "record", file: (l) => `${l.at}/a.json`, said: "a.json", beside: (l) => { l.put(`${l.at}/${TAKES}`, takes(l)); l.put(`${l.at}/a.wav`, "sound"); }, ask: (l) => buildFaceTimeline(l.dir, "a") },
  "a face's sheet": { kind: "record", file: (l) => `${l.at}/face/sheet.json`, said: "face/sheet.json", beside: (l) => l.put(`${l.at}/face/face.json`, "{}"), ask: (l) => faceOf(l.root, l.ref, l.dir, { rigFull: join(l.dir, "rig.glb"), rigShown: "rig.glb" } as never, "face") },
  "a rig, for its face": { kind: "record", file: (l) => `${l.at}/rig.glb`, said: "rig.glb", beside: (l) => l.put(`${l.at}/face/face.json`, "{}"), ask: (l) => faceOf(l.root, l.ref, l.dir, { rigFull: join(l.dir, "rig.glb"), rigShown: "rig.glb" } as never, "face") },
  "a voice's consent": { kind: "settings", file: (l) => `${l.at}/consent.json`, said: "consent.json", ask: (l) => checkVoiceConsent({ absolutePath: join(l.dir, "consent.json"), relativePath: "consent.json" }, { savedVoice: "a" }) },
  "a sheet of sounds": { kind: "record", file: (l) => `${l.at}/cues.json`, said: "cues.json", ask: (l) => loadSoundCueSheet(join(l.dir, "cues.json")) },
  "an animation's spec": { kind: "record", file: (l) => `${l.at}/spec.json`, said: "spec.json", ask: (l) => loadVectorAnimationSpec(join(l.dir, "spec.json")) },
  "a released model's record": { kind: "record", file: (l) => `${l.ref.channel}/characters/fox/forms/rig/v1/form.json`, said: "v1/form.json", ask: (l) => readReleasedForm(join(l.root, l.ref.channel, "characters/fox/forms/rig/v1")) },
  "a job that is declared": { kind: "record", file: (l) => `${l.ref.channel}/jobs/draw.job.yaml`, said: "draw.job.yaml", ask: (l) => findJob(l.root, `${l.ref.channel}/jobs/draw.job.yaml`) },
  "a channel's skill": { kind: "record", file: (l) => `${l.ref.channel}/skills/draw/SKILL.md`, said: "the skill draw", ask: async (l) => (await discoverSkills({ libraryRoot: l.root, builtInPath: join(l.root, "none") })).load("draw", l.ref.channel) },
  "the takes, to be heard": { kind: "record", file: (l) => `${l.at}/${TAKES}`, said: TAKES, ask: (l) => verifyTake(l.dir, "a", { transcribe }) },
  "a take's timing, to be heard": { kind: "record", file: (l) => `${l.at}/a.json`, said: "a.json", beside: (l) => { l.put(`${l.at}/${TAKES}`, takes(l)); l.put(`${l.at}/a.wav`, "sound"); }, ask: (l) => verifyTake(l.dir, "a", { transcribe }) },
  "a render's report": { kind: "record", file: (l) => `${l.at}/output/r1.report.json`, said: "output/r1.report.json", beside: (l) => l.put(`${l.at}/output/r1.mp4`, "film"), ask: (l) => versionOf(l) },
  "a render's timeline": { kind: "cut", file: (l) => `${l.at}/output/r1.timeline.json`, said: "output/r1.timeline.json", beside: (l) => { l.put(`${l.at}/output/r1.mp4`, "film"); l.put(`${l.at}/output/r1.report.json`, JSON.stringify({ render: { hash: sha("film") } })); }, ask: (l) => versionOf(l) },
};
/** Media have no length past which they are not read. */
const ENDLESS = ["a rig, for its face"];
/** Only what is a file is taken for a skill, as Pi takes it: a folder or a pipe of its name is none. */
const ONLY_FILES = ["a channel's skill"];

describe.each(Object.keys(UNITS) as (keyof typeof UNITS)[])("%s", (what) => {
  it.each(Object.entries(READS).flatMap(([name, read]) => Object.keys(BAD).filter((bad) => !(bad === "too long" ? ENDLESS : ONLY_FILES).includes(name)).map((bad) => [name, bad, read] as const)))("%s, which is %s: the tool says which file, and what a person does", async (_name, bad, read) => {
    const l = library(what), file = read.file(l);
    read.beside?.(l);
    mkdirSync(dirname(join(l.root, file)), { recursive: true });
    BAD[bad]!(join(l.root, file), read.kind);
    const error = await Promise.resolve().then(() => read.ask(l)).then(() => null, (one: Error) => one);
    expect(error?.message).toContain(read.said ?? file);
    expect(error?.message).toMatch(/cannot be read: it is /);
  });

  it("where nothing is at any of them, each says what it did before", async () => {
    const l = library(what);
    expect(archiveSettings(l.root, l.ref.channel).policy ?? archiveSettings(l.root, l.ref.channel)).toBeTruthy();
    expect(canonicalNarrationPath(l.dir)).toBeNull();
    expect(readReleasedForm(join(l.root, "none"))).toBeNull();
    expect(() => buildFaceTimeline(l.dir, "a")).toThrow(/does not exist: register the take first/);
    await expect(verifyTake(l.dir, "a", { transcribe })).rejects.toThrow(/is missing or not JSON/);
    await expect(versionOf(l)).rejects.toThrow(/are not both in this episode/);
  });

  it.each(Object.keys(BAD))("what is listed goes past one that is %s, and it is said or left out", async (bad) => {
    const l = library(what), make = (file: string) => { mkdirSync(dirname(join(l.root, file)), { recursive: true }); BAD[bad]!(join(l.root, file), "record"); };
    l.put(`${l.at}/music/good.comfyui.json`, JSON.stringify({ workflow: { name: "w", kind: "music" }, output: { path: "music/good.flac", sha256: sha("song").slice(7) }, createdAt: "2027" }));
    l.put(`${l.at}/music/good.flac`, "song");
    make(`${l.at}/music/bad.comfyui.json`);
    const unread: string[] = [], found = listGeneratedMusic(l.dir, unread);
    expect(found.map(({ path, missing }) => [path, missing])).toEqual([["music/good.flac", false]]);
    // A folder of that name is a folder, and looked into.
    expect(unread).toEqual(bad === "a folder" ? [] : [expect.stringMatching(/^music\/bad\.comfyui\.json cannot be read: it is /)]);

    l.put(`${l.at}/source/pins/README.md`, "pins\n");
    make(`${l.at}/source/pins/bad.json`);
    expect(await libraryInstructions(l.root, l.ref.channel, l.ref.series, l.ref.episode)).toEqual([]);

    make(`${l.ref.channel}/skills/draw/SKILL.md`);
    expect((await discoverSkills({ libraryRoot: l.root, builtInPath: join(l.root, "none") })).skills.map(({ id }) => id)).toEqual(bad === "too long" ? ["draw"] : []);

    l.put(".render/asked/README.md", "asked\n");
    make(".render/asked/one.json");
    expect(readRecords(l.root, ".render/asked", () => true)).toEqual({ found: [], problems: [expect.stringMatching(/asked\/one\.json cannot be read: /)] });
    if (bad !== "too long") { make(`${l.at}/clip.glb`); expect(glbClipSeconds(join(l.dir, "clip.glb"))).toBeNull(); }
  });
});

describe.each(Object.keys(BAD))("what is %s", (bad) => {
  const at = (l: Library, file: string, kind: HeldKind) => { mkdirSync(dirname(join(l.root, file)), { recursive: true }); rmSync(join(l.root, file), { force: true }); BAD[bad]!(join(l.root, file), kind); };

  it("in the place of the prices a person set stops what is paid", () => {
    const l = library("an episode");
    at(l, ".render/worldlabs-atlas.json", "settings");
    expect(readAtlasSettings(l.root).unusable).toMatch(/worldlabs-atlas\.json cannot be read: it is .*A person puts the file right/);
  });

  it("in the place of what was asked of a person about a machine approves nothing", () => {
    const l = library("an episode"), sent = { machine: "gpu", job: "draw", units: 1, startSeconds: 1, overheadSeconds: 0, workSeconds: 1, seconds: 2, pricePerHour: 1, usd: 0.01, basis: "assumed", terms: "t" } as const;
    expect(rentedApproval(l.root, [sent], 1)).toBeNull();
    at(l, join(APPROVALS_RELATIVE, "gpu.json"), "record");
    expect(() => rentedApproval(l.root, [sent], 1)).toThrow(/approvals\/gpu\.json cannot be read: it is /);
  });

  // Music has no length past which it is not read.
  if (bad !== "too long") it("in the place of music stops the list that would name it", () => {
    const l = library("an episode");
    l.put(`${l.at}/music/good.comfyui.json`, JSON.stringify({ workflow: { name: "w", kind: "music" }, output: { path: "sound/good.flac", sha256: "0" } }));
    mkdirSync(join(l.dir, "sound"));
    at(l, `${l.at}/sound/good.flac`, "media");
    // What leads to nothing is missing, and the list says so.
    if (bad === "a link to nothing" || bad === THROUGH) expect(listGeneratedMusic(l.dir)[0]!.missing).toBe(true);
    else expect(() => listGeneratedMusic(l.dir)).toThrow(/sound\/good\.flac cannot be read: it is /);
  });

  it("in the place of a channel's or a series' own file stops what would be made under it", async () => {
    const l = library("an episode");
    l.put("lessons/series/physics/series.json", "{}");
    at(l, "lessons/series/physics/series.json", "record");
    await expect(createEpisodeWorkspace({ channel: "lessons", series: "physics", slug: "two", title: "Two", description: "Another" } as never, l.root)).rejects.toThrow(/physics\/series\.json cannot be read: it is /);
    at(l, "lessons/channel.json", "record");
    await expect(createSeriesWorkspace({ channel: "lessons", slug: "two", title: "Two", description: "Another" } as never, l.root)).rejects.toThrow(/lessons\/channel\.json cannot be read: it is /);
  });

  it("in the place of a run's record is said", () => {
    const l = library("an episode");
    at(l, join(JOB_RUNS_RELATIVE, "r1", "run.json"), "record");
    expect(() => jobRunStatus(l.root, "r1")).toThrow(/cannot be read: it is /);
  });

  it("in the place of a series' settings stops an archive, though the channel's are read", () => {
    const l = library("an episode");
    l.put("lessons/settings.yaml", "archiveMedia: { licences: [CC0] }\n");
    expect(archiveSettings(l.root, "lessons", "physics").policy ?? true).toBeTruthy();
    at(l, "lessons/series/physics/settings.yaml", "settings");
    expect(() => archiveSettings(l.root, "lessons", "physics")).toThrow(/lessons\/series\/physics\/settings\.yaml cannot be read: it is /);
  });

  it("in the place of an episode's spec, its render, or its series' template is refused by its path", () => {
    const l = library("an episode"), ref = l.ref, spec = `${l.at}/episode-spec.json`, nowhere = bad === "a link to nothing" || bad === THROUGH;
    const problem = (result: unknown) => (result as { problems: { code: string; path: string; message: string }[] }).problems[0];
    at(l, spec, "spec");
    const said = (path: string) => ({ code: "unreadable", path, message: expect.stringMatching(/cannot be read: it is /) });
    expect(problem(upgradeEpisodeSpec(l.dir, { episodeRef: ref, version: "1.1.0" }))).toEqual(nowhere ? expect.objectContaining({ code: "missing-spec" }) : said("episode-spec.json"));
    rmSync(join(l.root, spec), { recursive: true, force: true });
    l.put(spec, "{}");
    at(l, `${l.at}/output/current.json`, "record");
    expect(problem(proposeReference(l.dir, { episodeRef: ref, referenceId: "a" }))).toEqual(said("output/current.json"));
    // A template's texts must be files inside the series, and that is asked first.
    rmSync(join(l.root, spec));
    for (const name of ["series-template.json", "episode-spec.schema.json", "episode-spec.template.json"]) l.put(`lessons/series/physics/templates/t/1.0.0/${name}`, "{}");
    at(l, "lessons/series/physics/templates/t/1.0.0/FORMAT.md", "template");
    const code = bad === "too long" ? "unreadable" : nowhere ? "missing-template" : "path-escape";
    expect(problem(initEpisodeSpec(l.dir, { episodeRef: ref, template: { id: "t", version: "1.0.0" } }))).toMatchObject({ code, path: expect.stringMatching(/templates\/t\/1\.0\.0\/FORMAT\.md$/) });
  });
});
