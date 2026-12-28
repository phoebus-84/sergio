// ---------------------------------------------------------------------------
// The infographic specs of a library that relied on words the renderer drew
// by itself up to Sergio 0.11.0, whatever the spec said. Since then a scene
// says them (packages/infographics/README.md); one that does not is drawn
// without them. `doctor` lists these specs, so that nobody learns it from a
// render. The library is only read.
// ---------------------------------------------------------------------------

import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { join, relative } from "node:path";

/** The fields of a scene that stand for what each template drew by itself. */
const FIELDS = { title: ["eyebrow"], comparison: ["columns", "badges"], orbit: ["center"], commands: ["command"], timeline: ["command"] };

/** A comparison's corners were marked by the renderer only where the first item of a column has no tag. */
function tagged(scene) {
  const items = Array.isArray(scene.items) ? scene.items : [];
  return [items[0], items[Math.ceil(items.length / 2)]].every((item) => item?.tag !== undefined);
}

/** Each field a scene of a parsed JSON file lacks; none when it is no infographic spec. */
export function scenesWithoutWords(spec) {
  if (spec?.version !== 1 || typeof spec.palette !== "object" || !Array.isArray(spec.scenes)) return [];
  return spec.scenes
    .filter((scene) => Object.hasOwn(FIELDS, scene?.template))
    .flatMap((scene) => FIELDS[scene.template]
      .filter((field) => scene[field] === undefined && !(field === "badges" && tagged(scene)))
      .map((field) => ({ id: scene.id, template: scene.template, field })));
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
