// A kit of the channel that plays a sound of its own: it is on no track, so an
// episode's cut has it not, and the assembly names the item.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cpSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assembleEpisodeCut } from "../src/cut-assemble.js";
import { sealKit } from "../src/kit-code.js";
import { renderSections } from "../src/sections.js";
import { sealTemplateCode } from "../src/template-code.js";
import { editSpec, releaseCodeEpisode } from "../src/testing.js";
import { fakeSegments } from "./fake-segments.js";
import { dirOf, REF, seriesOf } from "./sectioned.js";

vi.setConfig({ testTimeout: 60_000 });
vi.mock("../src/sheet-review.js", () => ({ requireSheetReview: () => undefined }));
// The frames are small, whatever the release's picture is.
vi.mock("../src/section-draw.js", async (importOriginal) => ({ ...await importOriginal<object>(), wrongPicture: async () => null }));

const FIXTURES = dirname(createRequire(import.meta.url).resolve("@studio/series/fixtures/release-code/sample-card/compiler.ts"));
let root: string;
beforeEach(() => { root = realpathSync(mkdtempSync(join(tmpdir(), "cut-own-sound-"))); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

/** The episode with the sample card, which plays a sound of its own or does not. */
async function carded(sounding: boolean) {
  const [dir, channelDir] = [dirOf(root), join(root, REF.channel)];
  const { releaseDir } = await releaseCodeEpisode(dir, REF);
  const kit = join(channelDir, "kits", "sample-card", "1.0.0", "kit");
  cpSync(join(FIXTURES, "kit"), kit, { recursive: true });
  if (sounding) {
    const file = join(kit, "index.tsx");
    const text = readFileSync(file, "utf-8");
    const with_ = text.replace(/(\n\s*)(version:)/, "$1sound: true,$1$2");
    expect(with_).not.toBe(text);
    writeFileSync(file, with_);
  }
  await sealKit({ channelDir, name: "sample-card", version: "1.0.0" });
  cpSync(join(releaseDir, "compiler", "index.ts"), join(releaseDir, "compiler", "base.ts"));
  cpSync(join(FIXTURES, "compiler.ts"), join(releaseDir, "compiler", "index.ts"));
  const file = join(releaseDir, "series-template.json");
  const manifest = JSON.parse(readFileSync(file, "utf-8"));
  manifest.kits = [{ name: "sample-card", version: "1.0.0", level: "channel" }];
  delete manifest.validator;
  rmSync(join(releaseDir, "validator"), { recursive: true });
  writeFileSync(file, JSON.stringify(manifest));
  const spec = join(dir, "episode-spec.json");
  renameSync(spec, `${spec}.aside`);
  const sealed = await sealTemplateCode(seriesOf(root), "poetry-short", "1.0.0");
  renameSync(`${spec}.aside`, spec);
  editSpec(dir, (doc) => { doc.template.hash = sealed.hash; });
  const { failed } = await renderSections(dir, { episodeRef: REF, env: {}, open: fakeSegments().open });
  expect(failed).toEqual([]);
  return assembleEpisodeCut(root, REF);
}

it("is named, by its item, as missing from the cut", async () => {
  const { notLaid } = await carded(true);
  expect(notLaid[0]).toMatchObject({ code: "own-sound", items: [expect.any(String)], message: expect.stringMatching(/missing from the cut/) });
});

it("and a kit that plays none is not", async () => {
  expect((await carded(false)).notLaid.map(({ code }) => code)).not.toContain("own-sound");
});
