// ---------------------------------------------------------------------------
// A unit's title, and the name a client shows for it (#207)
// ---------------------------------------------------------------------------
// One rule for every route that answers a unit's title (a film, a scene, a
// shot; a channel, a series, an episode), and for the film's tree: the title
// its manifest (film.yaml, scene.yaml, shot.yaml; channel.json, series.json,
// episode.json) holds, when it is a string with something in it; otherwise
// null. A unit had two names before: its slug in the film routes, its slug in
// words ("First Light") in the library's lists.
//
// A client shows `unitName`: the title, or the slug when there is none.
// ---------------------------------------------------------------------------

/**
 * The title a unit's manifest holds, or null when it holds none.
 * @param {unknown} manifest the parsed manifest, or null when there is none
 * @returns {string | null}
 */
export function unitTitle(manifest) {
  if (manifest === null || typeof manifest !== "object" || Array.isArray(manifest)) return null;
  const { title } = /** @type {{ title?: unknown }} */ (manifest);
  return typeof title === "string" && title.trim() !== "" ? title : null;
}

/**
 * The name a client shows for a unit: its title, else its slug.
 * @param {{ slug: string; title: string | null | undefined }} unit
 * @returns {string}
 */
export function unitName(unit) {
  return unit.title ?? unit.slug;
}
