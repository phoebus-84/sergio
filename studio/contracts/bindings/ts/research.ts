/**
 * TypeScript bindings generated from research.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/research.schema.json
 * Auto-generated — do not edit directly.
 */

export type Id = string;

export type Path = string;

export type WebAddress = string;

export type Line = string;

export type When = string;

export type Who = "human" | "agent";

export type SourceType = "web-page" | "document" | "book" | "film" | "interview" | "note";

export interface ResearchSource {
  apiVersion: "studio.video/v1alpha1";
  kind: "ResearchSource";
  id: Id;
  "type": SourceType;
  title: Line;
  /** Who made it, or who was interviewed. */
  author?: Line;
  date?: When;
  /** Where it is on the web. Nothing is fetched from it. */
  url?: WebAddress;
  /** The document itself, when the level holds it. */
  file?: Path;
  /** Its licence or terms, as known. */
  terms?: string;
  /** The words of it that matter, as it has them; of a note of one's own, the note. */
  excerpt?: string;
  /** What it is for, in the words of whoever added it. */
  note?: string;
  addedAt: string;
  addedBy: Who;
}

export type ReferenceUse = "reference-only" | "free";

export interface ReferencePicture {
  apiVersion: "studio.video/v1alpha1";
  kind: "ReferencePicture";
  id: Id;
  use: ReferenceUse;
  /** Who said so. engine: it came from a provider of references, and is always reference-only. */
  useSetBy: "human" | "agent" | "engine";
  file: {
    path: Path;
    hash: string;
    bytes: number;
    mime: string;
    width: number;
    height: number;
  };
  /** film: a frame of a film, with its credits. own-file: a picture of the person's own. */
  from: {
    kind: "film" | "own-file";
    /** The film's title. */
    title?: Line;
    director?: Line;
    cinematographer?: Line;
    year?: number;
    /** The page it was found on. */
    pageUrl?: WebAddress;
    /** The provider of references it was saved from; absent for a file a person gave. */
    provider?: string;
    /** The provider's own id of it. */
    itemId?: string;
    /** The name the file had. */
    originalName?: string;
  };
  terms?: string;
  /** What it is a reference for. */
  note?: string;
  tags?: string[];
  addedAt: string;
  addedBy: Who;
}

export interface Level {
  level: "channel" | "series" | "episode" | "film" | "scene" | "shot";
  channel: string;
  series?: string;
  episode?: string;
}

export interface RecordProblem {
  at: Level;
  path: string;
  message: string;
}

export interface SourceFound {
  at: Level;
  /** The record, relative to its level: the file routes of that level write and delete it. */
  path: string;
  /** The state it was read in, as the file routes say it. */
  revision: string;
  source: ResearchSource;
  /** Whether the document the record names is there; absent when it names none. */
  fileThere?: boolean;
}

export interface ResearchSources {
  sources: SourceFound[];
  /** Records that cannot be read, or whose id a nearer one has. */
  problems: RecordProblem[];
}

export interface ReferenceFound {
  at: Level;
  /** The record, relative to its level; the picture is `reference.file.path`, relative to the same. */
  path: string;
  revision: string;
  reference: ReferencePicture;
  pictureThere: boolean;
}

export interface ResearchReferences {
  references: ReferenceFound[];
  /** Pictures of a `references/` folder with no record: where they come from is not known, and nothing refuses them. */
  unrecorded: {
    at: Level;
    path: string;
  }[];
  problems: RecordProblem[];
}

export interface Citation {
  /** The source's id, as the text has it. */
  id: string;
  /** Where in the source, as the text says it: `p. 33`, `00:12:40`. */
  where?: string;
  line: number;
  /** Whether the level of the text sees a source of that id. */
  there: boolean;
  /** The source's title, when it is there. */
  title?: string;
}

export interface TextCitations {
  at: Level;
  path: string;
  citations: Citation[];
}

export interface CitationsRead {
  /** The source asked about. */
  source?: SourceFound;
  texts: TextCitations[];
  /** The ids cited that no source has, each once. */
  missing: string[];
  /** How many texts were read. */
  looked: number;
  /** True when there were more texts than are read in one call, or one too large to read: a citation may be missing here. */
  truncated: boolean;
}
