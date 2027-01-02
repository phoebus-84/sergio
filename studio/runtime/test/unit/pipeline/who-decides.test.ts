// Who may change who decides (ADR-0136): the rule itself, as the judge that
// every way of writing for the agent asks tells it. A person is never asked it.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { closeSync, mkdirSync, mkdtempSync, openSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { controlOf, isUnderWay, sheetApprovalIn, whoIsAskedLess, whyNotNamed, whyNotOfLevel } from "../../../src/pipeline/who-decides.js";

const BUILTIN = fileURLToPath(new URL("../../../../pipelines/pipelines", import.meta.url));
const roots: string[] = [];
beforeEach(() => { vi.stubEnv("AVG_BUILTIN_PIPELINES", BUILTIN); });
afterEach(() => {
  vi.unstubAllEnvs();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const DONE = `${JSON.stringify({ type: "stage-leased", data: { stageId: "x" } })}\n`;
const UNITS = { film: "a-film", scene: "a-film/scenes/010-one", other: "a-film/scenes/020-two", shot: "a-film/scenes/010-one/shots/010-a", next: "a-film/scenes/010-one/shots/020-b", far: "a-film/scenes/020-two/shots/010-a" } as const;
type Name = keyof typeof UNITS;

/** A film of two scenes and three shots; `says`, files by their place in the library; `underWay`, the units something was done in. */
function library(says: Record<string, string> = {}, underWay: readonly Name[] = []) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "who-may-")));
  roots.push(root);
  const put = (file: string, text: string) => {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    writeFileSync(join(root, file), text);
  };
  for (const [unit, dir] of Object.entries(UNITS)) put(`${dir}/${unit === "film" ? "film" : ["scene", "other"].includes(unit) ? "scene" : "shot"}.yaml`, "title: x\n");
  for (const [file, text] of Object.entries(says)) put(file, text);
  for (const unit of underWay) put(`${UNITS[unit]}/journal/events.jsonl`, DONE);
  const judged = (change: { [file: string]: string | null | undefined }) =>
    whoIsAskedLess(root, (file) => file, { writes: Object.entries(change).map(([file, content]) => ({ real: join(root, file), content })) });
  const moved = (taken: string, to: string | null) => whoIsAskedLess(root, (file) => file, { op: { taken: join(root, taken), put: to === null ? null : join(root, to) } });
  return { root, put, judged, moved };
}

const stage = (id: string, on: string, { review = "none", autopilot = true } = {}) =>
  `    - { id: ${id}, name: ${id}, type: editorial, outputs: [{ contract: ${id}.md, version: "1.0.0" }], gates: { autopilot: ${autopilot}, review: ${review}, retry_on_failure: 0 }, depends_on: [${on}] }\n`;
const manifest = (id: string, stages: string) => `pipeline:\n  id: ${id}\n  version: "1.0.0"\n  stages:\n${stages}`;
const OWN = manifest("own", stage("words", "", { review: "human" }) + stage("picture", "words"));

// Which value is changed, the file it is in, and what it is of.
const SCOPES: { of: string; file: string; key: string; asks: string; less: string; within: Name; outside: Name }[] = [
  { of: "the film's own value", file: "a-film/pipeline.yaml", key: "pipeline", asks: "film-project", less: "film-project-auto", within: "film", outside: "scene" },
  { of: "the film's value for its scenes", file: "a-film/pipeline.yaml", key: "scenes", asks: "film-scene", less: "film-scene-auto", within: "other", outside: "film" },
  { of: "the film's value for its shots", file: "a-film/pipeline.yaml", key: "shots", asks: "film-shot", less: "film-shot-auto", within: "far", outside: "other" },
  { of: "a scene's own declaration", file: `${UNITS.scene}/pipeline.yaml`, key: "pipeline", asks: "film-scene", less: "film-scene-auto", within: "scene", outside: "other" },
  { of: "a scene's value for its shots", file: `${UNITS.scene}/pipeline.yaml`, key: "shots", asks: "film-shot", less: "film-shot-auto", within: "next", outside: "far" },
  { of: "a shot's own declaration", file: `${UNITS.shot}/pipeline.yaml`, key: "pipeline", asks: "film-shot-directed", less: "film-shot", within: "shot", outside: "next" },
];

describe.each(SCOPES)("$of", ({ file, key, asks, less, within, outside }) => {
  const say = (name: string) => `${key}: ${name}\n`;
  const refused = { unit: expect.stringMatching(/^a-film/), why: expect.any(String) };

  it("is lowered where nothing of it is under way, whatever is elsewhere", () => {
    const { judged } = library({ [file]: say(asks) }, [outside]);
    expect(judged({ [file]: say(less) })).toBeNull();
    expect(judged({ [file]: null })).toBeNull();
  });

  it("is not lowered where something of it is", () => {
    const { judged } = library({ [file]: say(asks) }, [within]);
    expect(judged({ [file]: say(less) })).toEqual(refused);
  });

  it("is raised, or said again, where something of it is", () => {
    const { judged } = library({ [file]: say(less) }, [within]);
    expect(judged({ [file]: say(asks) })).toBeNull();
    expect(judged({ [file]: say(less) })).toBeNull();
    // And not lowered again after.
    expect(library({ [file]: say(asks) }, [within]).judged({ [file]: say(less) })).toEqual(refused);
  });

  it("is not changed to, or from, what cannot be told, where something of it is", () => {
    const { judged } = library({ [file]: say(asks) }, [within]);
    for (const text of [say("there-is-none"), `${key}: Not An Id\n`, `${key}: [`, `${key}: { id: ${asks} }\n`, undefined]) expect(judged({ [file]: text }), String(text)).toEqual(refused);
    for (const text of [`${key}: { id: ${asks} }\n`, `${key}: [`]) expect(library({ [file]: text }, [within]).judged({ [file]: say(asks) }), text).toEqual(refused);
    // Where nothing is, it is.
    expect(library({ [file]: say(asks) }).judged({ [file]: `${key}: [` })).toBeNull();
  });

  it("leaves the rest of the file to be changed", () => {
    const { judged } = library({ [file]: `${say(asks)}models: { still-from-prompt: "fal:a" }\n` }, [within]);
    expect(judged({ [file]: `${say(asks)}models: { still-from-prompt: "fal:b" }\n` })).toBeNull();
    expect(judged({ [file]: `# said again\n${say(asks)}` })).toBeNull();
  });
});

describe("what a declaration gone, or a nearer one, comes to", () => {
  it("a declaration taken away is judged as what is then in force: the level above, or the default", () => {
    const file = `${UNITS.shot}/pipeline.yaml`;
    const { judged } = library({ [file]: "pipeline: film-shot-directed\n" }, ["shot"]);
    expect(judged({ [file]: null })).toMatchObject({ unit: "a-film/010-one/010-a", why: expect.stringContaining('it runs "film-shot-directed", and "film-shot"') });
    expect(library({ [file]: "pipeline: film-shot-auto\n" }, ["shot"]).judged({ [file]: null })).toBeNull();
    expect(library({ [file]: "pipeline: film-shot\n", "a-film/pipeline.yaml": "shots: film-shot-auto\n" }, ["shot"]).judged({ [file]: null })).not.toBeNull();
    expect(library({ [file]: "pipeline: film-shot-auto\n", "a-film/pipeline.yaml": "shots: film-shot-directed\n" }, ["shot"]).judged({ [file]: null })).toBeNull();
  });

  it("a value holds nothing of a unit that says its own", () => {
    const { judged } = library({ [`${UNITS.shot}/pipeline.yaml`]: "pipeline: film-shot\n" }, ["shot"]);
    expect(judged({ "a-film/pipeline.yaml": "shots: film-shot-auto\n" })).toBeNull();
    // And of one that a scene speaks for.
    expect(library({ [`${UNITS.scene}/pipeline.yaml`]: "shots: film-shot\n" }, ["shot"]).judged({ "a-film/pipeline.yaml": "shots: film-shot-auto\n" })).toBeNull();
  });

  it("several files are judged by what they come to together", () => {
    const { judged } = library({}, ["shot"]);
    const change = { "a-film/pipeline.yaml": "shots: film-shot-auto\n" };
    expect(judged(change)).not.toBeNull();
    expect(judged({ ...change, [`${UNITS.shot}/pipeline.yaml`]: "pipeline: film-shot\n" })).toBeNull();
  });
});

describe("a manifest of a film's own", () => {
  const FILE = "a-film/pipelines/own.yaml";
  const declared = { [`${UNITS.shot}/pipeline.yaml`]: "pipeline: own\n", [FILE]: OWN };

  it("asks no less of the units under way that run it", () => {
    const { judged } = library(declared, ["shot"]);
    expect(judged({ [FILE]: OWN.replace("review: human", "review: none") })).toMatchObject({ why: 'the pipeline it runs, "own", then asks nobody to review "words"' });
    expect(judged({ [FILE]: OWN.replace("review: human", "review: skill") })).toMatchObject({ why: expect.stringContaining('takes the agent\'s own review of "words"') });
    expect(judged({ [FILE]: null })).toMatchObject({ why: expect.stringContaining('there is no pipeline "own"') });
    expect(judged({ [FILE]: "pipeline: [" })).toMatchObject({ why: expect.stringContaining('"a-film/pipelines/own.yaml" is there and cannot be read') });
    // What follows a stage a person is asked at waits for it still.
    expect(judged({ [FILE]: OWN.replace("depends_on: [words]", "depends_on: []") })).toMatchObject({ why: expect.stringContaining('does not have "picture" wait for "words"') });
    expect(judged({ [FILE]: manifest("own", stage("picture", "")) })).toMatchObject({ why: expect.stringContaining('has no stage "words"') });
  });

  it("may ask more, say something else, or be one that no unit under way runs", () => {
    const { judged } = library(declared, ["shot"]);
    expect(judged({ [FILE]: OWN.replace('depends_on: [words] }', "depends_on: [words] }").replace("autopilot: true, review: none", "autopilot: false, review: human") })).toBeNull();
    expect(judged({ [FILE]: OWN.replace("name: words", "name: The words") })).toBeNull();
    expect(judged({ "a-film/pipelines/another.yaml": manifest("another", stage("words", "")) })).toBeNull();
    expect(library(declared, ["next"]).judged({ [FILE]: OWN.replace("review: human", "review: none") })).toBeNull();
  });

  it("has every stage it had, and one that is new waits for what a person is asked, or comes before it", () => {
    const { judged } = library(declared, ["shot"]);
    const words = stage("words", "", { review: "human" });
    const picture = stage("picture", "words");
    // What waited goes on under another name.
    expect(judged({ [FILE]: manifest("own", words + stage("picture-two", "words")) })).toMatchObject({ why: expect.stringContaining('has no stage "picture"') });
    expect(judged({ [FILE]: manifest("own", words + picture + stage("picture-two", "")) })).toMatchObject({ why: expect.stringContaining('has a stage "picture-two" that was not there and does not wait for "words", at which a person is asked') });
    expect(judged({ [FILE]: manifest("own", words + picture + stage("picture-two", "") + stage("picture-three", "picture-two")) })).toMatchObject({ why: expect.stringContaining('"picture-two"') });
    // After it, or on the way to it.
    expect(judged({ [FILE]: manifest("own", words + picture + stage("sound", "words")) })).toBeNull();
    expect(judged({ [FILE]: manifest("own", words + picture + stage("sound", "picture")) })).toBeNull();
    expect(judged({ [FILE]: manifest("own", stage("notes", "") + stage("words", "notes", { review: "human" }) + picture) })).toBeNull();
    // Of each of those a person is asked at, and not of one of them.
    const two = words + stage("picture", "words", { review: "human" });
    expect(library({ ...declared, [FILE]: manifest("own", two) }, ["shot"]).judged({ [FILE]: manifest("own", words + stage("aside", "") + stage("picture", "words, aside", { review: "human" })) })).toMatchObject({ why: expect.stringContaining('does not wait for "words"') });
  });

  it("asks a person still where it asked one: a review that no person gives is less", () => {
    const { judged } = library(declared, ["shot"]);
    expect(judged({ [FILE]: OWN.replace("review: human", "review: auto") })).toMatchObject({ why: expect.stringContaining('takes no person\'s review of "words"') });
    expect(library({ ...declared, [FILE]: OWN.replace("review: human", "review: auto") }, ["shot"]).judged({ [FILE]: OWN })).toBeNull();
  });

  it("does not keep a stage for a person no longer", () => {
    const kept = OWN.replace("autopilot: true, review: human", "autopilot: false, review: human");
    expect(library({ ...declared, [FILE]: kept }, ["shot"]).judged({ [FILE]: OWN })).toMatchObject({ why: expect.stringContaining('does not keep "words" for a person') });
  });

  it("is judged where it is read: one of an id the engine has, in a folder nearer to the unit", () => {
    const auto = manifest("film-shot", ["plan", "media", "cut", "render"].map((id, i, all) => stage(id, all[i - 1] ?? "")).join(""));
    const near = `${UNITS.scene}/pipelines/any-name.yaml`;
    expect(library({}, ["shot"]).judged({ [near]: auto })).toMatchObject({ unit: "a-film/010-one/010-a" });
    expect(library({}, ["far"]).judged({ [near]: auto })).toBeNull();
    // The library's own is read by every film.
    expect(library({}, ["far"]).judged({ "pipelines/any-name.yaml": auto })).toMatchObject({ unit: "a-film/020-two/010-a" });
    // One whose name begins with a dot is read by none.
    expect(library({}, ["shot"]).judged({ [`${UNITS.scene}/pipelines/.any-name.yaml`]: auto })).toBeNull();
    // Two of one id in a folder: which is read is not known.
    expect(library({ [near]: OWN }, ["shot"]).judged({ [`${UNITS.scene}/pipelines/a.yaml`]: OWN, [`${UNITS.shot}/pipeline.yaml`]: "pipeline: own\n" })).toMatchObject({ why: expect.stringContaining('two manifests of one folder say "own"') });
  });
});

// An episode of a series is held as a film's shot is: by its own file, its series' or its channel's, and the manifests it reads.
describe("a series' episode", () => {
  const EPISODE = "a-channel/series/010-s/episodes/010-e";
  const ref = { channel: "a-channel", series: "010-s", episode: "010-e" };
  const LAX = OWN.replace("review: human", "review: none");
  const says = { [`${EPISODE}/episode.json`]: "{}", [`${EPISODE}/pipeline.yaml`]: "pipeline: own\n", "a-channel/pipelines/own.yaml": OWN, "a-channel/pipelines/lax.yaml": LAX.replace("id: own", "id: lax") };
  const underWay = { [`${EPISODE}/journal/events.jsonl`]: DONE };

  it("under way is asked as much, whichever file is changed", () => {
    const { judged, moved } = library({ ...says, ...underWay });
    const less = { unit: "a-channel/010-s/010-e", why: expect.stringContaining('asks nobody to review "words"') };
    expect(judged({ [`${EPISODE}/pipeline.yaml`]: "pipeline: lax\n" })).toMatchObject(less);
    expect(judged({ "a-channel/pipelines/own.yaml": LAX })).toMatchObject(less);
    expect(judged({ "a-channel/series/010-s/pipelines/own.yaml": LAX })).toMatchObject(less);
    expect(judged({ "pipelines/own.yaml": LAX })).toBeNull();
    // Its series' and its channel's say nothing while its own does.
    for (const file of ["a-channel/series/010-s/pipeline.yaml", "a-channel/pipeline.yaml"]) {
      expect(judged({ [file]: "pipeline: lax\n" })).toBeNull();
      const { [`${EPISODE}/pipeline.yaml`]: _own, ...above } = says;
      expect(library({ ...above, ...underWay, [file]: "pipeline: own\n" }).judged({ [file]: "pipeline: lax\n" })).toMatchObject(less);
    }
    expect(judged({ [`${EPISODE}/pipeline.yaml`]: null })).not.toBeNull();
    expect(moved("a-channel/pipelines", "a-channel/was")).not.toBeNull();
    expect(moved("a-channel/pipelines", null)).not.toBeNull();
  });

  it("with nothing under way runs what the agent says", () => {
    const { judged } = library(says);
    expect(judged({ [`${EPISODE}/pipeline.yaml`]: "pipeline: lax\n" })).toBeNull();
    expect(judged({ "a-channel/pipelines/own.yaml": LAX })).toBeNull();
  });

  it("runs for one call what asks as much", () => {
    const { root } = library(says);
    expect(whyNotNamed(root, ref, "own")).toBeNull();
    expect(whyNotNamed(root, ref, "lax")).toMatch(/asks nobody to review "words"/);
  });
});

/** It is asked no less: what is told is that it is moved itself, which is a person's to do (ADR-0141). */
const itself = (unit: string) => ({ unit, held: { record: false, unread: false } });

describe("a unit set aside", () => {
  const lax = "pipeline: film-shot-auto\n";

  it("is held where it is kept, by whatever name", () => {
    for (const aside of ["a-film/scenes/010-one/shots/_a", "a-film/scenes/010-one/shots/.a", "a-film/scenes/.one/shots/010-a", "a-film/kept/a", "a-film/kept/one/shots/010-a", "a-film/.kept/a"]) {
      const { root, judged, moved } = library({}, ["shot"]);
      expect(moved(UNITS.shot, aside), aside).toMatchObject(itself("a-film/010-one/010-a"));
      mkdirSync(dirname(join(root, aside)), { recursive: true });
      renameSync(join(root, UNITS.shot), join(root, aside));
      expect(judged({ [`${aside}/pipeline.yaml`]: lax }), aside).toMatchObject({ unit: expect.any(String), why: expect.any(String) });
      expect(judged({ [`${aside}/pipeline.yaml`]: "models: { still-from-prompt: 'fal:a' }\n" }), aside).toBeNull();
    }
    const { root, judged, moved } = library({ "a-film/ready.yaml": lax }, ["shot"]);
    mkdirSync(join(root, "a-film/kept/one"), { recursive: true });
    renameSync(join(root, UNITS.shot), join(root, "a-film/kept/one/a"));
    const kept = { unit: "a-film/kept/one", why: expect.stringContaining("no unit now") };
    // By the folder it is kept in, by a manifest beside it, and by a file moved there.
    expect(judged({ "a-film/kept/one/pipeline.yaml": "shots: film-shot-auto\n" })).toMatchObject(kept);
    expect(judged({ "a-film/kept/one/pipelines/any.yaml": OWN })).toMatchObject(kept);
    expect(moved("a-film/ready.yaml", "a-film/kept/one/pipeline.yaml")).toMatchObject(kept);
    // Where nothing under way is kept, it says what it likes.
    expect(judged({ "a-film/elsewhere/pipeline.yaml": lax })).toBeNull();
  });

  it("is a unit under a name that begins with a dot as under one that begins with `_`: what is said above it is of it", () => {
    for (const aside of ["a-film/scenes/010-one/shots/_a", "a-film/scenes/010-one/shots/.a", "a-film/scenes/_one/shots/010-a", "a-film/scenes/.one/shots/010-a"]) {
      const { put, judged } = library();
      put(`${aside}/journal/events.jsonl`, DONE);
      expect(judged({ "a-film/pipeline.yaml": "shots: film-shot-auto\n" }), aside).toMatchObject({ unit: aside.replace("/scenes/", "/").replace("/shots/", "/"), why: expect.stringContaining('asks nobody to review "media"') });
    }
  });

  it("holds the unit made again under its name", () => {
    const { root, put, judged } = library();
    put(`${UNITS.shot}/journal/events.jsonl`, `${JSON.stringify({ type: "stage-leased", episodeRef: { channel: "a-film", series: "010-one", episode: "010-a" }, data: {} })}\n`);
    renameSync(join(root, UNITS.shot), join(root, "a-film/scenes/010-one/shots/_a"));
    const less = { unit: "a-film/010-one/010-a", why: expect.stringContaining('asks nobody to review "media"') };
    // Made with it, and after.
    expect(judged({ [`${UNITS.shot}/pipeline.yaml`]: lax })).toMatchObject(less);
    put(`${UNITS.shot}/shot.yaml`, "title: x\n");
    expect(judged({ [`${UNITS.shot}/pipeline.yaml`]: lax })).toMatchObject(less);
    expect(judged({ [`${UNITS.shot}/pipeline.yaml`]: "pipeline: film-shot-directed\n" })).toBeNull();
    // Another of the scene's is another.
    expect(judged({ [`${UNITS.next}/pipeline.yaml`]: lax })).toBeNull();
  });
});

describe("a folder or a link moved, or taken away", () => {
  const directed = { [`${UNITS.scene}/pipeline.yaml`]: "shots: film-shot-directed\n" };

  it("a shot is asked as much where it goes", () => {
    const { moved } = library(directed, ["shot"]);
    expect(moved(UNITS.shot, "a-film/scenes/020-two/shots/090-z")).toMatchObject({ unit: "a-film/020-two/090-z" });
    expect(moved(UNITS.shot, "a-film/scenes/020-two/shots/090-z")?.held).toBeUndefined();
    expect(moved(UNITS.shot, "a-film/scenes/010-one/shots/090-z")).toMatchObject(itself("a-film/010-one/010-a"));
    expect(moved(UNITS.next, "a-film/scenes/020-two/shots/090-z")).toBeNull();
    expect(library(directed, ["far"]).moved(UNITS.far, "a-film/scenes/010-one/shots/090-z")).toMatchObject(itself("a-film/020-two/010-a"));
    expect(moved(UNITS.scene, "a-film/scenes/090-z")).toMatchObject(itself("a-film/010-one/010-a"));
    expect(moved(UNITS.shot, null)).toMatchObject(itself("a-film/010-one/010-a"));
  });

  it("one set aside is a unit still, and one that comes from no unit's place is not known", () => {
    const { root, judged, moved } = library(directed, ["shot"]);
    const aside = "a-film/scenes/010-one/shots/_a";
    expect(moved(UNITS.shot, aside)).toMatchObject(itself("a-film/010-one/010-a"));
    renameSync(join(root, UNITS.shot), join(root, aside));
    expect(judged({ [`${UNITS.scene}/pipeline.yaml`]: null })).toMatchObject({ unit: "a-film/010-one/_a" });
    expect(moved(aside, UNITS.shot)).toMatchObject(itself("a-film/010-one/_a"));
    mkdirSync(join(root, "a-film/kept"));
    renameSync(join(root, aside), join(root, "a-film/kept/a"));
    expect(moved("a-film/kept/a", UNITS.shot)).toMatchObject({ why: expect.stringContaining("not known where it comes from") });
  });

  it("a folder of manifests, a declaration, or what a link leads to", () => {
    const own = { [`${UNITS.shot}/pipeline.yaml`]: "pipeline: own\n", "a-film/pipelines/own.yaml": OWN };
    expect(library(own, ["shot"]).moved("a-film/pipelines", "a-film/set-aside")).not.toBeNull();
    expect(library(own, ["shot"]).moved("a-film/pipelines", "a-film/scenes/010-one/pipelines")).toBeNull();
    expect(library(directed, ["shot"]).moved(`${UNITS.scene}/pipeline.yaml`, `${UNITS.scene}/was.yaml`)).not.toBeNull();
    expect(library({ "a-film/loose.yaml": "shots: film-shot-auto\n" }, ["shot"]).moved("a-film/loose.yaml", "a-film/pipeline.yaml")).not.toBeNull();
    const { root, judged, moved } = library({ "a-film/elsewhere/any.txt": "shots: film-shot-directed\n" }, ["shot"]);
    symlinkSync("elsewhere/any.txt", join(root, "a-film", "pipeline.yaml"));
    expect(judged({ "a-film/elsewhere/any.txt": "shots: film-shot-auto\n" })).not.toBeNull();
    expect(moved("a-film/pipeline.yaml", null)).not.toBeNull();
    expect(moved("a-film/elsewhere", "a-film/other")).not.toBeNull();
  });
});

describe("who reviews an episode's layout sheet", () => {
  const EPISODE = "a-channel/series/one/episodes/010-a";
  const [AUTO, REVIEW] = ["sheet: { approval: auto }\n", "sheet: { approval: review }\n"];
  const channel = (says: Record<string, string>) => library({ [`${EPISODE}/journal/events.jsonl`]: DONE, ...says });
  const less = { unit: "a-channel/one/010-a", why: expect.stringContaining("a person reviews its layout sheet") };

  it("what its settings would say, and is not known, is the least a person is asked", () => {
    for (const file of ["a-channel/settings.yaml", "a-channel/series/one/settings.yaml"]) {
      expect(channel({}).judged({ [file]: undefined }), file).toMatchObject(less);
      expect(channel({ [file]: AUTO }).judged({ [file]: undefined }), file).toBeNull();
    }
    // One nearer speaks for it.
    expect(channel({ "a-channel/series/one/settings.yaml": REVIEW }).judged({ "a-channel/settings.yaml": undefined })).toBeNull();
  });

  it.each([["all.yaml/", "all.yaml"], ["all.yaml/.", "all.yaml"], ["f/../all.yaml", "f"], ["all.yaml/x", "all.yaml"], ["f/./../all.yaml", "f"]])("settings through a file as if it were a folder cannot be read, and are not none: %s", (to, through) => {
    const { root, moved, judged } = channel({ "a-channel/settings.yaml": AUTO, "a-channel/kept/all.yaml": AUTO, "a-channel/kept/f": "x" });
    symlinkSync(`../../kept/${to}`, join(root, "a-channel/series/one/settings.yaml"));
    expect(sheetApprovalIn(root, { channel: "a-channel", series: "one" })).toMatchObject({ approval: "review", state: "unreadable" });
    expect(moved(`a-channel/kept/${through}`, null)).toMatchObject(less);
    expect(judged({ "a-channel/kept/all.yaml": AUTO })).toBeNull();
  });

  it("a link to nothing, by whatever way, is none", () => {
    for (const to of ["none.yaml", "none/", "none/../f/x", "none/../all.yaml"]) {
      const { root } = channel({ "a-channel/settings.yaml": AUTO, "a-channel/kept/all.yaml": REVIEW, "a-channel/kept/f": "x" });
      symlinkSync(`../../kept/${to}`, join(root, "a-channel/series/one/settings.yaml"));
      expect(sheetApprovalIn(root, { channel: "a-channel", series: "one" }), to).toMatchObject({ approval: "auto", from: "channel" });
    }
  });
});

describe("what is under way", () => {
  it.each([
    ["a stage claimed", '{"type":"stage-leased"}', true], ["a claim given back", '{"type":"stage-released"}', true], ["a review asked for", '{"type":"approval-requested"}', true],
    ["a take chosen", '{"type":"take-selected"}', true], ["a line that cannot be read", '{"type":"stage-', true], ["a line of no type", "{}", true],
    ["a file changed, or a control", '{"type":"file-changed"}\n{"type":"manifest-changed"}\n', false], ["nothing", "\n", false],
  ])("%s", (_what, line, is) => {
    const { root, put } = library();
    put(`${UNITS.shot}/journal/events.jsonl`, line);
    expect(isUnderWay(join(root, UNITS.shot))).toBe(is);
  });

  it("no journal is none, and one that cannot be read may be any", () => {
    const { root } = library();
    expect(isUnderWay(join(root, UNITS.shot))).toBe(false);
    mkdirSync(join(root, UNITS.shot, "journal", "events.jsonl"), { recursive: true });
    expect(isUnderWay(join(root, UNITS.shot))).toBe(true);
  });
});

describe("what cannot be read", () => {
  const QUIET = `${JSON.stringify({ type: "file-changed", episodeRef: { channel: "a-film", series: "010-one", episode: "another" }, data: {} })}\n`;
  const lax = "pipeline: film-shot-auto\n";

  it("a journal is read to its first answer, however long it is; one with none as far as it is read may say any", () => {
    const { root, put } = library();
    const journal = `${UNITS.shot}/journal/events.jsonl`;
    put(journal, QUIET.repeat(3000));
    expect(isUnderWay(join(root, UNITS.shot))).toBe(false);
    // Blank up to the longest that is read, and a byte past it; and with an answer near its beginning.
    const longest = 64 * 1024 * 1024;
    const blank = Buffer.alloc(longest + 1, " ");
    for (const [first, bytes, is] of [["", longest, false], ["", longest + 1, true], [DONE, longest + 1, true]] as const) {
      writeFileSync(join(root, journal), blank.subarray(0, bytes));
      const file = openSync(join(root, journal), "r+");
      writeSync(file, `${QUIET}${first}`);
      closeSync(file);
      expect(isUnderWay(join(root, UNITS.shot)), `${first}${bytes}`).toBe(is);
    }
  });

  it("the journal of a unit set aside may be of any unit made beside it, when it cannot be read", () => {
    const { root, put, judged } = library();
    renameSync(join(root, UNITS.shot), join(root, "a-film/scenes/010-one/shots/_a"));
    put("a-film/scenes/010-one/shots/_a/journal/events.jsonl", `${QUIET}${DONE}`);
    expect(judged({ [`${UNITS.shot}/pipeline.yaml`]: lax })).toBeNull();
    rmSync(join(root, "a-film/scenes/010-one/shots/_a/journal/events.jsonl"));
    mkdirSync(join(root, "a-film/scenes/010-one/shots/_a/journal/events.jsonl"));
    expect(judged({ [`${UNITS.shot}/pipeline.yaml`]: lax })).toMatchObject({ unit: "a-film/010-one/010-a", why: expect.stringContaining('asks nobody to review "media"') });
  });

  describe.each([["a shot", "a-film/scenes/010-one/shots", "a-film/drafts", "010-a", "a-film/010-one/010-a"], ["an episode", "a-channel/series/one/episodes", "a-channel/drafts", "010-a", "a-channel/one/010-a"]])("of two units set aside, %s made beside them is held to each", (_what, units, drafts, name, unit) => {
    const says = { channel: unit.split("/")[0], series: unit.split("/")[1], episode: name };
    const journal = (of: object) => `${JSON.stringify({ type: "stage-leased", episodeRef: of, data: {} })}\n`;
    const less = manifest("less", stage("words", "") + stage("picture", "words"));
    /** `_one`, which was the unit and asks a person; another set aside, which asks nobody; and a unit that asks nobody, to be put there. */
    const two = (other: string) => {
      const made = library({
        "pipelines/own.yaml": OWN, "pipelines/less.yaml": less, [`${units}/_one/pipeline.yaml`]: "pipeline: own\n", [`${units}/_one/journal/events.jsonl`]: journal(says),
        [`${units}/${other}/pipeline.yaml`]: "pipeline: less\n", [`${drafts}/x/pipeline.yaml`]: "pipeline: less\n", [`${units}/020-b/pipeline.yaml`]: "pipeline: less\n",
      });
      rmSync(join(made.root, units, name), { recursive: true, force: true });
      return { ...made, other: `${units}/${other}/journal/events.jsonl` };
    };
    const refused = { unit, why: expect.stringContaining('asks nobody to review "words"') };

    it.each(["_a", "_z"])("whichever is found first: %s", (other) => {
      for (const [what, make] of [
        ["says it was the unit", (file: string) => writeFileSync(file, journal(says))], ["is a folder", (file: string) => mkdirSync(file)], ["is of another", (file: string) => writeFileSync(file, journal({ ...says, episode: "another" }))],
      ] as const) {
        const { root, judged, moved, other: file } = two(other);
        mkdirSync(dirname(join(root, file)));
        make(join(root, file));
        expect(moved(`${drafts}/x`, `${units}/${name}`), `brought there: ${what}`).toMatchObject(refused);
        expect(judged({ [`${units}/${name}/pipeline.yaml`]: "pipeline: less\n" }), `made: ${what}`).toMatchObject(refused);
        expect(moved(`${units}/020-b`, `${units}/${name}`), `another given its name: ${what}`).toMatchObject(refused);
        expect(moved(`${units}/020-b`, `${units}/030-c`), `another name: ${what}`).toBeNull();
      }
    });
  });

  it("a pipeline file longer than any is one, as it is and as it would be", () => {
    const file = `${UNITS.shot}/pipeline.yaml`;
    const long = (bytes: number) => `pipeline: film-shot-directed\n#${"x".repeat(bytes - 31)}\n`;
    const { judged } = library({}, ["shot"]);
    expect(Buffer.byteLength(long(2 ** 20))).toBe(2 ** 20);
    expect(judged({ [file]: long(2 ** 20) })).toBeNull();
    expect(judged({ [file]: long(2 ** 20 + 1) })).toMatchObject({ why: expect.stringContaining("cannot be read") });
    expect(library({ [file]: long(2 ** 20 + 1) }, ["shot"]).judged({ [file]: "pipeline: film-shot-directed\n" })).toMatchObject({ why: expect.stringContaining("cannot be read") });
  });
});

const SHOT = { channel: "a-film", series: "010-one", episode: "010-a" };
const SCENE = { ...SHOT, episode: "_" };
const FILM = { channel: "a-film", series: "_", episode: "_" };

describe("a pipeline named for one call", () => {
  it("is one that asks as much as the unit's own", () => {
    const { root } = library();
    for (const same of ["film-shot", "film-shot-directed"]) expect(whyNotNamed(root, SHOT, same)).toBeNull();
    expect(whyNotNamed(root, SHOT, "film-shot-auto")).toMatch(/^a-film\/010-one\/010-a runs "film-shot", and "film-shot-auto" is not shown to ask a person as much: it asks nobody to review "media" \(ADR-0136\)/);
    expect(whyNotNamed(root, SHOT, "there-is-none")).toMatch(/there is no pipeline "there-is-none"/);
    expect(whyNotNamed(root, SHOT, "film-scene")).toMatch(/has no stage "plan"/);
  });

  it("is none, but its own, where the unit's own cannot be read", () => {
    const { root } = library({ [`${UNITS.shot}/pipeline.yaml`]: "pipeline: [" });
    expect(whyNotNamed(root, SHOT, "film-shot-directed")).toMatch(/what the library declares for it cannot be read/);
  });
});

describe("what a control is", () => {
  const value = (pipeline: string | null, from: string, file: string | null, more = {}) => ({ pipeline, from, file, state: "named", underWay: false, unjudged: null, ...more });

  it("each value, with the level that says it, and what is under way in it", () => {
    const { root } = library({ "a-film/pipeline.yaml": "scenes: film-scene-auto\nshots: film-shot-directed\n", [`${UNITS.scene}/pipeline.yaml`]: "shots: film-shot-auto\n" }, ["shot"]);
    expect(controlOf(root, FILM).values).toEqual({
      pipeline: value("film-project", "default", null), scenes: value("film-scene-auto", "film", "a-film/pipeline.yaml"),
      // The shot under way is told by its scene, and not by the film.
      shots: value("film-shot-directed", "film", "a-film/pipeline.yaml"),
    });
    expect(controlOf(root, SCENE).values).toEqual({
      pipeline: value("film-scene-auto", "film", "a-film/pipeline.yaml"), shots: value("film-shot-auto", "scene", `${UNITS.scene}/pipeline.yaml`, { underWay: true }),
    });
    expect(controlOf(root, SHOT).values).toEqual({ pipeline: value("film-shot-auto", "scene", `${UNITS.scene}/pipeline.yaml`, { underWay: true }) });
  });

  it("says a file that cannot be read, and a pipeline in the file's own text", () => {
    const { root } = library({ "a-film/pipeline.yaml": "shots: [\n", [`${UNITS.scene}/pipeline.yaml`]: "pipeline: { id: mine, stages: [] }\n" });
    expect(controlOf(root, FILM).values.shots).toEqual(value(null, "film", "a-film/pipeline.yaml", { state: "unreadable", problem: "a-film/pipeline.yaml does not parse" }));
    expect(controlOf(root, SCENE).values.pipeline).toEqual(value("mine", "scene", `${UNITS.scene}/pipeline.yaml`, { state: "inline" }));
  });

  it("has a revision that moves with what it says, and not with the rest", () => {
    const { root, put } = library();
    const first = controlOf(root, SHOT).revision;
    put(`${UNITS.shot}/pipeline.yaml`, "models: { still-from-prompt: 'fal:a' }\n");
    put(`${UNITS.shot}/journal/events.jsonl`, DONE);
    expect(controlOf(root, SHOT).revision).toBe(first);
    put("a-film/pipeline.yaml", "shots: film-shot-auto\n");
    expect(controlOf(root, SHOT).revision).not.toBe(first);
  });
});

// What a control says of a unit that cannot be told is what the agent is then refused, to the word.
describe("a value says which unit under way cannot be told, as the refusal of a change does", () => {
  const INLINE = "pipeline: { id: mine, stages: [] }\n";
  const cannot = (why: string) => `what it asks a person cannot be told, since ${why}`;
  /** Changes that ask as much of whoever can be told: what is refused of them is only what cannot be. */
  const strict = { pipeline: "film-shot-directed", scenes: "film-scene", shots: "film-shot-directed" };

  it.each<{ what: string; says: Record<string, string>; underWay: Name[]; of: Name; key: "pipeline" | "scenes" | "shots"; unjudged: { unit: string; why: string } | null }>([
    { what: "nothing that cannot be read", says: { "a-film/pipelines/own.yaml": OWN }, underWay: ["shot", "next", "far"], of: "film", key: "shots", unjudged: null },
    { what: "a scene's file that does not parse, of the shots under it", says: { [`${UNITS.scene}/pipeline.yaml`]: "shots: [\n" }, underWay: ["next"], of: "scene", key: "shots", unjudged: { unit: "a-film/010-one/020-b", why: cannot(`${UNITS.scene}/pipeline.yaml does not parse`) } },
    { what: "a shot's own file that does not parse", says: { [`${UNITS.shot}/pipeline.yaml`]: "pipeline: [\n" }, underWay: ["shot"], of: "shot", key: "pipeline", unjudged: { unit: "a-film/010-one/010-a", why: cannot(`${UNITS.shot}/pipeline.yaml does not parse`) } },
    { what: "the same, of the film's shots: it is told by its own file, which the film's value does not change", says: { [`${UNITS.shot}/pipeline.yaml`]: "pipeline: [\n" }, underWay: ["shot", "next"], of: "film", key: "shots", unjudged: null },
    { what: "a manifest below that does not parse", says: { [`${UNITS.other}/pipelines/mine.yaml`]: "pipeline: [\n" }, underWay: ["shot", "far"], of: "film", key: "shots", unjudged: { unit: "a-film/020-two/010-a", why: cannot(`"${UNITS.other}/pipelines/mine.yaml" is there and cannot be read as a pipeline`) } },
    { what: "the same, with nothing under way that reads it", says: { [`${UNITS.other}/pipelines/mine.yaml`]: "pipeline: [\n" }, underWay: ["shot"], of: "film", key: "shots", unjudged: null },
    { what: "a manifest of the film's, of its scenes: the first of them that is under way", says: { "a-film/pipelines/mine.yaml": "pipeline: [\n" }, underWay: ["other"], of: "film", key: "scenes", unjudged: { unit: "a-film/020-two", why: cannot('"a-film/pipelines/mine.yaml" is there and cannot be read as a pipeline') } },
    { what: "a pipeline in the text of the scene's file, of the shots under it", says: { [`${UNITS.scene}/pipeline.yaml`]: INLINE.replace("pipeline", "shots") }, underWay: ["shot"], of: "scene", key: "shots", unjudged: { unit: "a-film/010-one/010-a", why: cannot(`${UNITS.scene}/pipeline.yaml defines a pipeline in its own text`) } },
    { what: "a pipeline in the text of a shot's file, of the film's shots", says: { [`${UNITS.shot}/pipeline.yaml`]: INLINE }, underWay: ["shot"], of: "film", key: "shots", unjudged: null },
    { what: "an id that names no pipeline", says: { "a-film/pipeline.yaml": "shots: there-is-none\n" }, underWay: ["far"], of: "film", key: "shots", unjudged: { unit: "a-film/020-two/010-a", why: cannot('there is no pipeline "there-is-none" that this unit can run') } },
  ])("$what", ({ says, underWay, of, key, unjudged }) => {
    const { root, judged } = library(says, underWay);
    const file = `${UNITS[of]}/pipeline.yaml`;
    const [series = "_", episode = "_"] = UNITS[of].split("/").filter((_, i) => i === 2 || i === 4);
    expect(controlOf(root, { channel: "a-film", series, episode }).values[key]?.unjudged).toEqual(unjudged);
    expect(judged({ [file]: `${key}: ${strict[key]}\n` })).toEqual(unjudged);
  });

  it("a journal that cannot be read may say the unit is under way, and is no reason by itself", () => {
    const { root, put, judged } = library();
    put(`${UNITS.far}/journal/events.jsonl`, "{ cut short\n");
    expect(controlOf(root, FILM).values.shots).toMatchObject({ underWay: true, unjudged: null });
    expect(judged({ "a-film/pipeline.yaml": "shots: film-shot-directed\n" })).toBeNull();
    put(`${UNITS.other}/pipelines/mine.yaml`, "pipeline: [\n");
    const { unjudged } = controlOf(root, FILM).values.shots!;
    expect(unjudged).toMatchObject({ unit: "a-film/020-two/010-a" });
    expect(judged({ "a-film/pipeline.yaml": "shots: film-shot-directed\n" })).toEqual(unjudged);
  });

  it("does not move the revision, which is of what is declared", () => {
    const { root, put } = library({}, ["shot"]);
    const first = controlOf(root, SHOT);
    put(`${UNITS.scene}/pipelines/mine.yaml`, "pipeline: [\n");
    const then = controlOf(root, SHOT);
    expect([first.values.pipeline!.unjudged, then.values.pipeline!.unjudged?.unit]).toEqual([null, "a-film/010-one/010-a"]);
    expect(then.revision).toBe(first.revision);
  });
});

describe("a pipeline is of a level", () => {
  it("by the engine's own that it extends", () => {
    const { root } = library({ "a-film/pipelines/mine.yaml": manifest("mine", stage("notes", "")).replace("  stages:\n", '  extends: { pipeline: film-shot, version: "1.0.0" }\n  stages:\n'), "a-film/pipelines/own.yaml": OWN });
    expect(whyNotOfLevel(root, FILM, "shots", "film-shot-auto")).toBeNull();
    expect(whyNotOfLevel(root, FILM, "shots", "mine")).toBeNull();
    expect(whyNotOfLevel(root, FILM, "pipeline", "own")).toBeNull();
    expect(whyNotOfLevel(root, SHOT, "pipeline", "film-scene")).toBe('"film-scene" is a pipeline of a scene, not of a shot');
    expect(whyNotOfLevel(root, FILM, "scenes", "mine")).toBe('"mine" is a pipeline of a shot, not of a scene');
    expect(whyNotOfLevel(root, SCENE, "pipeline", "narrated-illustrated-video")).toBe('"narrated-illustrated-video" is a pipeline of an episode of a series, not of a scene');
    // One of the library's that extends none is taken at its word, whatever its id.
    expect(library({ "pipelines/a.yaml": OWN.replace("id: own", "id: film-shot-auto") }).root).toSatisfy((at: string) => whyNotOfLevel(at, FILM, "shots", "film-shot-auto") === null);
    // One kept for a scene is there for its shots; and a manifest that cannot be read keeps nobody from the rest.
    const kept = library({ [`${UNITS.scene}/pipelines/mine.yaml`]: OWN, "pipelines/torn.yaml": "pipeline: [\n" });
    expect(whyNotOfLevel(kept.root, FILM, "shots", "own")).toBeNull();
    expect(whyNotOfLevel(kept.root, SHOT, "pipeline", "film-shot-auto")).toBeNull();
    expect(whyNotOfLevel(kept.root, { ...SCENE, series: "020-two" }, "shots", "own")).toMatch(/there is no pipeline "own"/);
    expect(controlOf(kept.root, SHOT).warnings).toEqual(['"pipelines/torn.yaml" is there and cannot be read as a pipeline: what it defines is not found, and the rest is read without it']);
    expect(controlOf(root, SHOT).warnings).toEqual([]);
    expect(whyNotOfLevel(root, FILM, "shots", "there-is-none")).toMatch(/there is no pipeline "there-is-none"/);
  });
});
