// ---------------------------------------------------------------------------
// The kinds of work a model is asked for, and whether a model can do one (ADR-0092)
// ---------------------------------------------------------------------------
// A role is declared once, in model-roles.json, and only when a tool asks for
// that work. Which models satisfy it is computed here from their profiles'
// types, never kept in a list. It says that the types fit and no more: that a
// model does the work well enough for a pipeline is for a proven pairing to say.
// ---------------------------------------------------------------------------

import roles from "./model-roles.json" with { type: "json" };

const freeze = (value) => {
  if (value !== null && typeof value === "object") Object.values(value).forEach(freeze);
  return Object.freeze(value);
};

/** Every kind of work, as declared. */
export const MODEL_ROLES = freeze(roles);

const byId = new Map(MODEL_ROLES.map((role) => [role.id, role]));

/** The kind of work of that id, or null. */
export const modelRole = (id) => byId.get(id) ?? null;

const A = { text: "a text", image: "a picture", video: "a video", audio: "a sound", model3d: "a 3D model", motion: "a motion", splat: "a splat", "posed-frames": "posed frames", "word-timing": "the words' timing" };
const said = ({ kind, role }) => `${A[kind] ?? kind}${role ? ` (${role})` : ""}`;
/** The same thing: of one kind, and for the same use, or neither says what it is for. */
const same = (a, b) => a.kind === b.kind && a.role === b.role;
/** How many of an input one call takes: a list says, anything else is one. */
const holds = (input) => (input.count ? { min: input.count.min ?? 0, max: input.count.max ?? Infinity } : { min: 1, max: 1 });

/**
 * Whether a model's types fit a kind of work: `satisfied`, or not with the
 * `reasons`; and `without`, what the work may give that the model has no
 * place for.
 *
 * - What the work always gives, the model must take, for the same use, and as
 *   many at once as are always given. A text, or a medium, that it may do
 *   without and says no use of is not the one the work is about: it may be what
 *   to avoid.
 * - What the model cannot be called without, the work must always give: one
 *   for each input it needs, and as many as a list of it needs.
 * - What the work may give, the model may lack.
 * - What the work is to have, the model must make. It may make more.
 *
 * Every other limit (seconds, size, shape, characters, files, the most of a
 * list) is of one call's material, not of the kind of work: it is not looked at.
 * Nor are the model's parameters, which are the caller's to choose.
 */
export function satisfies(profile, role) {
  const reasons = [];
  const without = [];
  for (const given of role.gives) {
    const always = given.required ? given.atLeast ?? 1 : 0;
    const places = profile.inputs.filter((input) => same(input, given));
    if (places.length === 0) {
      if (given.required) reasons.push(`it does not take ${said(given)}`);
      else without.push(said(given));
      continue;
    }
    const needed = places.filter((input) => input.required);
    // Each input it needs is filled by something of its own, lists too.
    const least = needed.reduce((sum, input) => sum + Math.max(1, holds(input).min), 0);
    if (least > 0 && !given.required) reasons.push(`it needs ${said(given)}, which the work only may give`);
    else if (least > always) reasons.push(`it needs at least ${least} of ${said(given)}, and the work may give ${always}`);
    if (!given.required) continue;
    const most = places.reduce((sum, input) => sum + holds(input).max, 0);
    if (most < always) reasons.push(`it takes ${most} of ${said(given)} at once, and the work gives at least ${always}`);
    if (needed.length > 0) continue;
    // Only places that may be left empty: one must take as many as are given, and be known to be for this.
    if (given.role === undefined) reasons.push(`it can do without ${said(given)}, and does not say what the one it may take is for`);
    else if (Math.min(...places.map((input) => holds(input).min)) > always) reasons.push(`it takes no fewer than ${Math.min(...places.map((input) => holds(input).min))} of ${said(given)}, and the work may give ${always}`);
  }
  for (const input of profile.inputs) {
    if (input.required && !role.gives.some((given) => same(given, input))) reasons.push(`it needs ${said(input)}, which the work does not give`);
  }
  for (const made of role.makes) if (!profile.outputs.some((output) => same(output, made))) reasons.push(`it does not make ${said(made)}`);
  return { satisfied: reasons.length === 0, reasons, without };
}

/** The ids of the kinds of work a model's types fit. */
export const rolesOf = (profile) => MODEL_ROLES.filter((role) => satisfies(profile, role).satisfied).map((role) => role.id);
