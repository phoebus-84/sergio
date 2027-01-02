// The door to who decides (ADR-0136), as contracts has it: which files
// are judged, and what is answered where the process was given no judge.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { guardedNames } from "../src/guarded-names.mjs";
import { decidesBy, isReadForIt, whoDecidesChange } from "../src/who-decides.mjs";

const roots = [];
afterEach(() => { decidesBy(undefined); for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });
const film = async (more = () => {}) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "who-decides-")));
  roots.push(root);
  mkdirSync(join(root, "tide", "assets"), { recursive: true });
  writeFileSync(join(root, "tide", "film.yaml"), "title: Tide\n");
  writeFileSync(join(root, "tide", "notes.md"), "x");
  more(root);
  return { root, look: await guardedNames(root) };
};
/** Whether the judge is asked, and with what. */
const asked = (look, change) => {
  const heard = [];
  decidesBy((root, key, said) => { heard.push(said); return null; });
  assert.equal(whoDecidesChange(look, "x", change), null);
  return heard;
};

test("a declaration, a manifest, a folder and a link are judged; any other file is not", async () => {
  const { root, look } = await film((at) => symlinkSync("notes.md", join(at, "tide", "a-link")));
  const write = (file, content = "x") => ({ writes: [{ real: join(root, file), content }] });
  for (const file of ["tide/pipeline.yaml", "tide/PIPELINE.YAML", "tide/pipelines/a.yaml", "pipelines/deep/a.yml", "tide/scenes/a/shots/b/pipeline.yaml", "tide/pipeline.yaml/notes.md"]) assert.equal(asked(look, write(file)).length, 1, file);
  for (const file of ["tide/notes.md", "tide/scenes/a/artifacts/cut.json", "tide/pipelines.yaml"]) assert.equal(asked(look, write(file)).length, 0, file);
  const op = (taken, put = null) => ({ op: { taken: join(root, taken), put: put && join(root, put) } });
  for (const change of [op("tide/assets"), op("tide/a-link"), op("tide/notes.md", "tide/pipeline.yaml")]) assert.equal(asked(look, change).length, 1);
  // In a channel as in a film, whatever is kept there through a link.
  const channel = await film((at) => { mkdirSync(join(at, "harbour", "kept", "pier"), { recursive: true }); writeFileSync(join(at, "harbour", "channel.md"), "x"); });
  const within = (at, taken) => ({ op: { taken: join(at.root, taken), put: null } });
  assert.equal(asked(channel.look, within(channel, "harbour/kept")).length, 1);
  const linked = await film((at) => {
    mkdirSync(join(at, "harbour", "kept", "pier"), { recursive: true });
    writeFileSync(join(at, "harbour", "kept", "pier", "film.yaml"), "title: Pier\n");
    symlinkSync(join(at, "harbour", "kept", "pier"), join(at, "pier"));
  });
  assert.equal(asked(linked.look, within(linked, "harbour/kept")).length, 1);
  for (const change of [op("tide/notes.md"), op("tide/not-there"), op("tide/notes.md/below")]) assert.equal(asked(look, change).length, 0);
  assert.deepEqual([isReadForIt(join(root, "tide/pipelines/a.mp4")), isReadForIt(join(root, "tide/pipelines/a.yaml"))], [false, true]);
});

test("a file of any name is judged where a declaration is kept through a link, and is told by its bytes, which whoever reads it makes a text", async () => {
  const { root, look } = await film((at) => symlinkSync("notes.md", join(at, "tide", "pipeline.yaml")));
  const [change] = asked(look, { writes: [{ real: join(root, "tide", "notes.md"), content: Buffer.from("shots: a\n") }] });
  assert.deepEqual(change.writes, [{ real: join(root, "tide", "notes.md"), content: Buffer.from("shots: a\n") }]);
});

test("what the judge answers is said with who may do it; with no judge, none of it is the agent's", async () => {
  const { root, look } = await film();
  const change = { writes: [{ real: join(root, "tide/pipeline.yaml"), content: "shots: a\n" }] };
  decidesBy(() => ({ unit: "tide/a/b", why: "it runs less" }));
  assert.match(whoDecidesChange(look, "tide/pipeline.yaml", change), /^tide\/pipeline\.yaml would change who decides in tide\/a\/b, where work is under way: it runs less \(ADR-0136\)\. .*a person's to choose.*Nothing was changed$/);
  decidesBy(undefined);
  assert.match(whoDecidesChange(look, "tide/pipeline.yaml", change), /could not be told.*a fault of the engine's/);
  const none = await guardedNames(join(root, "tide", "assets"));
  assert.equal(whoDecidesChange(none, "pipelines/a.yaml", { writes: [{ real: join(none.root, "pipelines", "a.yaml"), content: "x" }] }), null, "a library with no unit");
  assert.equal(whoDecidesChange(look, "tide/notes.md", { writes: [{ real: join(root, "tide/notes.md"), content: "y" }] }), null);
});
