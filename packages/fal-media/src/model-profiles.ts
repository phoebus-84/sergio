// ─── The profiles, in the shape every provider's models are read in ───
// An endpoint's profile is written for fal: this reads it as "a model": what
// it takes, what it makes, what it can be told, its price and where it runs.
// Nothing is declared here, so nothing here can disagree with the profile a
// request is checked against. The shape is the reader's: whoever gathers the
// models of several providers holds this to its own type.

import { deprecationExample, listProfiles } from "./profiles.js";
import type { Bounds, EndpointProfile, OutputDeclaration, ParameterField, PriceDeclaration } from "./types.js";

/** A copy a reader may keep and change. */
type Copy<T> = T extends object ? { -readonly [K in keyof T]: Copy<T[K]> } : T;

const bounds = ({ min, max }: Bounds) => ({ ...(min !== undefined ? { min } : {}), ...(max !== undefined ? { max } : {}) });

const PROPERTY_TYPE = { string: "string", enum: "string", number: "number", integer: "integer", boolean: "boolean", array: "array" } as const;

/** A parameter as a property of a JSON Schema. */
function propertyOf(field: ParameterField): Record<string, unknown> {
  const list = field.type === "array";
  return {
    type: PROPERTY_TYPE[field.type],
    ...(list ? { items: { type: "string" } } : {}),
    ...(field.enumValues ? { enum: [...field.enumValues] } : {}),
    ...(field.min !== undefined ? { [list ? "minItems" : "minimum"]: field.min } : {}),
    ...(field.max !== undefined ? { [list ? "maxItems" : "maximum"]: field.max } : {}),
    ...(field.defaultValue !== undefined ? { default: field.defaultValue } : {}),
    description: field.description,
  };
}

function outputOf(profile: EndpointProfile, output: OutputDeclaration) {
  const field = (name: string) => profile.parameterSchema.find((f) => f.name === name)!;
  const values = (name: string) => [...(field(name).enumValues ?? [])];
  // "auto" and "adaptive" are asked for, but are no shape: the shapes are the ones the profile supports.
  const aspects = output.aspects ? values(output.aspects.parameter).filter((shape) => profile.capabilities.supportedAspectRatios.includes(shape)) : [];
  const { count, seconds, sizes, formats } = output;
  return {
    kind: output.kind,
    ...(output.role ? { role: output.role } : {}),
    ...(count ? { count: bounds(field(count.parameter)) } : {}),
    ...(seconds ? { seconds: bounds("parameter" in seconds ? field(seconds.parameter) : seconds) } : {}),
    ...(sizes ? { sizes: values(sizes.parameter) } : {}),
    ...(aspects.length > 0 ? { aspects } : {}),
    ...(formats ? { formats: "parameter" in formats ? values(formats.parameter) : [...formats] } : {}),
  };
}

export function modelProfileOf(profile: EndpointProfile) {
  const settings = profile.parameterSchema.filter((field) => !Object.hasOwn(profile.inputs, field.name));
  const required = settings.filter((field) => field.required).map((field) => field.name);
  const { rule, currency, source, unverified, estimatedUnitCost } = profile.pricing;
  const { deprecation } = profile;
  return {
    id: `fal:${profile.profileId}`,
    provider: "fal" as const,
    runs: { kind: "endpoint" as const, name: profile.endpointId, version: profile.contractVersion },
    inputs: profile.parameterSchema.filter((field) => Object.hasOwn(profile.inputs, field.name)).map((field) => {
      const { kind, role, seconds, aspectRatio, formats } = profile.inputs[field.name]!;
      return {
        name: field.name,
        kind,
        required: field.required,
        ...(role ? { role } : {}),
        ...(field.type === "array" ? { count: bounds({ min: field.min ?? (field.required ? 1 : 0), ...(field.max !== undefined ? { max: field.max } : {}) }) } : {}),
        ...(seconds ? { seconds: bounds(seconds) } : {}),
        ...(aspectRatio ? { aspectRatio: bounds(aspectRatio) } : {}),
        ...(formats ? { formats: [...formats] } : {}),
        description: field.description,
      };
    }),
    outputs: profile.outputs.map((output) => outputOf(profile, output)),
    parameters: {
      type: "object" as const,
      properties: Object.fromEntries(settings.map((field) => [field.name, propertyOf(field)])),
      ...(required.length > 0 ? { required } : {}),
      additionalProperties: false as const,
    },
    // A copy: the profile's own is frozen, and is what a request is priced by.
    price: { basis: "rule" as const, ...(structuredClone({ rule, currency, source, ...(unverified ? { unverified } : {}) }) as Copy<PriceDeclaration>), usual: estimatedUnitCost },
    where: { places: ["cloud" as const] },
    ...(deprecation ? {
      deprecation: {
        message: deprecation.message,
        ...(deprecation.migrationTarget ? { replacedBy: `fal:${deprecation.migrationTarget}` } : {}),
        ...(deprecation.sunsetDate ? { sunsetDate: deprecation.sunsetDate } : {}),
      },
    } : {}),
    ...(profile.notFound ? { notFound: { ...profile.notFound } } : {}),
  };
}

/** Every endpoint of the registry, but the made-up one that shows what a deprecated profile looks like. */
export const modelProfiles = () => listProfiles().filter((profile) => profile !== deprecationExample).map(modelProfileOf);
