// ---------------------------------------------------------------------------
// A place of a channel or of a series, as a record (ADR-0133)
// ---------------------------------------------------------------------------
// `locations/<id>/location.yaml` in the folder of a channel or a series: what
// the place is called, what it is, its pictures (files of its own folder) and
// its tags. A film's places are its bible's entries and have no record.
//
// This module is the record's contract and reads no file: it is imported by
// the browser as well as by the tools that write one. Where a place is on the
// disk is layout.mjs's to say.
// ---------------------------------------------------------------------------

import schema from "../schemas/v1alpha1/place.schema.json" with { type: "json" };
import { check } from "./schema-lite.mjs";

export const PLACE_API_VERSION = "studio.video/v1alpha1";

const SLUG = schema.$defs.Slug;
/** Whether `id` can be a place's: lowercase letters, digits and single hyphens, at most 64. */
export const isPlaceId = (id) => typeof id === "string" && id.length <= SLUG.maxLength && new RegExp(SLUG.pattern).test(id);

/** Half of a character written in two: no file keeps it as it is. */
const HALF = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/;

/**
 * Problems of a place's record, as `{code, path, message}`; none when it
 * holds. Beyond its shape: a blank name, a picture named twice, and a text
 * with half a character.
 */
export function validatePlace(doc) {
  if (doc === null || typeof doc !== "object" || Array.isArray(doc)) return [{ code: "type", path: "$", message: "a place's record must be a mapping" }];
  const problems = check(schema, schema.$defs.Place, doc);
  if (problems.length > 0) return problems;
  if (doc.name.trim() === "") problems.push({ code: "blank", path: "$.name", message: "a place has a name" });
  const pictures = doc.pictures ?? [];
  const seen = new Set();
  pictures.forEach(({ path }, i) => {
    if (seen.has(path)) problems.push({ code: "duplicate", path: `$.pictures[${i}].path`, message: `the picture ${JSON.stringify(path)} is there twice` });
    seen.add(path);
  });
  const texts = [["$.name", doc.name], ["$.text", doc.text], ...pictures.flatMap(({ path, note }, i) => [[`$.pictures[${i}].path`, path], [`$.pictures[${i}].note`, note]]), ...(doc.tags ?? []).map((tag, i) => [`$.tags[${i}]`, tag])];
  for (const [path, text] of texts) if (text !== undefined && HALF.test(text)) problems.push({ code: "half-character", path, message: "it has half a character, which no file keeps" });
  return problems;
}

/** The most places an episode names. */
export const EPISODE_PLACES_MOST = 100;

/**
 * The places an episode says it uses: `places` of its episode.json, by their
 * ids as its series sees them (ADR-0133). `problem`: why what is there is no list
 * of ids; it then names none. A place that is not there may be named.
 */
export function placesNamed(manifest) {
  const said = manifest?.places;
  if (said === undefined || said === null) return { ids: [], problem: null };
  if (!Array.isArray(said) || said.length > EPISODE_PLACES_MOST || !said.every(isPlaceId) || new Set(said).size < said.length) {
    return { ids: [], problem: `its \`places\` is not a list of the ids of places, each once, at most ${EPISODE_PLACES_MOST}` };
  }
  return { ids: [...said], problem: null };
}
