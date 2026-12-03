// Type declarations for the face timeline checks.
// The document type is generated from the schema into bindings/ts/face-timeline.ts.

export declare const FACE_EXPRESSIONS: readonly ["neutral", "happy", "sad", "angry", "surprised", "asking"];
export declare const OPEN_LENGTH_TOLERANCE_SAMPLES: number;

export type FaceTimelineProblemCode =
  | "schema"
  | "audio-hash"
  | "visemes-order"
  | "viseme-outside"
  | "open-length"
  | "expression-range"
  | "expression-name"
  | "gaze-range"
  | "blink-outside";

/** One problem, located by a JSON path such as `$.visemes[3].t`. */
export interface FaceTimelineProblem {
  code: FaceTimelineProblemCode;
  message: string;
  path: string;
}

/**
 * Every problem in `doc`; an empty array means the timeline is valid. Pass the real hash
 * of the audio (one source) or of each take by id to refuse a face made for another recording.
 */
export declare function validateFaceTimeline(
  doc: unknown,
  options?: { audioHash?: string | null; audioHashes?: Record<string, string> | null } | null,
): FaceTimelineProblem[];
