// An untitled unit is named by its slug in pva_film's tree, as in the
// gateway's answers (#207): the tree's title is null when the manifest has
// none, and the line says the slug alone, never "null".

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm, createScene, createShot } from "@studio/film";
import { registerFilmTools } from "../src/film-tools.js";

let root: string;
const previous = process.env.AVG_LIBRARY_ROOT;
beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), "film-untitled-"));
  process.env.AVG_LIBRARY_ROOT = root;
  createFilm(root, { slug: "first-light", title: "placeholder", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "first-light", slug: "010-dawn", title: "placeholder" });
  createShot(root, { film: "first-light", scene: "010-dawn", slug: "010-sun-rises", title: "placeholder", source: "generated" });
  createShot(root, { film: "first-light", scene: "010-dawn", slug: "020-gulls", title: "Gulls", source: "generated" });
  for (const file of [
    join(root, "first-light", "film.yaml"),
    join(root, "first-light", "scenes", "010-dawn", "scene.yaml"),
    join(root, "first-light", "scenes", "010-dawn", "shots", "010-sun-rises", "shot.yaml"),
  ]) writeFileSync(file, readFileSync(file, "utf-8").replace(/^title:.*$/m, ""));
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  if (previous === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = previous;
});

describe("pva_film with untitled units (#207)", () => {
  it("names each by its slug alone, and a titled one by its slug and title", async () => {
    const registered = new Map<string, any>();
    registerFilmTools({ registerTool: (t: { name: string }) => registered.set(t.name, t) } as never);
    const result = await registered.get("pva_film")!.execute("call", { film: "first-light" });
    const text = result.content[0].text as string;
    expect(text).not.toMatch(/null|First Light|Sun Rises/);
    expect(text.split("\n")[0]).toMatch(/^first-light — /);
    expect(text).toMatch(/ 010-sun-rises · /);
    expect(text).toMatch(/ 020-gulls — Gulls · /);
    expect(result.details.tree.title).toBeNull();
  });
});
