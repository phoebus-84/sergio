// Research records, citations, and the look for what is never material (ADR-0095).
// Kept alongside research.mjs so TypeScript consumers get the same contract.

import type {
  Citation, CitationsRead, Level, ReferencePicture, ReferenceUse, ResearchReferences, ResearchSource, ResearchSources, SourceType, Who,
} from "../bindings/ts/research.ts";
export type { Citation, CitationsRead, Level, ReferencePicture, ReferenceUse, ResearchReferences, ResearchSource, ResearchSources, SourceType, Who };

export declare const RESEARCH_SOURCES_DIR: "research/sources";
export declare const REFERENCES_DIR: "references";
export declare const REFERENCE_SUFFIX: ".reference.json";
export declare const SOURCE_TYPES: readonly SourceType[];
export declare const REFERENCE_USES: readonly ReferenceUse[];
export declare const CITING_LIMITS: Readonly<{ texts: number; bytes: number }>;

/** Problems of a document held to one definition of research.schema.json; none when it is one. */
export declare function validateResearch(name: string, doc: unknown): { code: string; path: string; message: string }[];
export declare function isResearchId(id: unknown): id is string;
export declare function researchIdFrom(...words: (string | number | null | undefined)[]): string;
/** A record's path in its level. */
export declare function sourceRecordPath(id: string): string;
export declare function referenceRecordPath(id: string): string;

/** A level by its names: with no episode a series, with neither a channel; in a film the same positions, `_` read as none. */
export interface ResearchRef { channel: string; series?: string | undefined; episode?: string | undefined }
export interface ResearchLevel { at: Level; dir: string }
/** Throws RangeError for an episode named with no series. */
export declare function researchLevel(root: string, ref: ResearchRef): ResearchLevel;
/** The levels whose records a level sees: itself, then those above it. */
export declare function levelsSeen(root: string, ref: ResearchRef): ResearchLevel[];
/** A level, then every one under it. */
export declare function levelsUnder(root: string, ref: ResearchRef): ResearchLevel[];

export declare function researchSources(root: string, ref: ResearchRef): ResearchSources;
export declare function researchReferences(root: string, ref: ResearchRef): ResearchReferences;
/** The reference picture a level sees under an id, the nearest, with its file and the folder of the level that has it. Throws a RangeError when there is none, its record cannot be read, or its picture is not there. */
export declare function referenceById(root: string, ref: ResearchRef, id: string): { at: Level; dir: string; file: string; reference: ReferencePicture };
/** Every reference picture recorded in a project, at whatever level. */
export declare function projectReferences(root: string, project: string): { at: Level; path: string; revision: string; reference: ReferencePicture }[];

/** What a text cites, in order, in Pandoc's notation. A bare `@id` counts only when `known` says it is a source's. */
export declare function readCitations(text: string, known?: (id: string) => boolean): Omit<Citation, "there" | "title">[];
/** What one text cites (`path`, held inside the level by the caller), who cites one source (`id`), or what a level's texts cite. Throws RangeError for what cannot be asked. */
export declare function citationsRead(root: string, ref: ResearchRef, asked?: { path?: string | undefined; id?: string | undefined }): Promise<CitationsRead>;

/** The stills a provider ever gave a project, by their bytes: from its records as they are and, by the history of each, as they were. */
export declare function stillsOfProviders(root: string, project: string): { at: Level; id: string; hash: string; bytes: number; reference: ReferencePicture }[];
/** What a record says a picture is, in a few words. */
export declare function describeReference(record: ReferencePicture): string;

/** The look for reference-only pictures of one piece of work: the project's records are read once, at the first file. */
export interface ReferenceLook {
  /** Whether the project keeps any reference-only picture, or a record that cannot be read: with none, no job of it can read one. */
  keeps(): boolean;
  /** Why a file is not to be used, in a sentence that names it; null when nothing says so, or it is not there. */
  refusal(file: string, named?: string): string | null;
  /** Which reference-only picture of the project a file is, and the level that has it, for the record of what it guided; null when it is none, or that cannot be said. */
  reference(file: string): { id: string; use: "reference-only"; at: Level } | null;
}
export declare function referenceLook(root: string, project: string | undefined): ReferenceLook;
/** The library and the channel or film a folder of work is in; null when it is in none. */
export declare function projectOf(dir: string): { root: string; project: string } | null;
