// Type declarations for the record of a place (ADR-0133). The record's type is generated from its schema.

import type { Place } from "../bindings/ts/place.ts";

export type { Place, PlacePicture } from "../bindings/ts/place.ts";

export declare const PLACE_API_VERSION: "studio.video/v1alpha1";

/** Whether `id` can be a place's: lowercase letters, digits and single hyphens, at most 64. */
export declare function isPlaceId(id: unknown): id is string;

/** Problems of a place's record, as `{code, path, message}`; none when it holds, and then it is a Place. */
export declare function validatePlace(doc: unknown): { code: string; path: string; message: string }[];

/** The most places an episode names. */
export declare const EPISODE_PLACES_MOST: 100;

/** The places an episode says it uses, `places` of its episode.json; `problem`, why what is there is no list of ids. */
export declare function placesNamed(manifest: Readonly<Record<string, unknown>> | null | undefined): { ids: string[]; problem: string | null };
