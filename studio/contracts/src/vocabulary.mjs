/**
 * Canonical capability and artifact-kind vocabulary.
 *
 * Single source of truth — keep identical to the enum values in
 * schemas/v1alpha1/vocabulary.schema.json. The check-vocabulary script
 * asserts they match exactly.
 */

export const CAPABILITIES = Object.freeze([
  "image.generate",
  "image.edit",
  "speech.synthesize",
  // Word timing from audio and the text it says (avg-8hs.2): forced alignment.
  "speech.align",
  // A voice taken out of a recording, without the music and the noise round it.
  "speech.isolate",
  // Music made by a model from words (ADR-0055). Music written as code is not
  // this: it is rendered, and no model answers.
  "music.generate",
  "graphics.render",
  // Motion graphics rendered frame-accurately, as distinct from a still
  // graphic: a different provider, different outputs, and a stage should be
  // able to ask for one without getting the other.
  "graphics.animate",
  // Editable 3D sources and rendering existing scenes are separate contracts.
  "scene.create",
  "scene.render",
  "terminal.record",
  // Generating new footage from a prompt and references, as opposed to
  // composing existing footage into a timeline.
  "video.generate",
  // A 3D model made from a picture or from words: a mesh with no skeleton.
  // Giving it one, and making it move, are other capabilities (ADR-0052).
  "model.generate",
  // A skeleton and skin weights for a 3D model, so it can be posed; it may
  // come with stock clips. Motion made for it is another capability.
  "rig.create",
  // A motion for a rig, made from words: what a body does, not the body.
  // Carrying a clip from one skeleton to another is local and is no capability.
  "motion.generate",
  // A place in three dimensions, estimated from pictures of it: posed views
  // and a splat (ADR-0057). Not a scene: it is reconstructed, not authored.
  "world.reconstruct",
  // A polygon mesh of a reconstructed place, for tools that take meshes.
  "world.mesh",
  // A reconstructed place seen from cameras it is given. A model answers,
  // and may show what no picture did: a reference, not `scene.render`.
  "world.render",
  "video.compose",
  "media.probe",
  // A machine rented for a run and deleted after it (ADR-0060), whatever the
  // job: what the spend ledger records the run's cost under.
  "machine.rent",
]);

export const ARTIFACT_KINDS = Object.freeze([
  "markdown",
  "json",
  "yaml",
  "audio",
  "video",
  "image",
  "captions",
  "tape",
  "directory",
]);

/** Check whether `name` is a known capability. */
export function isCapability(name) {
  return CAPABILITIES.includes(name);
}

/** Check whether `kind` is a known artifact kind. */
export function isArtifactKind(kind) {
  return ARTIFACT_KINDS.includes(kind);
}
