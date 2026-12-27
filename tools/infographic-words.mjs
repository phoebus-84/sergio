// ---------------------------------------------------------------------------
// The infographic specs of a library that relied on words the renderer drew
// by itself up to Sergio 0.11.0, whatever the spec said. Since then a scene
// says them (packages/infographics/README.md); one that does not is drawn
// without them. `doctor` lists these specs, so that nobody learns it from a
// render. The library is only read.
// ---------------------------------------------------------------------------

import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/** The field of a scene that stands for what each template drew by itself. */
const FIELDS = { title: "eyebrow", comparison: "columns", orbit: "center", commands: "command", timeline: "command" };

/** The scenes of a parsed JSON file that lack their field; none when it is no infographic spec. */
export function scenesWithoutWords(spec) {
  if (spec?.version !== 1 || typeof spec.palette !== "object" || !Array.isArray(spec.scenes)) return [];
  return spec.scenes
    .filter((scene) => Object.hasOwn(FIELDS, scene?.template) && scene[FIELDS[scene.template]] === undefined)
    .map((scene) => ({ id: scene.id, template: scene.template, field: FIELDS[scene.template] }));
}

/** `{ specs: [{ path, scenes }], unread: [path] }`, paths relative to the library. */
export function specsWithoutWords(library) {
  const specs = [];
  const unread = [];
  const seen = new Set();
  const walk = (dir) => {
    let entries;
    try {
      // A channel may be a link to its own folder: followed, each real folder once.
      const real = realpathSync(dir);
      if (seen.has(real)) return;
      seen.add(real);
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      unread.push(relative(library, dir) || ".");
      return;
    }
    for (const entry of entries.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
      const path = join(dir, entry.name);
      let kind = entry;
      if (entry.isSymbolicLink()) {
        try {
          kind = statSync(path);
        } catch {
          continue; // a link to nothing
        }
      }
      if (kind.isDirectory()) walk(path);
      else if (kind.isFile() && entry.name.endsWith(".json")) {
        let text;
        try {
          text = readFileSync(path, "utf-8");
        } catch {
          unread.push(relative(library, path));
          continue;
        }
        if (!text.includes('"palette"') || !text.includes('"scenes"')) continue;
        let spec;
        try {
          spec = JSON.parse(text);
        } catch {
          continue; // the renderer refuses it too
        }
        const scenes = scenesWithoutWords(spec);
        if (scenes.length) specs.push({ path: relative(library, path), scenes });
      }
    }
  };
  walk(library);
  return { specs, unread };
}
