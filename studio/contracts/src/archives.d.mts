// Type declarations for the archives a person can search (ADR-0109).
// The documents' types are generated from the schema into bindings/ts/archives.ts.

export type ArchiveDefinition = "ArchiveList" | "MediaSearch" | "ReferenceSearch" | "PreviewRefusal";

/** Each route's answer, by the definition of archives.schema.json that describes it. */
export declare const ARCHIVE_ROUTES: Readonly<{ "GET /api/archives": "ArchiveList" }>;

/** What each tool that searches them answers in its `details`. */
export declare const ARCHIVE_TOOLS: Readonly<{ pva_search_media: "MediaSearch"; pva_search_reference_pictures: "ReferenceSearch" }>;

/** Every definition a document can be held to. */
export declare const ARCHIVE_DEFINITIONS: readonly ArchiveDefinition[];

/** What the path of a preview begins with: a name of the gateway's mount, and no folder of the library. */
export declare const PREVIEW_PREFIX: "/library/.archive-previews/";

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateArchives(definition: ArchiveDefinition, doc: unknown): { code: string; path: string; message: string }[];
