// ---------------------------------------------------------------------------
// Where a library's pipelines are read, nearest first (#253, ADR-0066)
// ---------------------------------------------------------------------------
// A unit's pipeline is looked for in the built-in folder, then the
// `pipelines/` folders of the library, the unit's project (a channel or a
// film) and its series (a scene, for a film's scenes and shots): the nearest
// declaration of an id wins. Each folder here declares the same id at its
// own version, so the version read says which folder won.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

const ID = "placed";

function manifest(version: string): string {
  return JSON.stringify({
    pipeline: {
      id: ID, version, description: `the one at ${version}`,
      stages: [{ id: "brief", name: "Brief", type: "editorial", description: "Brief", inputs: [], outputs: [],
        gates: { autopilot: true, review: "none", retry_on_failure: 0 }, depends_on: [] }],
    },
  });
}

async function place(dir: string, version: string): Promise<void> {
  await mkdir(join(dir, "pipelines"), { recursive: true });
  await writeFile(join(dir, "pipelines", `${ID}.yaml`), manifest(version));
}

/** A library with a channel and its series, a film and its scene, each declaring the pipeline. */
async function library() {
  const root = await mkdtemp(join(tmpdir(), "pipeline-places-"));
  roots.push(root);
  const builtin = join(root, "..", `${root.split(/[\\/]/).pop()}-builtin`);
  await mkdir(builtin, { recursive: true });
  roots.push(builtin);
  await writeFile(join(builtin, `${ID}.yaml`), manifest("0.0.1"));
  await place(root, "1.0.0");
  await place(join(root, "chan"), "2.0.0");
  await place(join(root, "chan", "series", "show"), "3.0.0");
  await mkdir(join(root, "chan", "series", "show", "episodes", "ep"), { recursive: true });
  await mkdir(join(root, "a-film"), { recursive: true });
  await writeFile(join(root, "a-film", "film.yaml"), "title: A film\n");
  await place(join(root, "a-film"), "4.0.0");
  await place(join(root, "a-film", "scenes", "010-shore"), "5.0.0");
  await mkdir(join(root, "a-film", "scenes", "010-shore", "shots", "020-gull"), { recursive: true });
  return { root, builtin };
}

describe("a manifest no unit reads any more (#253)", () => {
  it("is named, with the pipelines/ folder nearest to it, and one where it is read is not", async () => {
    const { root } = await library();
    // Read: in a pipelines/ folder at each level, deep inside one too.
    await mkdir(join(root, "pipelines", "kept"), { recursive: true });
    await writeFile(join(root, "pipelines", "kept", "deep.yaml"), manifest("1.1.0").replace(`"${ID}"`, '"deep"'));
    // Not read any more: an episode's own folder, a scene's shot, a loose file in a channel, one at the root.
    const loose = (id: string) => manifest("9.0.0").replace(`"${ID}"`, `"${id}"`);
    await writeFile(join(root, "chan", "series", "show", "episodes", "ep", "own.yaml"), loose("own"));
    await writeFile(join(root, "a-film", "scenes", "010-shore", "shots", "020-gull", "shot.yaml"), loose("shot-own"));
    await mkdir(join(root, "chan", "old"), { recursive: true });
    await writeFile(join(root, "chan", "old", "legacy.yml"), loose("legacy"));
    await writeFile(join(root, "stray.yaml"), loose("stray"));
    // Not a pipeline: no pipeline.id, or one that does not meet the schema.
    await writeFile(join(root, "chan", "settings.yaml"), "budget: 3\n");
    await writeFile(join(root, "chan", "broken.yaml"), JSON.stringify({ pipeline: { id: "broken" } }));

    const { misplacedPipelines, misplacedPipelineWarnings } = await import("../../../src/pipeline/fs-loader.js");
    const found = await misplacedPipelines(root);
    expect(found).toEqual([
      { file: join("a-film", "scenes", "010-shore", "shots", "020-gull", "shot.yaml"), id: "shot-own", moveTo: join("a-film", "scenes", "010-shore", "pipelines") },
      { file: join("chan", "old", "legacy.yml"), id: "legacy", moveTo: join("chan", "pipelines") },
      { file: join("chan", "series", "show", "episodes", "ep", "own.yaml"), id: "own", moveTo: join("chan", "series", "show", "pipelines") },
      { file: "stray.yaml", id: "stray", moveTo: "pipelines" },
    ]);
    expect(misplacedPipelineWarnings(found)[3]).toBe(
      'pipeline "stray" in stray.yaml is not read: a library\'s pipelines are read from pipelines/ folders only (ADR-0066); move it to pipelines/',
    );
  });
});
