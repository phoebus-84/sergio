// Renders the sections of the episode it is given, and is killed as it does:
// it says each piece it is about to draw, and waits there for ever at the one
// it is told to.
import { renderSections } from "../src/sections.js";
import { fakeSegments } from "./fake-segments.js";
import { REF } from "./sectioned.js";

const [dir, stopAt] = process.argv.slice(2) as [string, string];
let drawn = 0;
const { open } = fakeSegments(async () => {
  drawn += 1;
  if (drawn < Number(stopAt)) return;
  process.stdout.write("drawing\n");
  await new Promise(() => setInterval(() => undefined, 1000));
});
await renderSections(dir, { episodeRef: REF, sections: ["cat"], force: true, env: {}, open });
