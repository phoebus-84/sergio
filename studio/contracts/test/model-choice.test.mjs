import { test } from "node:test";
import assert from "node:assert/strict";
import { chooseModel, modelsIn, WORKERS } from "../src/model-choice.mjs";
import { validateModelProfile } from "../src/model-profile.mjs";

const model = (id, kind = "image", more = {}) => ({
  id, provider: id.split(":")[0], inputs: [{ name: "prompt", kind: "text", required: true }], outputs: [{ kind }], where: { places: ["cloud"] }, ...more,
});
const MODELS = [model("fal:one@v1"), model("fal:two@v1"), model("codex:plan"), model("fal:clip@v1", "video")];
const ROLE = "still-from-prompt";
const ask = (choices, more = {}) => chooseModel({ role: ROLE, choices, models: MODELS, ...more });
const said = (rule, id, more = {}) => ({ rule, model: id, ...more });

test("the first that says one is taken, whatever order they are given in, and the answer says which rule", () => {
  const all = [said("default", "fal:one@v1", { from: "the defaults" }), said("pipeline", "fal:two@v1"), said("unit", "codex:plan", { from: "a/pipeline.yaml" }), said("call", "fal:two@v1", { from: "model" })];
  const of = (choices) => { const { binding } = ask(choices); return [binding.rule, binding.model, binding.from]; };
  assert.deepEqual(of(all), ["call", "fal:two@v1", "model"]);
  assert.deepEqual(of(all.slice(0, 3)), ["unit", "codex:plan", "a/pipeline.yaml"]);
  assert.deepEqual(of(all.slice(0, 2)), ["pipeline", "fal:two@v1", undefined]);
  assert.deepEqual(of(all.slice(0, 1)), ["default", "fal:one@v1", "the defaults"]);
  assert.deepEqual(of([said("unit", "fal:one@v1", { from: "near" }), said("unit", "fal:two@v1", { from: "far" })]), ["unit", "fal:one@v1", "near"], "of one rule, the first given");
});

test("a binding holds its contract, and the profile comes with it", () => {
  const { binding, profile } = ask([said("default", "fal:one@v1")]);
  assert.deepEqual(binding, { role: ROLE, rule: "default", provider: "fal", model: "fal:one@v1", declared: true, where: ["cloud"] });
  assert.deepEqual(validateModelProfile("ModelBinding", binding), []);
  assert.equal(profile, MODELS[0]);
});

test("a choice that cannot be taken is refused with why and what would do, and the next is never taken for it", () => {
  const next = said("default", "fal:one@v1");
  const refused = (choice, more) => { const answer = ask([choice, next], more); assert.equal(answer.binding, undefined); return answer.refused; };
  const missing = refused(said("unit", "fal:gone@v1", { from: "a/pipeline.yaml" }));
  assert.equal(missing.code, "not-found");
  assert.equal(missing.reason, 'a/pipeline.yaml says fal:gone@v1 for still-from-prompt, and there is no such model. These would do: fal:one@v1, fal:two@v1, codex:plan');
  assert.deepEqual([missing.rule, missing.from, missing.model], ["unit", "a/pipeline.yaml", "fal:gone@v1"]);
  const other = refused(said("unit", "fal:clip@v1", { from: "f" }));
  assert.equal(other.code, "does-not-fit");
  assert.match(other.reason, /it does not make a picture/);
  const tool = refused(said("unit", "codex:plan", { from: "f" }), { runs: (m) => (m.provider === "codex" ? "it draws with fal alone" : null) });
  assert.equal(tool.code, "not-this-tool");
  assert.match(tool.reason, /it draws with fal alone\. These would do: fal:one@v1, fal:two@v1$/);
  const here = refused(said("call", "fal:two@v1", { from: "model" }), { here: (m) => (m.id === "fal:two@v1" ? "FAL_KEY is not set" : null) });
  assert.equal(here.code, "not-here");
  assert.match(here.reason, /^model says fal:two@v1 .*FAL_KEY is not set/);
  assert.deepEqual(validateModelProfile("ModelRefusal", here), []);
  assert.match(refused(said("unit", "comfyui:mine", { from: "f" }), { unusable: [{ id: "comfyui:mine", origin: "library", problems: ["it has no output"] }] }).reason, /it cannot be used: it has no output/);
});

test("with nothing chosen anywhere it says so, and picks nothing", () => {
  const { refused, binding } = ask([]);
  assert.equal(binding, undefined);
  assert.equal(refused.code, "none");
  assert.match(refused.reason, /^no model is chosen for still-from-prompt\. These would do: /);
  assert.throws(() => chooseModel({ role: "nothing", choices: [], models: [] }), /no kind of work "nothing"/);
});

test("what could not be read is where a choice may be, and is not passed by", () => {
  const { refused } = ask([{ rule: "unit", from: "a/pipeline.yaml", problem: "it does not parse" }, said("default", "fal:one@v1")]);
  assert.deepEqual([refused.code, refused.from, refused.model], ["unreadable", "a/pipeline.yaml", undefined]);
  assert.match(refused.reason, /^a\/pipeline\.yaml cannot be read for the model of still-from-prompt: it does not parse\. These would do/);
  assert.equal(ask([{ rule: "unit", problem: "x" }, said("call", "fal:one@v1")]).binding.rule, "call");
});

test("what a call could always ask by a name nobody declares is still taken, and the binding says it", () => {
  const { binding, profile } = ask([said("call", "fal:someone/new", { from: "model", undeclared: "no profile declares it" })]);
  assert.deepEqual(binding, { role: ROLE, rule: "call", from: "model", provider: "fal", model: "fal:someone/new", declared: false, note: "no profile declares it", where: ["cloud"] });
  assert.equal(profile, null);
  assert.deepEqual(validateModelProfile("ModelBinding", binding), []);
  // Where a profile there is does the work, the name nobody declares is not needed.
  assert.equal(ask([said("call", "fal:one@v1", { undeclared: "x" })]).binding.declared, true);
});

test("and a call's own that does not fit is taken where it always was, saying what does not agree", () => {
  const { binding } = ask([said("call", "fal:clip@v1", { asItIs: true })]);
  assert.equal(binding.declared, true);
  assert.match(binding.note, /^its types do not fit still-from-prompt: it does not make a picture$/);
});

test("a worker does the works it is known for, with a model it alone knows", () => {
  const [worker] = WORKERS;
  const { binding } = chooseModel({ role: "speech-from-text", choices: [said("default", worker.id)], models: MODELS });
  assert.deepEqual([binding.provider, binding.model, binding.declared, binding.where], ["local", undefined, false, ["this-machine"]]);
  assert.deepEqual(validateModelProfile("ModelBinding", binding), []);
  assert.equal(ask([said("unit", worker.id, { from: "f" })]).refused.code, "does-not-fit");
});

test("a unit's file says a model by role; what in it is not one is said, each", () => {
  assert.deepEqual(modelsIn({ pipeline: "x" }), { models: {}, problems: [] });
  assert.deepEqual(modelsIn(undefined), { models: {}, problems: [] });
  assert.deepEqual(modelsIn({ models: { [ROLE]: "fal:one@v1" } }), { models: { [ROLE]: "fal:one@v1" }, problems: [] });
  const { models, problems } = modelsIn({ models: { [ROLE]: 3, "still-from-promt": "fal:one@v1", "music-from-words": "ace" } });
  assert.deepEqual(models, {});
  assert.deepEqual(problems.map((p) => p.role), [ROLE, "still-from-promt", "music-from-words"]);
  assert.match(problems[1].message, /there is no kind of work "still-from-promt": did you mean still-from-prompt\?/);
  const mayBe = (role) => modelsIn({ models: { [role]: "fal:a@v1" } }).problems[0].mayBe;
  assert.deepEqual(["still-from-promt", "Speech-From-Text", "clip-from-frist-frame", "picture"].map(mayBe), [["still-from-prompt"], ["speech-from-text"], ["clip-from-first-frame"], []]);
  assert.match(problems[2].message, /"ace" is not a model's id/);
  assert.match(modelsIn({ models: ["a"] }).problems[0].message, /models is a map/);
});

test("what is not known of the unit's pipeline is said where the default is taken, or nothing is", () => {
  const note = 'there is no pipeline "gone"';
  const asked = (choices) => chooseModel({ role: ROLE, choices, models: MODELS, note });
  assert.equal(asked([said("default", "fal:one@v1")]).binding.note, note);
  assert.deepEqual(validateModelProfile("ModelBinding", asked([said("default", "fal:one@v1")]).binding), []);
  assert.equal(asked([said("unit", "fal:one@v1", { from: "f" })]).binding.note, undefined);
  assert.match(asked([]).refused.reason, /no model is chosen for [a-z-]+ \(there is no pipeline "gone"\)/);
});
