import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { modelsDeclaredIn, modelsPassedOver, modelsSaidFor, whyUnread } from "../../../src/pipeline/models.js";

/** The models a library says for a unit, by kind of work (ADR-0096). */

const PICTURE = "still-from-prompt";
const SPEECH = "speech-from-text";
let root: string;
let builtin: string;
const put = (path: string, body: string, at = root) => { mkdirSync(dirname(join(at, path)), { recursive: true }); writeFileSync(join(at, path), body); };
const models = (said: Record<string, string>) => `models:\n${Object.entries(said).map(([role, id]) => `  ${role}: ${id}\n`).join("")}`;
/** Where a role's model is said, nearest first: the rule, the place and the id. */
const said = (unit: { channel: string; series?: string; episode?: string }, role = PICTURE) =>
  modelsSaidFor(root, unit, role, { builtin }).said.map((s) => [s.rule, s.from, "model" in s ? s.model : s.problem]);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "said-models-"));
  builtin = join(root, "..", `${root.split("/").at(-1)}-builtin`);
  mkdirSync(builtin);
});
afterEach(() => { for (const dir of [root, builtin]) rmSync(dir, { recursive: true, force: true }); });

describe("what a library says of a unit's models", () => {
  const EPISODE = { channel: "tides", series: "basics", episode: "one" };

  it("is nothing where no file says one", () => {
    expect(said(EPISODE)).toEqual([]);
    put("tides/pipeline.yaml", "# nothing yet\n");
    put("tides/series/basics/pipeline.yaml", "pipeline: narrated-illustrated-video\nimage:\n  provider: openai-codex\n");
    expect(said(EPISODE)).toEqual([]);
  });

  it("is read in the episode, its series and its channel, the nearest first", () => {
    put("tides/pipeline.yaml", models({ [PICTURE]: "fal:far@v1", [SPEECH]: "elevenlabs:x" }));
    put("tides/series/basics/pipeline.yaml", models({ [PICTURE]: "fal:near@v1" }));
    expect(said(EPISODE)).toEqual([["unit", "tides/series/basics/pipeline.yaml", "fal:near@v1"], ["unit", "tides/pipeline.yaml", "fal:far@v1"]]);
    expect(said(EPISODE, SPEECH)).toEqual([["unit", "tides/pipeline.yaml", "elevenlabs:x"]]);
    put("tides/series/basics/episodes/one/pipeline.yaml", models({ [PICTURE]: "fal:own@v1" }));
    expect(said(EPISODE)[0]).toEqual(["unit", "tides/series/basics/episodes/one/pipeline.yaml", "fal:own@v1"]);
    expect(said({ channel: "tides", series: "basics" })).toHaveLength(2);
    expect(said({ channel: "tides" })).toEqual([["unit", "tides/pipeline.yaml", "fal:far@v1"]]);
  });

  it("is read in a shot, its scene and its film; a film's own unit reads the film's once", () => {
    put("a-film/film.yaml", "title: A film\n");
    put("a-film/pipeline.yaml", models({ [PICTURE]: "fal:film@v1" }));
    put("a-film/scenes/010/pipeline.yaml", models({ [PICTURE]: "fal:scene@v1" }));
    put("a-film/scenes/010/shots/020/pipeline.yaml", models({ [PICTURE]: "fal:shot@v1" }));
    expect(said({ channel: "a-film", series: "010", episode: "020" }).map(([, , id]) => id)).toEqual(["fal:shot@v1", "fal:scene@v1", "fal:film@v1"]);
    expect(said({ channel: "a-film", series: "010", episode: "_" }).map(([, , id]) => id)).toEqual(["fal:scene@v1", "fal:film@v1"]);
    expect(said({ channel: "a-film", series: "_", episode: "_" }).map(([, , id]) => id)).toEqual(["fal:film@v1"]);
  });

  it("is then its pipeline's, and those it extends, a library's own in place of the studio's", () => {
    const manifest = (id: string, said: Record<string, string>, parent?: string) =>
      `pipeline:\n  id: ${id}\n  version: "1.0.0"\n${parent ? `  extends:\n    pipeline: ${parent}\n` : ""}  models:\n${Object.entries(said).map(([r, m]) => `    ${r}: ${m}\n`).join("")}  stages: []\n`;
    put("narrated-illustrated-video.yaml", manifest("narrated-illustrated-video", { [PICTURE]: "fal:base@v1", [SPEECH]: "local:worker" }), builtin);
    expect(said(EPISODE)).toEqual([["pipeline", "narrated-illustrated-video", "fal:base@v1"]]);
    put("tides/pipelines/ours.yaml", manifest("ours", { [PICTURE]: "fal:ours@v1" }, "narrated-illustrated-video"));
    put("tides/pipeline.yaml", `pipeline: ours\n${models({ "music-from-words": "comfyui:song" })}`);
    expect(said(EPISODE)).toEqual([["pipeline", "ours", "fal:ours@v1"], ["pipeline", "narrated-illustrated-video", "fal:base@v1"]]);
    expect(said(EPISODE, SPEECH)).toEqual([["pipeline", "narrated-illustrated-video", "local:worker"]]);
    // A run may be of another pipeline than the library declares for the unit.
    expect(modelsSaidFor(root, EPISODE, PICTURE, { builtin, pipeline: "narrated-illustrated-video" }).said.map((s) => s.model)).toEqual(["fal:base@v1"]);
  });

  it("stops nothing for a pipeline that is not there, or a name that is none, and says it", () => {
    const note = (unit = EPISODE) => modelsSaidFor(root, unit, PICTURE, { builtin }).note;
    put("narrated-illustrated-video.yaml", "pipeline:\n  id: narrated-illustrated-video\n  stages: []\n", builtin);
    expect(note()).toBeUndefined();
    put("tides/pipeline.yaml", "pipeline: gone\n");
    expect([said(EPISODE), note()]).toEqual([[], expect.stringMatching(/there is no pipeline "gone"/)]);
    put("tides/pipeline.yaml", "pipeline: Not An Id\n");
    expect([said(EPISODE), note()]).toEqual([[], expect.stringMatching(/^tides\/pipeline\.yaml declares pipeline \(line 1\) by what is not a pipeline id/)]);
    // The one it extends may be the one that is not there.
    put("tides/pipelines/ours.yaml", "pipeline:\n  id: ours\n  extends: { pipeline: gone }\n  stages: []\n");
    put("tides/pipeline.yaml", "pipeline: ours\n");
    expect(note()).toMatch(/there is no pipeline "gone", which ours extends/);
    put("tides/pipeline.yaml", `pipeline: gone\n${models({ [PICTURE]: "fal:own@v1" })}`);
    expect(note()).toBeUndefined();
  });

  it("takes what a series or a channel says under an older key, where the same file says no model for it", () => {
    const older = (doc: Record<string, unknown>, from: string) => (typeof doc.old === "string" ? { rule: "unit" as const, from: `${from} (old)`, model: doc.old } : null);
    const ids = () => modelsSaidFor(root, EPISODE, PICTURE, { builtin, older }).said.map((s) => s.model);
    put("tides/pipeline.yaml", `old: fal:old-far@v1\n${models({ [PICTURE]: "fal:far@v1" })}`);
    put("tides/series/basics/episodes/one/pipeline.yaml", "old: fal:never-read@v1\n");
    expect(ids()).toEqual(["fal:far@v1"]);
    put("tides/series/basics/pipeline.yaml", "old: fal:old-near@v1\n");
    expect(ids()).toEqual(["fal:old-near@v1", "fal:far@v1"]);
  });

  it("does not turn for ever round pipelines that extend each other", () => {
    for (const [a, b] of [["one", "two"], ["two", "one"]]) put(`${a}.yaml`, `pipeline:\n  id: ${a}\n  version: "1.0.0"\n  extends: { pipeline: ${b} }\n  stages: []\n`, builtin);
    put("tides/pipeline.yaml", "pipeline: one\n");
    expect(said(EPISODE)).toEqual([]);
  });

  it("says a file it cannot read, and an entry that is none, where the choice would be: never past it", () => {
    put("tides/pipeline.yaml", models({ [PICTURE]: "fal:far@v1" }));
    const series = "tides/series/basics/pipeline.yaml";
    const nearest = (role = PICTURE) => said(EPISODE, role)[0]!;
    put(series, "models: [unclosed\n");
    expect(nearest()).toEqual(["unit", series, expect.stringMatching(/does not parse/)]);
    put(series, "- a list\n");
    expect(nearest()).toEqual(["unit", series, expect.stringMatching(/is not a mapping/)]);
    // A kind of work that is none may be this one misspelt: it stops that one, and no other.
    put(series, models({ "still-from-promt": "fal:near@v1" }));
    expect(nearest()).toEqual(["unit", series, expect.stringMatching(/no kind of work "still-from-promt": did you mean still-from-prompt/)]);
    expect(said(EPISODE, SPEECH)).toEqual([]);
    // One said well beside it is said.
    put(series, models({ "still-from-promt": "fal:near@v1", [PICTURE]: "fal:well@v1", [SPEECH]: "elevenlabs:x" }));
    expect([nearest(), nearest(SPEECH)]).toEqual([["unit", series, "fal:well@v1"], ["unit", series, "elevenlabs:x"]]);
    // A bad id is of its own kind of work alone.
    put(series, models({ [SPEECH]: "someone" }));
    expect(nearest()).toEqual(["unit", "tides/pipeline.yaml", "fal:far@v1"]);
    expect(nearest(SPEECH)).toEqual(["unit", series, expect.stringMatching(/"someone" is not a model's id/)]);
  });

  it("goes past a name that is like no kind of work, and says it beside what is taken in its place", () => {
    const series = "tides/series/basics/pipeline.yaml";
    const noted = (role = PICTURE) => { const { said, note } = modelsSaidFor(root, EPISODE, role, { builtin }); return [said.map((s) => s.model), note]; };
    const unlike = expect.stringMatching(/^tides\/series\/basics\/pipeline\.yaml: models \(line 2\): there is no kind of work "clip-from-still": it is one of still-from-prompt, /);
    put("narrated-illustrated-video.yaml", "pipeline:\n  id: narrated-illustrated-video\n  stages: []\n", builtin);
    put(series, models({ "clip-from-still": "fal:near@v1", [SPEECH]: "elevenlabs:x" }));
    expect(noted(SPEECH)).toEqual([["elevenlabs:x"], undefined]);
    expect(noted()).toEqual([[], unlike]);
    put("tides/pipeline.yaml", models({ [PICTURE]: "fal:far@v1" }));
    expect(noted()).toEqual([["fal:far@v1"], unlike]);
    put("tides/series/basics/episodes/one/pipeline.yaml", models({ [PICTURE]: "fal:own@v1" }));
    expect(noted()).toEqual([["fal:own@v1", "fal:far@v1"], undefined]);
  });
});

describe("a file that cannot be read", () => {
  const EPISODE = { channel: "tides", series: "basics", episode: "one" };
  const series = "tides/series/basics/pipeline.yaml";
  const base = () => put("ours.yaml", `pipeline:\n  id: ours\n  models: { ${PICTURE}: "fal:far@v1" }\n  stages: []\n`, builtin);

  it.each([
    ["a folder of that name", "it is a folder", () => mkdirSync(join(root, series), { recursive: true })],
    ["a link to nothing", "it is a link to nothing", () => { mkdirSync(dirname(join(root, series)), { recursive: true }); symlinkSync("nowhere.yaml", join(root, series)); }],
    ["a link to itself", "it is a link that leads back to itself", () => { mkdirSync(dirname(join(root, series)), { recursive: true }); symlinkSync("pipeline.yaml", join(root, series)); }],
    ["no file nor folder", "it is not a file", () => { mkdirSync(dirname(join(root, series)), { recursive: true }); symlinkSync("/dev/null", join(root, series)); }],
    ["one too large", "it is larger than 4 MiB", () => { put(series, "models: {}\n"); truncateSync(join(root, series), 5 * 1024 * 1024); }],
  ])("%s is said in the studio's own words, and nothing past it is taken", (_name, why, make) => {
    put("tides/pipeline.yaml", models({ [PICTURE]: "fal:far@v1" }));
    make();
    expect(said(EPISODE)[0]).toEqual(["unit", series, `${series} is there and cannot be read: ${why}`]);
  });

  it("is never said in the system's words, which name the library's place on the machine", () => {
    for (const code of ["EACCES", "EPERM", "ENOENT", "ENOTDIR", "ELOOP", "EISDIR", "ERR_FS_FILE_TOO_LARGE", "ERR_STRING_TOO_LONG", "EIO", undefined]) {
      expect(whyUnread(Object.assign(new Error(`${code}: open '/a/place/pipeline.yaml'`), { code }))).not.toMatch(/\/|E[A-Z]{3,}|open/);
    }
    // What does not parse is said by what is wrong and the line, without the text round it.
    put("tides/pipeline.yaml", "root: /a/place/of/mine\nmodels: [unclosed\nother: /a/place/of/mine\n");
    expect(said(EPISODE)[0]![2]).toMatch(/^tides\/pipeline\.yaml does not parse: .+ \(line \d+, column \d+\)$/);
    expect(said(EPISODE)[0]![2]).not.toContain("/a/place");
    // Nor a folder of pipelines that cannot be opened.
    put("tides/pipeline.yaml", "pipeline: ours\n");
    symlinkSync("pipelines", join(root, "tides", "pipelines"));
    expect(said(EPISODE)).toEqual([["pipeline", "ours", "tides/pipelines cannot be read: it is a link that leads back to itself"]]);
  });

  it("a pipeline's manifest that does not parse is said for the pipeline it is, and stops no other", () => {
    base();
    put("tides/pipeline.yaml", "pipeline: ours\n");
    for (const text of ["pipeline:\n  # ours\n\n  id: ours\n  models: [unclosed\n", "pipeline:\n  stages:\n    - id: one\n      asks: [x\n  id: \"ours\" # so\n"]) {
      put("tides/pipelines/mine.yaml", text);
      expect(said(EPISODE)).toEqual([["pipeline", "ours", expect.stringMatching(/^tides\/pipelines\/mine\.yaml does not parse/)]]);
    }
    put("tides/pipelines/mine.yaml", "pipeline:\n  id: other\n  models: [unclosed\n");
    expect(said(EPISODE)).toEqual([["pipeline", "ours", "fal:far@v1"]]);
  });

  it("one that does not say whose it is may be any: it is said, unless the unit chose its own", () => {
    base();
    put("tides/pipeline.yaml", "pipeline: ours\n");
    for (const text of ["[unclosed\n", "pipeline: { id: ours, models: [\n", "pipeline:\n  id: a\n  id: ours\n", "pipeline:\n  stages:\n    - title: x\n      id: one\n      asks: [\n"]) {
      put("tides/pipelines/mine.yaml", text);
      expect(said(EPISODE), text).toEqual([["pipeline", "ours", expect.stringMatching(/mine\.yaml does not parse/)]]);
    }
    put("tides/pipeline.yaml", `pipeline: ours\n${models({ [PICTURE]: "fal:own@v1" })}`);
    expect(said(EPISODE)).toEqual([["unit", "tides/pipeline.yaml", "fal:own@v1"]]);
  });

  it("a YAML beside the pipelines that is no pipeline is none of this", () => {
    base();
    put("tides/pipeline.yaml", "pipeline: ours\n");
    put("tides/pipelines/list.yaml", "- a\n- list\n");
    put("tides/pipelines/empty.yaml", "# nothing\n");
    put("tides/pipelines/other.yaml", "pipeline:\n");
    expect(said(EPISODE)).toEqual([["pipeline", "ours", "fal:far@v1"]]);
  });
});

describe("what a file holds is never said back", () => {
  const EPISODE = { channel: "tides", series: "basics", episode: "one" };
  const KEYS = ["sk-live-1234", "AKIAIOSFODNN7EXAMPLE", "a1b2c3d4e5f6a7b8c9d0", "11111111-2222-3333-4444-555555555555"];
  /** A key in each place a YAML text has: `text` of a unit's file, or of a pipeline's manifest. */
  const places = (key: string): Record<string, string> => ({
    "an alias to nothing": `models:\n  ${PICTURE}: *${key}\n`, "a tag": `models:\n  ${PICTURE}: !${key} x\n`, "a tag's handle": `models:\n  ${PICTURE}: !${key}!x y\n`,
    "an anchor": `a: &${key} x\nmodels: [\n`, "a comment": `# ${key}\nmodels: [ # ${key}\n`, "a kind of work": `models:\n  ${key}: fal:a@v1\n`,
    "a key twice": `${key}: 1\n${key}: 2\n`, "a model": `models:\n  ${PICTURE}: ${key}\n`, "a list": `models:\n  ${PICTURE}: [${key}]\n`, "a map": `models:\n  ${PICTURE}: { ${key}: 1 }\n`,
    "models itself": `models: ${key}\n`, "text that is no mapping": `${key}\n`, "a directive": `%TAG !e! ${key}\n---\na: 1\n`, "a pipeline's name": `pipeline: ${key}\n`, "a bad pipeline's name": `pipeline: "${key} !"\n`,
    "a pipeline's id in place": `pipeline:\n  id: "${key} !"\n`,
  });
  it.each(KEYS)("wherever it is: %s", (key) => {
    const texts = Object.entries(places(key));
    for (const at of ["tides/pipeline.yaml", "tides/series/basics/episodes/one/pipeline.yaml"]) {
      for (const [name, text] of texts) {
        put(at, text);
        const answers = JSON.stringify([modelsSaidFor(root, EPISODE, PICTURE, { builtin }), modelsPassedOver(root, EPISODE, { builtin }), modelsDeclaredIn(text, "f")]);
        expect(answers, name).not.toContain(key);
      }
      rmSync(join(root, at));
    }
    put("tides/pipeline.yaml", "pipeline: ours\n");
    for (const [name, text] of [...texts, ["the one it extends", `extends: { pipeline: ${key} }`] as const]) {
      put("tides/pipelines/ours.yaml", `pipeline:\n  id: ours\n${text.split("\n").map((line) => `  ${line}\n`).join("")}`);
      expect(JSON.stringify([modelsSaidFor(root, EPISODE, PICTURE, { builtin }), modelsPassedOver(root, EPISODE, { builtin })]), name).not.toContain(key);
    }
  });

  it("but by the line, the column and what is wrong, in the studio's words", () => {
    const why = (text: string) => { put("tides/pipeline.yaml", text); return said(EPISODE)[0]![2]; };
    const at = "tides/pipeline.yaml does not parse: ";
    expect(why("a: 1\nb: *gone\n")).toBe(`${at}an alias to nothing (line 2, column 5)`);
    expect(why("a: !mine x\n")).toMatch(/: a tag the studio does not read \(line 1, /);
    expect(why("a: 1\na: 2\n")).toMatch(/: the same key twice \(line 2, /);
    expect(why("a: 1\n   b: 2\n")).toMatch(/: bad indentation \(line 2, /);
    expect(why("a: \"x")).toMatch(/: a list, a map or a quoted text that does not end \(line \d, /);
    expect(why(`x: 1\nmodels:\n  ${PICTURE}: 3\n`)).toMatch(/^models\.still-from-prompt \(line 3\): "3" is not a model's id/);
  });
});

describe("what a unit's files hold that is passed over", () => {
  const EPISODE = { channel: "tides", series: "basics", episode: "one" };
  const over = () => modelsPassedOver(root, EPISODE, { builtin });
  it("is each name in `models` that is no kind of work, wherever it is and whatever else is said, and a pipeline that is not there", () => {
    put("narrated-illustrated-video.yaml", "pipeline:\n  id: narrated-illustrated-video\n  stages: []\n", builtin);
    expect(over()).toEqual([]);
    put("tides/pipeline.yaml", models({ "still-prompt": "codex:x", [PICTURE]: "fal:a@v1" }));
    put("tides/series/basics/pipeline.yaml", models({ "still-from-promt": "codex:x" }));
    expect(over()).toEqual([expect.stringMatching(/^tides\/series\/basics\/pipeline\.yaml: models \(line 2\): there is no kind of work "still-from-promt": did you mean still-from-prompt/), expect.stringMatching(/^tides\/pipeline\.yaml: models \(line 2\): there is no kind of work "still-prompt": it is one of /)]);
    put("tides/series/basics/pipeline.yaml", "pipeline: gone\n");
    expect(over()[1]).toMatch(/there is no pipeline "gone"/);
    put("tides/pipelines/ours.yaml", "pipeline:\n  id: ours\n  models:\n    stills: fal:a@v1\n");
    put("tides/series/basics/pipeline.yaml", "pipeline: ours\n");
    expect(over()[1]).toMatch(/^the pipeline ours: models \(line 4\): there is no kind of work "stills"/);
  });
});

describe("a pipeline.yaml before it is written", () => {
  it("says every problem of its models at once", () => {
    expect(modelsDeclaredIn(models({ [PICTURE]: "fal:a@v1" }), "f")).toEqual({ models: { [PICTURE]: "fal:a@v1" }, problems: [] });
    expect(modelsDeclaredIn("", "f")).toEqual({ models: {}, problems: [] });
    expect(modelsDeclaredIn(models({ nothing: "fal:a@v1", [PICTURE]: "x" }), "f").problems).toHaveLength(2);
  });
});
