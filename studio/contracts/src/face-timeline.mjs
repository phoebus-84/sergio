// ---------------------------------------------------------------------------
// Face timeline per role
// ---------------------------------------------------------------------------
// How one role's face moves while it says its takes: mouths (studio-9
// visemes), how open, feelings, gaze, blinks, in seconds of the timeline.
// One file drives every form that draws a face — a layer on a 3D head, a
// vector puppet, a sprite — and binds to its takes' audio by hash, so a face
// made for a take that was recorded again is refused.
//
// Every problem is reported, as { code, message, path }, in the shape of
// validateWordTiming.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import schema from "../schemas/v1alpha1/face-timeline.schema.json" with { type: "json" };
import { jsonPath } from "./edit-timeline.mjs";

/** The feelings a face shows. @av/face draws exactly these. */
export const FACE_EXPRESSIONS = ["neutral", "happy", "sad", "angry", "surprised", "asking"];
/** `open` may be this many samples longer or shorter than the timeline. */
export const OPEN_LENGTH_TOLERANCE_SAMPLES = 1;
const FLOAT_EPSILON = 1e-9;

let compiled = null;

function schemaValidator() {
  if (!compiled) {
    const ajv = new Ajv2020({ allErrors: true, strict: true });
    addFormats(ajv);
    ajv.addSchema(schema);
    compiled = ajv.getSchema(`${schema.$id}#/$defs/FaceTimeline`);
  }
  return compiled;
}

function issue(code, path, message) {
  return { code, message, path };
}

/**
 * Validate a FaceTimeline document.
 * @param {unknown} doc
 * @param {{audioHash?: string | null, audioHashes?: Record<string, string> | null} | null} [options]
 *   the real hash of the audio when there is one source, or of each take by its id
 * @returns {{code: string, message: string, path: string}[]} every problem; empty when valid.
 */
export function validateFaceTimeline(doc, options) {
  const validate = schemaValidator();
  if (!validate(doc)) {
    return validate.errors.map((e) => issue("schema", jsonPath(e.instancePath), `${e.instancePath || "/"} ${e.message}`));
  }
  return [
    ...checkAudio(doc, options),
    ...checkVisemes(doc),
    ...checkOpen(doc),
    ...checkSpans(doc.expressions, "expressions", "expression-range", doc.duration),
    ...checkNames(doc),
    ...checkSpans(doc.gaze, "gaze", "gaze-range", doc.duration),
    ...checkBlinks(doc),
  ];
}

function checkAudio(doc, options) {
  const out = [];
  doc.sources.forEach((s, i) => {
    const real = options?.audioHashes?.[s.take] ?? (doc.sources.length === 1 ? options?.audioHash : undefined);
    if (real && real !== s.audioSha256) {
      out.push(issue("audio-hash", `$.sources[${i}].audioSha256`, `the face was made for take ${s.take} as ${s.audioSha256}, but its audio is now ${real}: make the face again`));
    }
  });
  return out;
}

function checkVisemes(doc) {
  const out = [];
  doc.visemes.forEach((e, i) => {
    const previous = doc.visemes[i - 1];
    if (previous && e.t <= previous.t) {
      out.push(issue("visemes-order", `$.visemes[${i}].t`, `viseme ${e.v} at ${e.t} does not come after ${previous.v} at ${previous.t}`));
    }
    if (e.t > doc.duration + FLOAT_EPSILON) {
      out.push(issue("viseme-outside", `$.visemes[${i}].t`, `viseme ${e.v} at ${e.t} is after the timeline ends at ${doc.duration}`));
    }
  });
  return out;
}

function checkOpen(doc) {
  const expected = Math.round(doc.duration * doc.open.rate) + 1;
  if (Math.abs(doc.open.values.length - expected) <= OPEN_LENGTH_TOLERANCE_SAMPLES) return [];
  return [issue("open-length", "$.open.values", `open has ${doc.open.values.length} samples; ${doc.duration} s at ${doc.open.rate} a second needs ${expected}`)];
}

function checkSpans(spans, field, code, duration) {
  const out = [];
  spans.forEach((s, i) => {
    if (s.to < s.from || s.to > duration + FLOAT_EPSILON) {
      out.push(issue(code, `$.${field}[${i}]`, `${field} ${i} runs from ${s.from} to ${s.to}, not within 0–${duration}`));
    }
  });
  return out;
}

function checkNames(doc) {
  const out = [];
  doc.expressions.forEach((e, i) => {
    if (!FACE_EXPRESSIONS.includes(e.name)) {
      out.push(issue("expression-name", `$.expressions[${i}].name`, `no feeling named "${e.name}": a face shows ${FACE_EXPRESSIONS.join(", ")}`));
    }
  });
  return out;
}

function checkBlinks(doc) {
  const out = [];
  doc.blinks.forEach((b, i) => {
    if (b.t > doc.duration + FLOAT_EPSILON) out.push(issue("blink-outside", `$.blinks[${i}].t`, `a blink at ${b.t} is after the timeline ends at ${doc.duration}`));
  });
  return out;
}
