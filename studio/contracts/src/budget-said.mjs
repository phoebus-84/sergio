// ---------------------------------------------------------------------------
// What a settings.yaml says of a budget, and whose that is to change (ADR-0115)
// ---------------------------------------------------------------------------
// A budget is a person's in every settings.yaml of a channel or a film, of a
// level or of any other folder: one set aside is a level again when a person
// renames it. Who writes for the agent asks this, whichever way it writes: the
// gateway's routes (operator-files.ts), and every tool, by the doors and by the
// history function.
// ---------------------------------------------------------------------------

import { NotRegularFile } from "./disk.mjs";
import { canonicalJson } from "./receipt.mjs";
import { FileTooLarge, readRegularFileSync } from "./regular-file.mjs";

/** The longest settings.yaml that is read to judge a change: any is a few lines. */
const SETTINGS_LONGEST = 1024 * 1024;
/** The text of a settings.yaml, for who judges a change by it: of a regular file no longer than one is, or it throws (regular-file.mjs). */
export const readSettingsSync = (file) => readRegularFileSync(file, { maxBytes: SETTINGS_LONGEST }).toString("utf-8");
/** Whether what is at the place of a settings.yaml is there and is not one: no regular file, or longer than any. */
export function isNoSettings(file) {
  try {
    readSettingsSync(file);
    return false;
  } catch (error) {
    return error instanceof NotRegularFile || error instanceof FileTooLarge;
  }
}
/** What is said of it to who may not change it. */
export const NO_SETTINGS = "is no regular file, or is larger than any settings: what it sets cannot be told, so it is a person's to put right, not the agent's (ADR-0073). Nothing was changed";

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

/**
 * Say the reader of YAML that the process has: contracts carries none. Who
 * writes for the agent says it where it is loaded: run-context.ts of
 * @studio/agent, which every tool is registered through, and @studio/runtime,
 * which the gateway's routes read budgets by. With none said, no settings.yaml
 * that says anything is the agent's to write.
 */
export const readsSettingsBy = (parse) => void (shared.parse = parse);
/** The one that was said; undefined when none was. */
export const readsSettings = () => shared.parse;

/** The text of what is to be written, as it will be read: of bytes, whatever holds them. */
export const textHeld = (content) => (ArrayBuffer.isView(content) ? Buffer.from(content.buffer, content.byteOffset, content.byteLength).toString("utf-8") : String(content));

/**
 * Why the agent may not have the settings.yaml called `named` say `now` where
 * it says `was` (null: there is none; `now` undefined: not known, a program
 * writes it): the budget it sets would be another, or could not be told, which
 * is never the same as before. Null when it is the same.
 */
export function budgetChange(named, was, now, parse = shared.parse) {
  const read = parse ?? (() => { throw new Error("no reader of YAML was given"); });
  const would = now === undefined ? undefined : budgetSaid(now, read);
  if (would !== undefined && would !== "unreadable" && budgetSaid(was, read) === would) return null;
  const why = would === undefined ? "would be written by a program, so what budget it sets cannot be told before"
    : would !== "unreadable" ? "would change the budget it sets, or that it sets none"
      : parse ? "would not be readable as settings, so what budget it sets could not be told"
        : "was not read, as the engine was given nothing here to read it by (a fault of the engine's, to be reported), so what budget it sets cannot be told";
  return `${named} ${why} (ADR-0115): what may be spent is a person's to say, not the agent's. Nothing was changed`;
}

/** The text of a settings.yaml as it is on the disk now; null when there is none, and what is no settings when it cannot be read. */
export function settingsNow(file) {
  try {
    return readSettingsSync(file);
  } catch (error) {
    return error.code === "ENOENT" || error.code === "ENOTDIR" ? null : ": unreadable: [";
  }
}
