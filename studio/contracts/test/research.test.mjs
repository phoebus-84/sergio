import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { tmpdir } from "node:os";
import {
  citationsRead, levelsSeen, levelsUnder, projectOf, readCitations, referenceById, referenceLook, referenceRecordPath, researchIdFrom, researchReferences,
  researchSources, sourceRecordPath, stillsOfProviders, validateResearch, isResearchId,
} from "../src/research.mjs";
import { inventory } from "../src/source-pins.mjs";
import { placeOutputs } from "../src/unit-outputs.mjs";

const put = (dir, file, content) => {
  const at = path.join(dir, file);
  fs.mkdirSync(path.dirname(at), { recursive: true });
  fs.writeFileSync(at, typeof content === "string" || Buffer.isBuffer(content) ? content : JSON.stringify(content));
  return at;
};
const source = (id, more = {}) => ({ apiVersion: "studio.video/v1alpha1", kind: "ResearchSource", id, type: "book", title: `Title of ${id}`, addedAt: "2026-01-10T10:00:00Z", addedBy: "agent", ...more });
const reference = (id, bytes, more = {}) => ({
  apiVersion: "studio.video/v1alpha1", kind: "ReferencePicture", id, use: "reference-only", useSetBy: "human",
  file: { path: `references/${id}.jpg`, hash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, bytes: bytes.length, mime: "image/jpeg", width: 10, height: 10 },
  from: { kind: "film", title: "A made-up film", director: "D. Rector", year: 1975 }, addedAt: "2026-01-10T10:00:00Z", addedBy: "human", ...more,
});

function library(t) {
  const root = fs.mkdtempSync(path.join(tmpdir(), "research-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const channel = path.join(root, "lessons");
  const series = path.join(channel, "series", "physics");
  const episode = path.join(series, "episodes", "tides");
  const film = path.join(root, "tide");
  const scene = path.join(film, "scenes", "010-shore");
  const shot = path.join(scene, "shots", "010-sky");
  for (const dir of [episode, shot]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(film, "film.yaml"), "title: Tide\n");
  return { root, channel, series, episode, film, scene, shot };
}
const EPISODE = { channel: "lessons", series: "physics", episode: "tides" };
const SHOT = { channel: "tide", series: "010-shore", episode: "010-sky" };

test("a level sees its own sources and those above it, the nearest of one id, an episode as a shot", (t) => {
  const at = library(t);
  for (const [ref, own, middle, top] of [[EPISODE, at.episode, at.series, at.channel], [SHOT, at.shot, at.scene, at.film]]) {
    put(own, sourceRecordPath("near"), source("near", { title: "Own" }));
    put(middle, sourceRecordPath("middle"), source("middle"));
    put(top, sourceRecordPath("near"), source("near", { title: "Far" }));
    put(top, sourceRecordPath("top"), source("top"));
    const { sources, problems } = researchSources(at.root, ref);
    assert.deepEqual(sources.map((found) => [found.source.id, found.source.title, found.at.level]), [
      ["near", "Own", ref === SHOT ? "shot" : "episode"], ["middle", "Title of middle", ref === SHOT ? "scene" : "series"], ["top", "Title of top", ref === SHOT ? "film" : "channel"],
    ]);
    assert.match(problems[0].message, /is not seen from here: a nearer one/);
    assert.deepEqual(validateResearch("ResearchSources", { sources, problems }), []);
    // What is above does not see what is below.
    assert.deepEqual(researchSources(at.root, { channel: ref.channel }).sources.map((found) => found.source.title), ["Far", "Title of top"]);
  }
  assert.deepEqual(levelsSeen(at.root, { channel: "tide", series: "_", episode: "_" }).map((level) => level.dir), [at.film]);
  assert.deepEqual(levelsUnder(at.root, { channel: "tide" }).map((level) => level.dir), [at.film, at.scene, at.shot]);
  assert.throws(() => levelsSeen(at.root, { channel: "tide", series: "_", episode: "010-sky" }), /name the scene/);
});

test("in a channel that has both, a research source is no pinned material, and pinned material is no research source", async (t) => {
  const at = library(t);
  put(at.channel, "sources/storm/README.md", "---\nkind: source\nstatus: ready\n---\n");
  put(at.channel, "sources/storm/poem.txt", "The sea");
  put(at.channel, sourceRecordPath("storm"), source("storm"));
  assert.deepEqual(researchSources(at.root, { channel: "lessons" }).sources.map((found) => found.path), ["research/sources/storm.json"]);
  assert.deepEqual(fs.readdirSync(path.join(at.channel, "sources")), ["storm"]);
  assert.deepEqual(Object.keys(await inventory(path.join(at.channel, "sources", "storm"))), ["README.md", "poem.txt"]);
});

test("a record that does not hold is said, with why, and is no source", (t) => {
  const at = library(t);
  put(at.episode, sourceRecordPath("half"), "{");
  put(at.episode, sourceRecordPath("odd"), source("odd", { type: "tweet" }));
  put(at.episode, sourceRecordPath("renamed"), source("other"));
  put(at.episode, sourceRecordPath("paper"), source("paper", { file: "sources/paper.pdf" }));
  const { sources, problems } = researchSources(at.root, EPISODE);
  assert.deepEqual(sources.map((found) => [found.source.id, found.fileThere]), [["paper", false]]);
  assert.deepEqual(problems.map((p) => p.message.replace(/:.*/, "")), ["cannot be read", "is not a ResearchSource", "says its id is other"]);
});

test("the level a picture's record names is the one research has", () => {
  const defs = (name) => JSON.parse(fs.readFileSync(new URL(`../schemas/v1alpha1/${name}.schema.json`, import.meta.url), "utf-8")).$defs;
  const { description: _a, ...research } = defs("research").Level;
  const { description: _b, ...picture } = defs("image-provenance").ReferenceLevel;
  assert.deepEqual(picture, research);
});

test("an id is made from words, and is one a text can cite", () => {
  assert.equal(researchIdFrom("L'été à Marseille", 1937), "l-ete-a-marseille-1937");
  assert.equal(researchIdFrom("海"), "source");
  for (const id of [researchIdFrom("A".repeat(300)), "a-1"]) assert.ok(isResearchId(id));
  assert.ok(!isResearchId("A b"));
});

test("citations are Pandoc's: in brackets, several, with where, suppressed author, in a screenplay's note", () => {
  const cited = (text, known) => readCitations(text, known).map(({ id, where }) => (where === undefined ? id : `${id} | ${where}`));
  assert.deepEqual(cited("The sea [@tides-1884]. Twice [see @tides-1884, pp. 33-35; also @harbour, chap. 2]."), ["tides-1884", "tides-1884 | pp. 33-35", "harbour | chap. 2"]);
  assert.deepEqual(cited("He says [-@talk, 00:12:40] so [@talk{00:12:40}] and [@{odd.id}, p. 1]"), ["talk | 00:12:40", "talk | 00:12:40", "odd.id | p. 1"]);
  assert.deepEqual(cited("EXT. HARBOUR - DAWN\n\n[[ @harbour, p. 4 ]]\n\n@McKAY\nHello."), ["harbour | p. 4"]);
  // Bare, only what is known to be a source: not an account, an address, a character.
  assert.deepEqual(cited("As @harbour [p. 3] has it, and @someone, me@harbour.org, https://x.org/@harbour", (id) => id === "harbour"), ["harbour | p. 3"]);
  assert.deepEqual(readCitations("one\ntwo\r\n[@a]\n\n[@b,\n p. 2]").map(({ id, where, line }) => [id, where, line]), [["a", undefined, 3], ["b", "p. 2", 5]]);
});

test("what is no citation is not one: code, comments, front matter, a link, an escape", () => {
  const none = ["`[@a]`", "``x ` [@a]``", "```\n[@a]\n```", "~~~md\n[@a]\n~~~", "<!-- [@a] -->", "---\ntitle: '[@a]'\n---\nText", "[@a](https://x.org)", "\\[@a]", "[\\@a]", "[a@b.org]", "[no\n\n@a]"];
  for (const text of none) assert.deepEqual(readCitations(text), [], text);
  assert.deepEqual(readCitations("a ` lone tick [@a]\n<!-- open [@b]").map(({ id }) => id), ["a", "b"]);
});

test("reading a large text made to be slow takes no more than its length", () => {
  for (const piece of ["<!--", "[", "[@a", "`", "``` ", "@a-", "[@a;", "---\n"]) {
    const text = piece.repeat(Math.floor(1_000_000 / piece.length));
    const started = performance.now();
    readCitations(text, () => true);
    assert.ok(performance.now() - started < 5000, piece);
  }
});

test("a text's citations say which source is there; a source's, which texts cite it, each by the source its own level sees", async (t) => {
  const at = library(t);
  put(at.channel, sourceRecordPath("tides"), source("tides"));
  put(at.episode, "artifacts/brief.md", "Twice a day [@tides, p. 3], they say [@gone].");
  put(at.episode, "output/copy.md", "[@tides]");
  put(at.channel, "notes.md", "[@tides]");
  const other = path.join(at.series, "episodes", "moon");
  put(other, sourceRecordPath("tides"), source("tides", { title: "Another" }));
  put(other, "brief.md", "[@tides]");

  const text = await citationsRead(at.root, EPISODE, { path: "artifacts/brief.md" });
  assert.deepEqual(text.texts[0].citations, [
    { id: "tides", where: "p. 3", line: 1, there: true, title: "Title of tides" }, { id: "gone", line: 1, there: false },
  ]);
  assert.deepEqual(text.missing, ["gone"]);
  const of = await citationsRead(at.root, EPISODE, { id: "tides" });
  assert.deepEqual(of.texts.map((one) => [one.at.level, one.path]), [["channel", "notes.md"], ["episode", "artifacts/brief.md"]]);
  assert.equal(of.source.at.level, "channel");
  const level = await citationsRead(at.root, EPISODE);
  assert.deepEqual([level.looked, level.missing, level.truncated], [1, ["gone"], false]);
  for (const answer of [text, of, level]) assert.deepEqual(validateResearch("CitationsRead", answer), []);
  await assert.rejects(citationsRead(at.root, EPISODE, { id: "never" }), /no source never/);
  await assert.rejects(citationsRead(at.root, EPISODE, { path: "a.png" }), /not a text that cites/);
});

test("a reference-only picture is found by its record, and by its bytes anywhere in its project; a free one is not refused", (t) => {
  const at = library(t);
  const still = Buffer.from("a copyrighted frame");
  const own = Buffer.from("my own photograph");
  put(at.shot, "references/ferry.jpg", still);
  put(at.shot, referenceRecordPath("ferry"), reference("ferry", still));
  put(at.film, "references/mine.jpg", own);
  put(at.film, referenceRecordPath("mine"), reference("mine", own, { use: "free", from: { kind: "own-file" } }));
  put(at.film, "references/loose.jpg", "no record");
  const copy = put(at.film, "assets/images/x.jpg", still);
  const look = referenceLook(at.root, "tide");
  assert.deepEqual([look.keeps(), referenceLook(at.root, "nobody").keeps(), referenceLook(at.root, undefined).keeps()], [true, false, false]);
  assert.match(look.refusal(path.join(at.shot, "references/ferry.jpg")), /^ferry\.jpg is kept as a reference only: it is a frame of «A made-up film» \(D\. Rector, 1975\)/);
  assert.deepEqual([copy, path.join(at.film, "references/mine.jpg")].map((file) => look.reference(file)), [{ id: "ferry", use: "reference-only", at: { level: "shot", ...SHOT } }, null]);
  assert.match(look.refusal(copy, "assets/images/x.jpg"), /^assets\/images\/x\.jpg is kept as a reference only/);
  for (const file of ["references/mine.jpg", "references/loose.jpg", "film.yaml", "not-there.jpg"]) assert.equal(look.refusal(path.join(at.film, file)), null, file);

  // Edited in place since, or asked from another project: the record beside it still names it.
  put(at.shot, "references/ferry.jpg", "touched up");
  assert.ok(referenceLook(at.root, "tide").refusal(path.join(at.shot, "references/ferry.jpg")));
  assert.ok(referenceLook(at.root, "lessons").refusal(path.join(at.shot, "references/ferry.jpg")));
  // Reached through a link, it is the same picture.
  fs.symlinkSync(path.join(at.shot, "references/ferry.jpg"), path.join(at.film, "assets/images/link.jpg"));
  assert.ok(referenceLook(at.root, "tide").refusal(path.join(at.film, "assets/images/link.jpg")));
  // A record that cannot be read lets nothing through (more below).
  put(at.shot, referenceRecordPath("ferry"), "{");
  assert.match(referenceLook(at.root, "tide").refusal(path.join(at.shot, "references/ferry.jpg")), /cannot be used: the record tide\/010-shore\/010-sky\/references\/ferry\.reference\.json cannot be read/);
});

test("while a record of the project cannot be read, no picture passes but one a person said is free, and the refusal says which record to mend", (t) => {
  const at = library(t);
  const still = Buffer.from("a frame");
  put(at.film, "references/Frame 12.png", still);
  put(at.film, referenceRecordPath("xf"), "{");
  const copy = put(at.shot, "assets/copy.png", still);
  const plain = put(at.shot, "assets/drawn.jpg", "drawn");
  const disguised = put(at.shot, "assets/clip.mp4", Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), still]));
  const sound = put(at.shot, "assets/tone.wav", "RIFF....WAVE");
  const own = Buffer.from("mine");
  put(at.scene, "references/mine.jpg", own);
  put(at.scene, referenceRecordPath("mine"), reference("mine", own, { use: "free", from: { kind: "own-file" } }));
  const look = referenceLook(at.root, "tide");
  for (const file of [path.join(at.film, "references/Frame 12.png"), copy, plain, disguised]) {
    assert.match(look.refusal(file) ?? "", /cannot be used: the record tide\/references\/xf\.reference\.json cannot be read.*Mend that record/, file);
    assert.equal(look.reference(file), null);
  }
  for (const file of [sound, path.join(at.scene, "references/mine.jpg"), put(at.shot, "assets/mine-again.jpg", own)]) assert.equal(look.refusal(file), null, file);
  // One that is not a ReferencePicture any more is as unreadable: "free" by no person among them.
  put(at.film, referenceRecordPath("xf"), reference("xf", still, { use: "free", useSetBy: "agent" }));
  assert.match(referenceLook(at.root, "tide").refusal(copy), /xf\.reference\.json is not a ReferencePicture/);
  put(at.film, referenceRecordPath("xf"), reference("xf", still));
  assert.match(referenceLook(at.root, "tide").refusal(copy), /reference only/);
  assert.equal(referenceLook(at.root, "tide").refusal(plain), null);
});

test("of two records of one picture the stricter holds, though the picture was edited since", (t) => {
  const at = library(t);
  put(at.film, "references/ferry.jpg", "edited");
  put(at.film, referenceRecordPath("a-first"), { ...reference("a-first", Buffer.from("before")), file: { ...reference("x", Buffer.from("before")).file, path: "references/ferry.jpg" } });
  put(at.film, referenceRecordPath("z-second"), { ...reference("z-second", Buffer.from("edited"), { use: "free" }), file: { ...reference("x", Buffer.from("edited")).file, path: "references/ferry.jpg" } });
  assert.ok(referenceLook(at.root, "tide").refusal(path.join(at.film, "references/ferry.jpg")));
});

test("the bytes a provider gave stay reference-only whatever its record says later, gone or changed", async (t) => {
  const at = library(t);
  for (const [dir, project] of [[at.shot, "tide"], [at.series, "lessons"]]) {
    const still = Buffer.from(`a provider's frame in ${project}`);
    const from = { kind: "film", title: "A made-up film", provider: "made-up", itemId: "1", pageUrl: "https://example.org/1" };
    const given = reference("ferry", still, { useSetBy: "engine", from });
    await placeOutputs(dir, [{ path: referenceRecordPath("ferry"), content: JSON.stringify(given), own: "reference-picture" }]);
    const copy = put(path.join(at.root, project), "assets/copy.jpg", still);
    assert.ok(referenceLook(at.root, project).refusal(copy));
    await placeOutputs(dir, [{ path: referenceRecordPath("ferry"), content: JSON.stringify(reference("ferry", Buffer.from("another"), { use: "free", from: { kind: "own-file" } })) }], { origin: "human" });
    assert.match(referenceLook(at.root, project).refusal(copy) ?? "", /a frame of «A made-up film»/);
    await placeOutputs(dir, [], { origin: "human" }, { remove: [referenceRecordPath("ferry")] });
    assert.match(referenceLook(at.root, project).refusal(copy) ?? "", /a frame of «A made-up film»/);
    assert.deepEqual(stillsOfProviders(at.root, project).map((one) => one.hash), [given.file.hash]);
  }
});

test("a reference is named by its id from below, the nearest first; one that cannot be read is no other's", (t) => {
  const at = library(t);
  for (const [ref, own, middle, top] of [[EPISODE, at.episode, at.series, at.channel], [SHOT, at.shot, at.scene, at.film]]) {
    for (const [dir, id] of [[top, "far"], [top, "ferry"], [middle, "ferry"]]) {
      put(dir, `references/${id}.jpg`, `${id} of ${dir}`);
      put(dir, referenceRecordPath(id), reference(id, Buffer.from(`${id} of ${dir}`)));
    }
    assert.deepEqual([referenceById(at.root, ref, "ferry").dir, referenceById(at.root, ref, "far").dir], [middle, top]);
    assert.throws(() => referenceById(at.root, ref, "none"), /no reference picture none seen from/);
    put(own, referenceRecordPath("ferry"), "{");
    assert.throws(() => referenceById(at.root, ref, "ferry"), /record of the reference ferry, of the (episode|shot), cannot be read/);
    fs.rmSync(path.join(top, "references/far.jpg"));
    assert.throws(() => referenceById(at.root, ref, "far"), /picture of the reference far.*is not there/);
  }
});

test("the project's records are read once for a whole piece of work", (t) => {
  const at = library(t);
  const still = Buffer.from("frame");
  put(at.film, "references/ferry.jpg", still);
  const record = put(at.film, referenceRecordPath("ferry"), reference("ferry", still));
  const look = referenceLook(at.root, "tide");
  const first = put(at.film, "assets/a.jpg", still);
  assert.ok(look.refusal(first));
  fs.rmSync(record);
  assert.ok(look.refusal(put(at.film, "assets/b.jpg", still)));
  assert.equal(referenceLook(at.root, "tide").refusal(first), null);
});

test("references say which pictures have no record", (t) => {
  const at = library(t);
  const still = Buffer.from("frame");
  put(at.series, "references/ferry.jpg", still);
  put(at.series, referenceRecordPath("ferry"), reference("ferry", still));
  put(at.episode, "references/loose.png", "x");
  put(at.episode, "references/broken.png", "x");
  put(at.episode, referenceRecordPath("broken"), "{");
  const answer = researchReferences(at.root, EPISODE);
  assert.deepEqual(answer.references.map((found) => [found.reference.id, found.at.level, found.pictureThere]), [["ferry", "series", true]]);
  assert.deepEqual(answer.unrecorded.map((one) => one.path), ["references/loose.png"]);
  assert.deepEqual(answer.problems.map((p) => p.path), ["references/broken.reference.json"]);
  assert.deepEqual(validateResearch("ResearchReferences", answer), []);
});

test("a folder of work says its project, a channel's source and a series among them", (t) => {
  const at = library(t);
  fs.mkdirSync(path.join(at.channel, "sources", "storm"), { recursive: true });
  for (const dir of [at.channel, at.series, at.episode, path.join(at.channel, "sources", "storm")]) assert.deepEqual(projectOf(dir), { root: at.root, project: "lessons" }, dir);
  for (const dir of [at.film, at.scene, at.shot]) assert.deepEqual(projectOf(dir), { root: at.root, project: "tide" }, dir);
  assert.equal(projectOf(fs.mkdtempSync(path.join(at.root, "loose-"))), null);
});

test("a record written for a series or a channel is in its history, under the library's own locks", async (t) => {
  const at = library(t);
  for (const dir of [at.series, at.channel]) {
    await placeOutputs(dir, [{ path: sourceRecordPath("a"), content: "one" }], { origin: "human" });
    const [placed] = await placeOutputs(dir, [{ path: sourceRecordPath("a"), content: "two" }], { origin: "human" });
    assert.ok(placed.previous);
    assert.ok(fs.existsSync(path.join(dir, ".revisions")));
    const lines = fs.readFileSync(path.join(dir, "journal/events.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line).data);
    assert.deepEqual(lines.map(({ path: file, previous, origin }) => [file, previous, origin]), [[sourceRecordPath("a"), null, "human"], [sourceRecordPath("a"), placed.previous.id, "human"]]);
    assert.ok(!fs.existsSync(path.join(dir, ".locks")));
  }
});
