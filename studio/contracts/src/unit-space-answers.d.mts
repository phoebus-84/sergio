// Type declarations for what a unit takes on disk, and freeing it (ADR-0094).
// The documents' types are generated from the schema into bindings/ts/unit-space.ts.

export type UnitSpaceDefinition = "UnitSpace" | "SpaceFreed" | "SpaceFreeRequest" | "SpaceRefusal";

/** The addresses a space is asked at: a unit's, a series' and a channel's. */
type SpaceAddress = "/api/channels/:channel/series/:series/episodes/:episode" | "/api/channels/:channel/series/:series" | "/api/channels/:channel";

/** Each route's answer, by the definition of unit-space.schema.json that describes it. */
export declare const UNIT_SPACE_ROUTES: Readonly<Record<`GET ${SpaceAddress}/space`, "UnitSpace"> & Record<`POST ${SpaceAddress}/space/free`, "SpaceFreed">>;

/** The body a route takes. */
export declare const UNIT_SPACE_BODIES: Readonly<Record<`POST ${SpaceAddress}/space/free`, "SpaceFreeRequest">>;

/** What each of the agent's tools answers in `details`. */
export declare const UNIT_SPACE_TOOLS: Readonly<{ pva_kept_versions: "UnitSpace"; pva_plan_free_space: "SpaceFreed" }>;

/** Every definition a document can be held to: the answers, the body and the refusal. */
export declare const UNIT_SPACE_DEFINITIONS: readonly UnitSpaceDefinition[];

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateUnitSpace(definition: UnitSpaceDefinition, doc: unknown): { code: string; path: string; message: string }[];
