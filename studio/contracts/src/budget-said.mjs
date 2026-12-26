// ---------------------------------------------------------------------------
// What a settings.yaml says of a budget, and whose that is to change (ADR-0115)
// ---------------------------------------------------------------------------
// A budget is a person's in every settings.yaml of a channel or a film, of a
// level or of any other folder: one set aside is a level again when a person
// renames it. Who writes for the agent asks this, whichever way it writes: the
// gateway's routes (operator-files.ts), and every tool, by the doors and by the
// history function.
// ---------------------------------------------------------------------------

import { readFileSync } from "node:fs";
import { canonicalJson } from "./receipt.mjs";

/** Only blank lines and `#` comments (a BOM and CRLF allowed): settings that declare nothing. */
export const declaresNothing = (text) => text.replace(/^\uFEFF/, "").split(/\r?\n/).every((line) => /^\s*(#.*)?$/.test(line));

/**
 * What the text of a settings.yaml (null: there is none) says of a budget, to
 * tell whether a change of the file changes it: null for nothing, else the
 * whole `budget` in one spelling, or `unreadable`. Whether it is a budget that
 * holds is `resolveBudgetEnvelope`'s to say.
 */
export function budgetSaid(text, parse) {
  if (text === null || declaresNothing(text)) return null;
  try {
    const doc = parse(text);
    return doc && typeof doc === "object" && doc.budget !== undefined && doc.budget !== null ? canonicalJson(doc.budget) : null;
  } catch {
    return "unreadable";
  }
}

/** One for the process, however many copies of this module are loaded in it. */
const shared = (globalThis[Symbol.for("@studio/contracts/settings")] ??= { parse: undefined });

/** The reader of YAML that the process has: contracts carries none. @studio/runtime says it, which every tool and the gateway load. */
export const readsSettingsBy = (parse) => void (shared.parse = parse);

/** With none said: a text in which no budget can be spelled sets none, and of any other it cannot be told. */
const withNone = (text) => {
  if (/budget|\\/i.test(text)) throw new Error("no reader of YAML was given");
  return null;
};

/**
 * Why the agent may not have the settings.yaml called `named` say `now` where
 * it says `was` (null: there is none; `now` undefined: not known, a program
 * writes it): the budget it sets would be another. Null when it is the same.
 */
export function budgetChange(named, was, now, parse = shared.parse ?? withNone) {
  const would = now === undefined ? undefined : budgetSaid(now, parse);
  if (budgetSaid(was, parse) === would) return null;
  const why = would === undefined ? "would be written by a program, so what budget it sets cannot be told before"
    : would === "unreadable" ? "would not be readable as settings, so what budget it sets could not be told" : "would change the budget it sets, or that it sets none";
  return `${named} ${why} (ADR-0115): what may be spent is a person's to say, not the agent's. Nothing was changed`;
}

/** The text of a settings.yaml as it is on the disk now; null when there is none, and what is no settings when it cannot be read. */
export function settingsNow(file) {
  try {
    return readFileSync(file, "utf-8");
  } catch (error) {
    return error.code === "ENOENT" || error.code === "ENOTDIR" ? null : ": unreadable: [";
  }
}
