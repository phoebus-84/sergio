// ---------------------------------------------------------------------------
// How much of what a tool says is kept (ADR-0085)
// ---------------------------------------------------------------------------
// The gateway holds a run in memory up to a size, and says what was cut. A
// tool that runs in a process of its own (ADR-0093) has what it says cut
// there, before it is sent: reading a hundred megabytes from another process
// would hold the gateway. The same functions for both, in one order, so that a
// run is the same: the parts that are none said, the library's place on the
// machine taken out, and only then the cut.
// ---------------------------------------------------------------------------

import { realpathSync } from "node:fs";
import { sep } from "node:path";

/** What one run keeps, in characters: an update's words, its details, all its updates, and each half of its result. */
export const MAX_SIZE = Object.freeze({ updateText: 4 * 1024, updateDetails: 16 * 1024, updates: 512 * 1024, content: 1024 * 1024, details: 1024 * 1024, error: 4 * 1024 });

function safeRealpath(place) {
  try {
    return realpathSync(place);
  } catch {
    return null;
  }
}

const asWritten = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * A place on the machine as a text may have it: with either bar where the
 * system's own is `\`, and whole, never the beginning of another's name
 * (`library2`, `library.old`); a sentence may end with it.
 */
export const placeIn = (place) => `${place.split("\\").map(asWritten).join("[\\\\/]")}(?![\\w-]|\\.[\\w-])`;

/** A value whose texts, and the names of its fields, name a file of the library from the library's top, and the library itself as such: where it is on the machine is not said (#255). */
export function withoutLibraryPlace(value, root) {
  // A library at the top of the disk is in every place, and says nothing of any.
  const places = [...new Set([root, safeRealpath(root)])].filter((place) => place && place !== sep).sort((a, b) => b.length - a.length)
    .map((place) => new RegExp(`${placeIn(place)}([\\\\/](?=[^\\s"']))?`, "g"));
  const scrub = (text) => places.reduce((out, place) => out.replace(place, (_whole, bar) => (bar ? "" : "the library")), text);
  const walk = (item) => {
    if (typeof item === "string") return scrub(item);
    if (Array.isArray(item)) return item.map(walk);
    if (item && typeof item === "object") return Object.fromEntries(Object.entries(item).map(([key, inner]) => [scrub(key), walk(inner)]));
    return item;
  };
  return walk(value);
}

/** A value as JSON carries it: what a tool gives may hold what JSON does not, and is then null. */
export function asJson(value) {
  try {
    const text = JSON.stringify(value);
    return text === undefined ? null : JSON.parse(text);
  } catch {
    return null;
  }
}

/** The parts of an answer: each an object that says its type. What a tool put there that is none is left out, and that is said in its place. */
export function partsOf(content) {
  if (!Array.isArray(content)) return [];
  // Each by itself, and a text as it is: one part that JSON does not carry does not take the others with it.
  return Array.from(content, (part) => (part?.type === "text" && typeof part.text === "string" ? { ...asJson({ ...part, text: "" }), type: "text", text: part.text } : asJson(part))).map((part) => {
    if (part && typeof part === "object" && typeof part.type === "string") return part;
    const odd = part === null ? "null" : typeof part === "object" ? "an object of no type" : `a ${typeof part}`;
    return { type: "text", text: `(a part of the answer was left out: it is ${odd})` };
  });
}

export const sizeOf = (value) => (value === undefined ? 0 : JSON.stringify(value).length);

/** A text up to `most`, and how long it was. */
export const shortened = (text, most) => `${text.slice(0, most)}… (cut: ${text.length} characters)`;

/** An update up to its size: its words cut short, details too large left out. `cut` when something was. */
export function boundedUpdate({ text, details }) {
  const long = text !== null && text.length > MAX_SIZE.updateText;
  const large = details !== undefined && sizeOf(details) > MAX_SIZE.updateDetails;
  return { text: long ? shortened(text, MAX_SIZE.updateText) : text, ...(details === undefined || large ? {} : { details }), ...(long || large ? { cut: true } : {}) };
}

/** A result up to its size: its text cut short, a part that is not text left out whole, details too large null. `cut` names which. */
export function boundedAnswer({ content, details }) {
  let left = MAX_SIZE.content;
  const cut = [];
  const kept = [];
  for (const part of content) {
    const text = part.type === "text" && typeof part.text === "string" ? part.text : null;
    // A text longer than what is left is not measured: that would copy it.
    const size = text !== null && text.length > left ? text.length : sizeOf(part);
    if (size <= left) kept.push(part);
    else {
      cut[0] = "content";
      if (text !== null && left > 0) kept.push({ ...part, text: shortened(text, left) });
    }
    left = Math.max(0, left - size);
  }
  const large = sizeOf(details) > MAX_SIZE.details;
  return { content: kept, details: large ? null : details, cut: [...cut, ...(large ? ["details"] : [])] };
}
