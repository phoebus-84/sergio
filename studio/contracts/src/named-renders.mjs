// ---------------------------------------------------------------------------
// The renders that a series' references name
// ---------------------------------------------------------------------------
// A reference of a series that is not withdrawn names an episode's render and
// its report by their path in the episode (series-references.mjs): they are the
// reference's, there or not. Told here from the descriptors alone, for whoever
// reads them: file-place.mjs, and the thread that looks at a library
// (look-thread.mjs), each by its own way to the disk.
// ---------------------------------------------------------------------------

import { guardedName } from "./engine-records.mjs";

/** The descriptors among a `references` folder's names that count: none withdrawn. */
export const standing = (entries) => entries.filter((entry) =>
  entry.endsWith(".json") && !entry.endsWith(".withdrawal.json") && !entries.includes(entry.replace(/\.json$/, ".withdrawal.json")));

/** What the descriptors, as text, name: the renders and reports of each episode, by its name, sorted; names folded with `folds`. One that cannot be read names nothing. */
export function namedBy(descriptors, folds) {
  const fold = (name) => (folds ? guardedName(name) : name);
  const found = new Map();
  for (const text of descriptors) {
    let reference;
    try {
      reference = JSON.parse(text);
    } catch {
      continue;
    }
    if (typeof reference?.episodeRef?.episode !== "string") continue;
    const episode = fold(reference.episodeRef.episode);
    for (const named of [reference.render?.path, reference.report?.path]) {
      const [folder, name, ...more] = typeof named === "string" ? fold(named).split("/") : [];
      if (folder !== "output" || !name || more.length > 0 || !(name.endsWith(".mp4") || name.endsWith(".report.json"))) continue;
      found.set(episode, new Set([...(found.get(episode) ?? []), name]));
    }
  }
  return new Map([...found].map(([episode, names]) => [episode, [...names].sort()]));
}
