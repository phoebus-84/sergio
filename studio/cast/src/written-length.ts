// ---------------------------------------------------------------------------
// How long a document is with every alias written out
// ---------------------------------------------------------------------------
// YAML says a thing once and names it many times, and each name is the same
// object. Its length is worked out once and counted at each, so the measure
// costs what the text does and not what it stands for.
// ---------------------------------------------------------------------------

/** About how many characters `doc` is as JSON, but for what is under its own key `but`. Infinity for one that holds itself. */
export function writtenLength(doc: unknown, but?: string): number {
  const known = new Map<object, number>();
  const of = (value: unknown): number => {
    if (typeof value === "string") return value.length + 2;
    if (value === null || typeof value !== "object") return String(value).length;
    const before = known.get(value);
    if (before !== undefined) return before;
    // Met again before it is known, it is inside itself.
    known.set(value, Infinity);
    let length = 2;
    if (Array.isArray(value)) for (const item of value) length += of(item) + 1;
    else for (const [key, item] of Object.entries(value)) if (value !== doc || key !== but) length += key.length + 4 + of(item);
    known.set(value, length);
    return length;
  };
  return of(doc);
}
