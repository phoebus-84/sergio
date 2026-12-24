// ---------------------------------------------------------------------------
// Which model does a piece of work, and why it (ADR-0096)
// ---------------------------------------------------------------------------
// The one place a model is chosen. A tool asks for a kind of work (a role,
// ADR-0092) and gives what was said, wherever it was; the first of these that
// says a model is taken:
//
//   call      the call names it
//   tool      the tool is that model's
//   unit      the unit's pipeline.yaml, or that of what it belongs to
//   pipeline  the unit's pipeline
//   default   the studio's own for that kind of work
//
// What was chosen and cannot be taken is refused, with why and with what
// would do: the next is never taken in its place. It reads no file and asks
// nobody: who calls it gives the models, and what is known of this machine.
// ---------------------------------------------------------------------------

import { MODEL_ROLES, modelRole, satisfies } from "./model-roles.mjs";
import { nameable } from "./nameable.mjs";

export const MODEL_RULES = Object.freeze(["call", "tool", "unit", "pipeline", "default"]);

/**
 * Who does work here with a model that they alone know: a unit or a default
 * names the worker, and what was made says the model when the worker does.
 */
export const WORKERS = Object.freeze([
  Object.freeze({
    id: "local:worker",
    provider: "local",
    roles: Object.freeze(["speech-from-text", "speech-like-a-transcribed-sample", "words-timed"]),
    where: Object.freeze(["this-machine"]),
    note: "the voice worker uses the model it holds, and has not said which",
  }),
]);

const PLACE = { fal: "cloud", codex: "cloud", elevenlabs: "cloud", atlas: "cloud", comfyui: "own-server", local: "this-machine" };
const MODEL_ID = new RegExp(`^(${Object.keys(PLACE).join("|")}):\\S+$`);
/** Who runs a model, by its id. */
export const providerOf = (id) => id.slice(0, id.indexOf(":"));
/** Where a provider's models run, when nothing says it nearer: `cloud` is where they are charged for. */
export const placeOf = (id) => PLACE[providerOf(id)];

/** The ids of what would do a kind of work, but for one: `runs` and `here` as chooseModel's. */
export function wouldDo({ role, models, runs = () => null, here = () => null, but }) {
  const work = modelRole(role);
  return [
    ...models.filter((m) => m.id !== but && satisfies(m, work).satisfied && !runs(m) && !here(m)),
    ...WORKERS.filter((w) => w.id !== but && w.roles.includes(role) && !runs(w) && !here(w)),
  ].map((m) => m.id);
}

/**
 * The model for a kind of work: `{ binding, profile }`, or `{ refused }`.
 *
 * - `choices`: what was said, `{ rule, model, from }` each. The first of the
 *   first rule there is counts, so what is nearest is given first. One with a
 *   `problem` in place of a model could not be read, and is refused as such.
 *   `undeclared` on one says why a model nobody declares may be asked all the
 *   same, and `asItIs` that one whose types do not fit may: both are for what
 *   a call could always do, and the binding says it. `line`: where in its
 *   file, for a model whose name cannot be said.
 * - `models`: the profiles there are; `unusable`: declarations with an error.
 * - `note`: what of the unit was passed over and stops nothing (its pipeline
 *   is not there, a name in `models` is like no kind of work): said beside
 *   what is taken, or that nothing is.
 * - `runs(model)`: why the tool that asks cannot use it, or null.
 * - `here(model)`: why it cannot be used on this machine, or null.
 */
export function chooseModel({ role, choices, models, unusable = [], note, runs = () => null, here = () => null }) {
  const work = modelRole(role);
  if (!work) throw new Error(`there is no kind of work "${role}": it is one of ${MODEL_ROLES.map(({ id }) => id).join(", ")}`);
  const choice = MODEL_RULES.flatMap((rule) => choices.filter((c) => c.rule === rule))[0];
  const refuse = (code, why) => {
    const others = wouldDo({ role, models, runs, here, but: choice?.model });
    return {
      refused: {
        code,
        reason: `${why}. ${others.length > 0 ? `These would do: ${others.join(", ")}` : "No other that is here would do"}`,
        ...(choice ? { rule: choice.rule, ...(choice.from ? { from: choice.from } : {}), ...(choice.model ? { model: choice.model } : {}) } : {}),
      },
    };
  };
  if (!choice) return refuse("none", `no model is chosen for ${role}${note ? ` (${note})` : ""}`);
  const { rule, model: id, from } = choice;
  if (choice.problem !== undefined) return refuse("unreadable", `${from ?? rule} cannot be read for the model of ${role}: ${choice.problem}`);
  const says = `${from ?? { call: "the call", tool: "the tool", unit: "the unit", pipeline: "the pipeline", default: "the studio's default" }[rule]} says ${id} for ${role}`;
  const bind = ({ note: of, ...more }) => {
    const notes = [of, note].filter(Boolean).join("; ");
    return { role, rule, ...(from ? { from } : {}), provider: providerOf(id), ...more, ...(notes ? { note: notes } : {}) };
  };

  const worker = WORKERS.find((w) => w.id === id);
  if (worker) {
    if (!worker.roles.includes(role)) return refuse("does-not-fit", `${says}, and it does other work: ${worker.roles.join(", ")}`);
    if (runs(worker)) return refuse("not-this-tool", `${says}, and ${runs(worker)}`);
    if (here(worker)) return refuse("not-here", `${says}, and it cannot be used here: ${here(worker)}`);
    return { binding: bind({ declared: false, note: worker.note, where: [...worker.where] }), profile: null };
  }

  const profile = models.find((m) => m.id === id);
  if (!profile) {
    const broken = unusable.find((m) => m.id === id);
    if (broken) return refuse("not-found", `${says}, and it cannot be used: ${broken.problems.join("; ")}`);
    if ((rule === "unit" || rule === "pipeline") && !nameable(id, "model")) {
      // What a file holds is said back only when it can be a model's name.
      const { refused: { model: _unsaid, ...refused } } = refuse("not-found", `${from ?? rule}${choice.line ? ` (line ${choice.line})` : ""} says for ${role} a model that is not there, by what cannot be one's name`);
      return { refused };
    }
    if (!choice.undeclared) return refuse("not-found", `${says}, and there is no such model`);
    return { binding: bind({ model: id, declared: false, note: choice.undeclared, where: [PLACE[providerOf(id)]] }), profile: null };
  }
  const { satisfied, reasons } = satisfies(profile, work);
  if (!satisfied && !choice.asItIs) return refuse("does-not-fit", `${says}, and it does other work: ${reasons.join("; ")}`);
  if (runs(profile)) return refuse("not-this-tool", `${says}, and ${runs(profile)}`);
  if (here(profile)) return refuse("not-here", `${says}, and it cannot be used here: ${here(profile)}`);
  return {
    binding: bind({ model: id, ...(profile.revision ? { revision: profile.revision } : {}), declared: true, ...(satisfied ? {} : { note: `its types do not fit ${role}: ${reasons.join("; ")}` }), where: [...profile.where.places] }),
    profile,
  };
}

/** How many letters one word is from another: put in, left out or changed. */
function apart(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}

/** The kinds of work a name that is none may be, misspelt: the nearest, when a letter in four or fewer is off. */
function mayBe(name) {
  const near = MODEL_ROLES.map(({ id }) => ({ id, off: apart(name.toLowerCase(), id) }));
  const least = Math.min(...near.map(({ off }) => off));
  return least > name.length / 4 ? [] : near.filter(({ off }) => off === least).map(({ id }) => id);
}

/**
 * The models a unit's pipeline.yaml (or a pipeline) says, by role: its
 * `models` key, read once for whoever reads such a file. What in it is not a
 * kind of work, or not an id, is a problem of its role and not a choice; of a
 * name that is no kind of work, `mayBe` says which it may be misspelt; none,
 * when it is like none of them. That the model is there and fits
 * is chooseModel's to say. `lineOf(keys)`: the line of the file a key is on,
 * by the keys from `models` that lead to it. What the file holds is said back
 * only when it has the shape of a name (nameable.mjs), and by its line if not.
 */
export function modelsIn(doc, lineOf = () => undefined) {
  const said = doc !== null && typeof doc === "object" && !Array.isArray(doc) ? doc.models : undefined;
  if (said === undefined || said === null) return { models: {}, problems: [] };
  const on = (...keys) => { const line = lineOf(keys); return line === undefined ? "" : ` (line ${line})`; };
  if (typeof said !== "object" || Array.isArray(said)) return { models: {}, problems: [{ role: null, message: `models${on("models")} is a map from a kind of work to a model's id, and here it is not` }] };
  const models = {};
  const problems = [];
  for (const [role, id] of Object.entries(said)) {
    if (!modelRole(role)) {
      const near = mayBe(role);
      problems.push({ role: nameable(role) ? role : "", mayBe: near, message: `models${on("models", role)}: there is no kind of work ${nameable(role) ? `"${role}"` : "of the name given"}: ${near.length > 0 ? `did you mean ${near.join(" or ")}? It` : "it"} is one of ${MODEL_ROLES.map((r) => r.id).join(", ")}` });
    }
    else if (typeof id !== "string" || !MODEL_ID.test(id)) problems.push({ role, message: `models.${role}${on("models", role)}: ${nameable(id, "model") ? `"${id}"` : "the value"} is not a model's id: it is written as pva_list_models gives it, <provider>:<model>` });
    else models[role] = id;
  }
  return { models, problems };
}
