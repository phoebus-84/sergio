import { test } from "node:test";
import assert from "node:assert/strict";
import { validateModelProfile } from "../src/model-profile.mjs";
import { MODEL_ROLES, modelRole, rolesOf, satisfies } from "../src/model-roles.mjs";
import { isCapability } from "../src/vocabulary.mjs";

const text = (more = {}) => ({ name: "prompt", kind: "text", required: true, ...more });
const image = (role, more = {}) => ({ name: role ?? "image", kind: "image", required: true, ...(role ? { role } : {}), ...more });
const model = (inputs, outputs = [{ kind: "video" }]) => ({ inputs, outputs });
const work = (gives, makes = [{ kind: "video" }]) => ({ gives, makes });
const always = (kind, role, more = {}) => ({ kind, ...(role ? { role } : {}), required: true, ...more });
const maybe = (kind, role) => ({ kind, ...(role ? { role } : {}), required: false });

test("the roles hold: each a ModelRole of a capability there is, once, and no two the same work", () => {
  for (const role of MODEL_ROLES) {
    assert.deepEqual(validateModelProfile("ModelRole", role), [], role.id);
    assert.ok(isCapability(role.capability), role.id);
    assert.equal(modelRole(role.id), role);
    assert.equal(role.askedBy, undefined, "the list says who asks, the declaration does not");
  }
  const shapes = MODEL_ROLES.map(({ capability, gives, makes }) => JSON.stringify([capability, gives, makes]));
  assert.equal(new Set(shapes).size, MODEL_ROLES.length);
  assert.equal(new Set(MODEL_ROLES.map((role) => role.id)).size, MODEL_ROLES.length);
  assert.equal(modelRole("nothing"), null);
  assert.throws(() => { MODEL_ROLES[0].gives[0].kind = "image"; }, TypeError);
});

test("a model that takes what is given and makes what is asked satisfies, whatever more it makes or may take", () => {
  const fit = satisfies(model([text(), image("last-frame", { required: false })], [{ kind: "video" }, { kind: "image", role: "preview" }]), work([always("text")]));
  assert.deepEqual(fit, { satisfied: true, reasons: [], without: [] });
});

test("it says what the model does not take, does not make, and needs", () => {
  assert.deepEqual(satisfies(model([text(), image("mask")], [{ kind: "image" }]), work([always("text"), always("image", "first-frame")])).reasons, [
    "it does not take a picture (first-frame)", "it needs a picture (mask), which the work does not give", "it does not make a video",
  ]);
});

test("a picture for one use is not one for another, nor one nobody says the use of", () => {
  const first = work([always("text"), always("image", "first-frame")]);
  assert.equal(satisfies(model([text(), image("reference")]), first).satisfied, false);
  assert.equal(satisfies(model([text(), image()]), first).satisfied, false);
  assert.equal(satisfies(model([text(), image("first-frame", { required: false })]), first).satisfied, true);
});

test("what the work may give, a model may lack, and is said; but it may not need it", () => {
  const spoken = work([always("text"), maybe("text", "manner")]);
  assert.deepEqual(satisfies(model([text()]), spoken), { satisfied: true, reasons: [], without: ["a text (manner)"] });
  assert.deepEqual(satisfies(model([text(), text({ name: "how", role: "manner" })]), spoken).reasons, ["it needs a text (manner), which the work only may give"]);
});

test("as many as are always given must fit at once, and no more than those be needed", () => {
  const two = work([always("text"), always("image", "reference", { atLeast: 2 })]);
  assert.deepEqual(satisfies(model([text(), image("reference")]), two).reasons, ["it takes 1 of a picture (reference) at once, and the work gives at least 2"]);
  assert.equal(satisfies(model([text(), image("reference", { count: { min: 0, max: 9 } })]), two).satisfied, true);
  assert.equal(satisfies(model([text(), image("reference", { count: { min: 0 } })]), two).satisfied, true);
  assert.deepEqual(satisfies(model([text(), image("reference", { count: { min: 3 } })]), two).reasons, ["it needs at least 3 of a picture (reference), and the work may give 2"]);
});

test("one text does not fill two that are needed", () => {
  assert.deepEqual(satisfies(model([text(), text({ name: "lyrics" })]), work([always("text")])).reasons, ["it needs another of a text (lyrics)"]);
  assert.equal(satisfies(model([text(), text({ name: "lyrics", required: false })]), work([always("text")])).satisfied, true);
});

test("the other limits and the parameters are a call's, not the work's", () => {
  const tight = model([text({ characters: { max: 3 } }), image("first-frame", { aspectRatio: { min: 1, max: 1 }, formats: ["png"] })], [{ kind: "video", seconds: { max: 1 }, sizes: ["tiny"] }]);
  assert.equal(satisfies({ ...tight, parameters: { type: "object", properties: { voice: {} }, required: ["voice"] } }, work([always("text"), always("image", "first-frame")])).satisfied, true);
});

test("rolesOf answers the kinds of work that fit, and neither it nor satisfies changes what it reads", () => {
  const clip = Object.freeze(model(Object.freeze([Object.freeze(text()), Object.freeze(image("first-frame", { required: false }))])));
  assert.deepEqual(rolesOf(clip), ["clip-from-prompt", "clip-from-first-frame"]);
});
