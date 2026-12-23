// ---------------------------------------------------------------------------
// How much of what a tool says is kept (ADR-0085)
// ---------------------------------------------------------------------------
// The gateway holds a run in memory up to a size, and says what was cut. A
// tool that runs in a process of its own (ADR-0093) has what it says cut
// there, before it is sent: reading a hundred megabytes from another process
// would hold the gateway. One function for both, so that a run is the same.
// ---------------------------------------------------------------------------

/** What one run keeps, in characters: an update's words, its details, all its updates, and each half of its result. */
export const MAX_SIZE = Object.freeze({ updateText: 4 * 1024, updateDetails: 16 * 1024, updates: 512 * 1024, content: 1024 * 1024, details: 1024 * 1024, error: 4 * 1024 });

export const sizeOf = (value) => (value === undefined ? 0 : JSON.stringify(value).length);

/**
 * A text up to `most`, and how long it was. `places` are texts replaced later
 * wherever they are whole (the library's place on the machine): one the cut
 * would go through is left out whole, or its first half would be said.
 */
export function shortened(text, most, places = []) {
  let end = most;
  for (const place of places) {
    const from = text.lastIndexOf(place, most - 1);
    if (from >= 0 && from + place.length > most) end = Math.min(end, from);
  }
  return `${text.slice(0, end)}… (cut: ${text.length} characters)`;
}

/** An update up to its size: its words cut short, details too large left out. `cut` when something was. */
export function boundedUpdate({ text, details }, places) {
  const long = text !== null && text.length > MAX_SIZE.updateText;
  const large = details !== undefined && sizeOf(details) > MAX_SIZE.updateDetails;
  return { text: long ? shortened(text, MAX_SIZE.updateText, places) : text, ...(details === undefined || large ? {} : { details }), ...(long || large ? { cut: true } : {}) };
}

/** A result up to its size: its text cut short, a part that is not text left out whole, details too large null. `cut` names which. */
export function boundedAnswer({ content, details }, places) {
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
      if (text !== null && left > 0) kept.push({ ...part, text: shortened(text, left, places) });
    }
    left = Math.max(0, left - size);
  }
  const large = sizeOf(details) > MAX_SIZE.details;
  return { content: kept, details: large ? null : details, cut: [...cut, ...(large ? ["details"] : [])] };
}
