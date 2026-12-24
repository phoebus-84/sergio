// Type declarations for a model's profile (ADR-0091).
// The types are generated from the schema into bindings/ts/model-profile.ts.
import type { InputRole, MediaKind, ModelProvider } from "../bindings/ts/model-profile.ts";

export type { MediaKind, ModelBinding, ModelChoice, ModelInput, ModelList, ModelOutput, ModelPrice, ModelProfile, ModelProvider, ModelQuery, ModelRole, RoleGiven, RoleMade, UnusableModel } from "../bindings/ts/model-profile.ts";

export declare const MODEL_PROVIDERS: readonly ModelProvider[];
export declare const MEDIA_KINDS: readonly MediaKind[];
export declare const INPUT_ROLES: readonly InputRole[];

export type ModelDefinition = "ModelProfile" | "ModelList" | "ModelQuery" | "ModelRole" | "ModelBinding" | "ModelRefusal" | "ModelChoice" | "ModelPairing" | "ShippedPairing" | "ModelPairings";

/** Every definition a document can be held to. */
export declare const MODEL_DEFINITIONS: readonly ModelDefinition[];

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateModelProfile(definition: ModelDefinition, doc: unknown): { code: string; path: string; message: string }[];

/** Lets a validator of another contract refer to a model's definitions. */
export declare function addModelSchemas<T extends { addSchema(schema: object): T }>(ajv: T): T;
