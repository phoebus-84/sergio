// Type declarations for a level's files through the gateway (ADR-0063, #191).
// The answers' types are generated from the schema into bindings/ts/level-files.ts.

export type LevelFilesDefinition =
  | "LevelListing" | "FileCreated" | "FilesUploaded" | "FileMoved" | "FileWritten" | "FileDeleted"
  | "RevisionList" | "RevisionRestored" | "FileText" | "FolderListing" | "EpisodeFileRead" | "EpisodeFileWritten"
  | "LevelFileWritten" | "AssetList" | "AssetSelected" | "FileEntry" | "RevisionMeta" | "FileRefusal"
  | "MediaMeasure" | "MediaPeaks" | "MediaProxy";

/** Each route's answer, by the definition of level-files.schema.json that describes it; `{level}` stands for the three levels' prefixes. */
export declare const LEVEL_FILES_ROUTES: Readonly<{
  "GET {level}/files": "LevelListing";
  "POST {level}/files": "FileCreated";
  "POST {level}/upload": "FilesUploaded";
  "POST {level}/move": "FileMoved";
  "PUT {level}/files": "FileWritten";
  "DELETE {level}/files": "FileDeleted";
  "GET {level}/revisions": "RevisionList";
  "POST {level}/revisions/restore": "RevisionRestored";
  "GET /api/channels/:channel/file/*": "FileText";
  "GET /api/channels/:channel/series/:series/file/*": "FileText";
  "GET /api/channels/:channel/series/:series/episodes/:episode/file/*": "EpisodeFileRead";
  "PUT /api/channels/:channel/series/:series/episodes/:episode/file/*": "EpisodeFileWritten";
  "PUT /api/channels/:channel/file/*": "LevelFileWritten";
  "PUT /api/channels/:channel/series/:series/file/*": "LevelFileWritten";
  "GET /api/channels/:channel/series/:series/episodes/:episode/assets": "AssetList";
  "POST /api/channels/:channel/series/:series/episodes/:episode/assets/select": "AssetSelected";
}>;

/** The definitions that are a route's whole answer. */
export declare const LEVEL_FILES_ANSWERS: readonly LevelFilesDefinition[];

/** Every definition a document can be held to. */
export declare const LEVEL_FILES_DEFINITIONS: readonly LevelFilesDefinition[];

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateLevelFiles(definition: LevelFilesDefinition, doc: unknown): { code: string; path: string; message: string }[];
