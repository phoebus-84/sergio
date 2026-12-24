// ---------------------------------------------------------------------------
// A model is a profile (ADR-0091)
// ---------------------------------------------------------------------------
// One shape for a model, whoever runs it: what it takes, what it makes, what
// it can be told, what it costs, where it runs. The providers' packages
// declare in files of their own and know nothing of this; the agent's
// workspace gathers what they export and its tests hold each to this schema.
// Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import schema from "../schemas/v1alpha1/model-profile.schema.json" with { type: "json" };
import manifest from "../schemas/v1alpha1/pipeline-manifest.schema.json" with { type: "json" };
import vocabulary from "../schemas/v1alpha1/vocabulary.schema.json" with { type: "json" };
import { placeOf } from "./model-choice.mjs";
import { modelRole } from "./model-roles.mjs";

export const MODEL_PROVIDERS = Object.freeze([...schema.$defs.ModelProvider.enum]);
export const MEDIA_KINDS = Object.freeze([...schema.$defs.MediaKind.enum]);
export const INPUT_ROLES = Object.freeze([...schema.$defs.InputRole.enum]);

/** Every definition a document can be held to. */
export const MODEL_DEFINITIONS = Object.freeze(["ModelProfile", "ModelList", "ModelQuery", "ModelRole", "ModelBinding", "ModelRefusal", "ModelChoice", "ModelPairing", "ShippedPairing", "ModelPairings"]);

/** Lets a validator of another contract refer to a model's: its binding, kept beside what was made. */
export const addModelSchemas = (ajv) => ajv.addSchema(vocabulary).addSchema(manifest).addSchema(schema);

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
addModelSchemas(ajv);

/** `/models/0/id` as `$.models[0].id`. */
const pathOf = (pointer) => `$${pointer
  .split("/")
  .slice(1)
  .map((key) => key.replace(/~1/g, "/").replace(/~0/g, "~"))
  .map((key) => (/^\d+$/.test(key) ? `[${key}]` : `.${key}`))
  .join("")}`;

/** What the schema cannot say of one profile: that its parts agree. */
function disagreements(profile, at) {
  const problems = [];
  const say = (code, path, message) => problems.push({ code, path: `${at}${path}`, message });
  if (!profile.id.startsWith(`${profile.provider}:`)) say("provider", ".id", `is not of provider ${profile.provider}`);
  const names = profile.inputs.map((input) => input.name);
  profile.inputs.forEach(({ name }, i) => {
    if (names.indexOf(name) !== i) say("named-twice", `.inputs[${i}].name`, `"${name}" is an input already`);
    if (Object.hasOwn(profile.parameters.properties, name)) say("named-twice", `.inputs[${i}].name`, `"${name}" is a parameter too`);
  });
  for (const name of profile.parameters.required ?? []) {
    if (!Object.hasOwn(profile.parameters.properties, name)) say("no-parameter", ".parameters.required", `"${name}" is not a parameter`);
  }
  if (!ajv.validateSchema(profile.parameters)) say("json-schema", ".parameters", `is not a JSON Schema: ${ajv.errorsText()}`);
  return problems;
}

/** What the schema cannot say of a pairing: that what it cost is what a run of that model costs. */
const misspent = ({ model, evidence: { spend } }, at) => ((placeOf(model) === "cloud") === (spend.basis !== "own-machine") ? []
  : [{ code: "spend", path: `${at}.evidence.spend.basis`, message: spend.basis === "own-machine" ? "says own-machine of a model whose provider charges for it" : "says a price of a model that runs on the operator's machine" }]);

/**
 * Problems of a document, as `{code, path, message}`; none when it is the
 * `definition` named (one of MODEL_DEFINITIONS). `code` is the rule broken.
 */
export function validateModelProfile(definition, doc) {
  if (!MODEL_DEFINITIONS.includes(definition)) throw new Error(`"${definition}" is not a definition of a model: one of ${MODEL_DEFINITIONS.join(", ")}`);
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (!validate(doc)) {
    return validate.errors.map((e) => {
      const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
      return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
    });
  }
  if (definition === "ModelQuery") {
    return doc.role === undefined || modelRole(doc.role) ? [] : [{ code: "no-role", path: "$.role", message: `"${doc.role}" is not a kind of work a tool asks for` }];
  }
  if (definition === "ModelProfile") return disagreements(doc, "$");
  if (definition === "ModelPairing" || definition === "ShippedPairing") return misspent(doc, "$");
  if (definition === "ModelPairings") return doc.pairings.flatMap((pairing, i) => misspent(pairing, `$.pairings[${i}]`));
  if (definition !== "ModelList") return [];
  const ids = doc.models.map((model) => model.id);
  const roles = new Set(doc.roles.map((role) => role.id));
  return doc.models.flatMap((model, i) => [
    ...disagreements(model, `$.models[${i}]`),
    ...(model.roles ?? []).filter((id) => !roles.has(id)).map((id) => ({ code: "no-role", path: `$.models[${i}].roles`, message: `"${id}" is not among the list's roles` })),
    ...(ids.indexOf(model.id) === i ? [] : [{ code: "named-twice", path: `$.models[${i}].id`, message: `"${model.id}" is in the list already` }]),
  ]);
}
