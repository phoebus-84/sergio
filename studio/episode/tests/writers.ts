// What writes in an episode, its series and its channel, each with a library to
// write in and the places it writes at. Hearing and fetching are faked, here,
// and drawing, by fake-sheet.ts.

import { afterAll, beforeAll } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createArchive, licenceFromName, type ArchiveItem, type Provider } from "@av/archive-media";
import { everyPlace } from "../../contracts/scripts/lib/every-place.mjs";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { moveFile } from "@studio/contracts/src/file-history.mjs";
import { fetchIntoWorkspace } from "../src/archive-media.js";
import { writeEditTimeline } from "../src/episode-render.js";
import { sealKit } from "../src/kit-code.js";
import { makeLayoutSheet } from "../src/layout-sheet.js";
import { producedRecord, publishMedia } from "../src/media-output.js";
import { writeNarrationManifest } from "../src/narration-manifest.js";
import { proposeReference } from "../src/references.js";
import { recordSheetReading } from "../src/sheet-review.js";
import { alignTake } from "../src/take-align.js";
import { verifyTake } from "../src/take-verify.js";
import { captureFixture, sealTemplateCode, verifyTemplateCode } from "../src/template-code.js";
import { releaseCodeEpisode, sha256, specEpisode } from "../src/testing.js";
import { compareVersions } from "../src/version-compare.js";

export const REF = { channel: "sample", series: "poetry", episode: "morning" };
const roots: string[] = [];
afterAll(() => roots.forEach((root) => rmSync(root, { recursive: true, force: true })));
export const library = () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "episode-doors-")));
  roots.push(root);
  return root;
};
export const series = (root: string) => join(root, "sample/series/poetry");
export const dir = (root: string) => join(series(root), "episodes/morning");
export const put = (file: string, content: string | Buffer) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
};
export const spec = () => {
  const root = library();
  specEpisode(dir(root), REF);
  return root;
};

function png() {
  const b = Buffer.alloc(64);
  b.writeUInt32BE(0x89504e47, 0); b.writeUInt32BE(0x0d0a1a0a, 4); b.writeUInt32BE(13, 8); b.write("IHDR", 12, "ascii");
  b.writeUInt32BE(3000, 16); b.writeUInt32BE(2000, 20);
  return b;
}
const ITEM: ArchiveItem = {
  provider: "museum", id: "24645", mediaType: "image", title: "The Great Wave", creator: "Hokusai", date: "1830/33", institution: "A Museum",
  landingUrl: "https://museum.example/artworks/24645", fileUrl: "https://files.example/wave.png",
  licence: { ...licenceFromName("pdm")! }, attribution: "«The Great Wave» by Hokusai (1830/33), A Museum. Public domain", raw: { id: 24645 },
};
/** An archive of one picture; `meanwhile` is done as it is fetched. */
function archive(meanwhile: () => unknown = () => undefined) {
  const provider: Provider = { id: "museum", label: "A Museum", mediaTypes: ["image"], hosts: ["museum.example"], downloadHosts: ["files.example"], previewHosts: [], site: "https://museum.example", searchedBy: "words", licences: [], licencePerItem: true, search: async () => [ITEM], item: async () => ITEM };
  const fake = (async () => {
    await meanwhile();
    return new Response(png(), { headers: { "content-type": "image/png" } });
  }) as unknown as typeof fetch;
  return createArchive({ userAgent: "test", registry: [provider], fetch: fake, sleep: async () => undefined });
}
export const fetched = (root: string, meanwhile?: () => unknown) => fetchIntoWorkspace(dir(root), { archive: archive(meanwhile), provider: "museum", id: "24645", name: "wave" });

const hashOf = (bytes: Buffer | string) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
export const heard = (root: string, meanwhile: () => unknown = () => undefined) => verifyTake(dir(root), "one", {
  transcribe: async () => {
    await meanwhile();
    return { text: "A line", model: "test", words: [{ text: "A", start: 0, end: 0.4 }, { text: "line", start: 0.4, end: 0.9 }] };
  },
  now: () => new Date("2026-10-09T18:00:00Z"),
});
export const spoken = () => {
  const root = library();
  put(join(dir(root), "assets/takes/one.wav"), "RIFF");
  put(join(dir(root), "artifacts/narration/takes.json"), JSON.stringify({ takes: [{ id: "one", text: "A line.", language: "en", audio: { path: "assets/takes/one.wav", hash: hashOf("RIFF"), durationSeconds: 1 } }] }));
  return root;
};

const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", ...args]);
export const tone = (path: string, _take: string, seconds: number) => void ffmpeg("-f", "lavfi", "-i", `sine=frequency=300:duration=${seconds}`, "-ar", "24000", "-ac", "1", path);
/** A voice worker that places every word it is given, evenly; `meanwhile` is done as it does. */
export const voice: { url: string; meanwhile: () => unknown } = { url: "", meanwhile: () => undefined };
const worker = createServer((req, res) => {
  let raw = "";
  req.on("data", (chunk) => (raw += chunk));
  req.on("end", async () => {
    await voice.meanwhile();
    const words = String(JSON.parse(raw).text).split(/\s+/).map((text, i) => ({ text: text.replace(/[.,;:!?]/g, ""), start: i * 0.2, end: i * 0.2 + 0.2 }));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ words, model: "a test's", language: "English" }));
  });
});
beforeAll(async () => {
  await new Promise<void>((ready) => worker.listen(0, "127.0.0.1", ready));
  voice.url = `http://127.0.0.1:${(worker.address() as { port: number }).port}`;
});
afterAll(() => worker.close());

const rendered = () => {
  const root = spec();
  writeEditTimeline(dir(root), { episodeRef: REF });
  put(join(dir(root), "output/render-1-abcd1234.mp4"), "fake mp4");
  put(join(dir(root), "output/render-1-abcd1234.report.json"), JSON.stringify({ timeline: { path: "artifacts/edit-timeline.json", hash: sha256(readFileSync(join(dir(root), "artifacts/edit-timeline.json"))) } }));
  put(join(dir(root), "output/current.json"), JSON.stringify({ renderId: "render-1-abcd1234", path: "render-1-abcd1234.mp4" }));
  return root;
};

const sealed = async () => {
  const root = library();
  await releaseCodeEpisode(dir(root), REF);
  return root;
};
/** A release with code that is not sealed yet. */
const unsealed = async () => {
  const root = await sealed();
  const release = join(series(root), "templates/poetry-short/1.0.0");
  for (const role of ["compiler", "validator"]) writeFileSync(join(release, role, "index.ts"), `${readFileSync(join(release, role, "index.ts"), "utf-8")}\n// again\nexport const again = "${role}";\n`);
  // A release an episode pins is not sealed again.
  rmSync(join(dir(root), "episode-spec.json"));
  return root;
};
const KIT = join(dirname(createRequire(import.meta.url).resolve("@studio/series/fixtures/release-code/sample-card/compiler.ts")), "kit");

export const WRITERS: Record<string, { make: () => string | Promise<string>; run: (root: string) => unknown; places: string[]; only?: RegExp; /** Its other files are placed before, by the history function. */ placed?: boolean }> = {
  "the edit timeline": { make: spec, run: (root) => writeEditTimeline(dir(root), { episodeRef: REF }), places: ["artifacts/edit-timeline.json"] },
  "the edit timeline, over another": {
    make: () => {
      const root = spec();
      put(join(dir(root), "artifacts/edit-timeline.json"), "{}\n");
      return root;
    },
    run: (root) => writeEditTimeline(dir(root), { episodeRef: REF }), places: ["artifacts/edit-timeline.ca3d163b.bak.json", "artifacts/edit-timeline.json"],
  },
  "a reference's proposal": {
    make: rendered, run: (root) => proposeReference(dir(root), { episodeRef: REF, referenceId: "morning-v1" }),
    places: ["reviews/references/morning-v1/edit-timeline.json", "reviews/references/morning-v1/episode-spec.json", "reviews/references/morning-v1/proposal.json"],
  },
  "the reading of a sheet": {
    make: async () => {
      const root = spec();
      put(join(series(root), "settings.yaml"), "sheet:\n  approval: auto\n");
      await makeLayoutSheet(dir(root), { episodeRef: REF });
      return root;
    },
    run: (root) => recordSheetReading(dir(root), { episodeRef: REF }, { problems: [] }), places: ["artifacts/layout-sheet/review.json"],
  },
  "the review of a sheet made again, taken away": {
    make: () => {
      const root = spec();
      put(join(dir(root), "artifacts/layout-sheet/review.json"), "{}\n");
      return root;
    },
    // Its pictures are placed by the history function, and are a person's here: what is asked for is the review.
    run: (root) => makeLayoutSheet(dir(root), { episodeRef: REF, by: { writer: "gateway", origin: "human" } }), only: /review\.json$/, placed: true, places: ["artifacts/layout-sheet/review.json"],
  },
  "a take aligned": {
    make: () => {
      const root = library();
      specEpisode(dir(root), REF, { audio: tone });
      return root;
    },
    run: (root) => alignTake(dir(root), { take: "light", language: "en", workerUrl: voice.url }), places: ["artifacts/narration/takes.json", "artifacts/timing/light.json"],
  },
  "two versions compared": {
    make: () => {
      const root = library();
      for (const id of ["render-1-aaaaaaaa", "render-2-bbbbbbbb"]) {
        put(join(dir(root), `output/${id}.mp4`), "");
        ffmpeg("-f", "lavfi", "-i", `color=c=${id.startsWith("render-1") ? "red" : "blue"}:s=64x36:r=10:d=1`, "-pix_fmt", "yuv420p", join(dir(root), `output/${id}.mp4`));
        put(join(dir(root), `output/${id}.report.json`), JSON.stringify({ renderId: id, timeline: { path: "artifacts/edit-timeline.json", hash: sha256("x") }, render: { path: `${id}.mp4`, hash: sha256(readFileSync(join(dir(root), `output/${id}.mp4`))) } }));
      }
      for (const name of ["report.json", "changed.jpg"]) put(join(dir(root), `reviews/compare/render-1-aaaaaaaa--render-2-bbbbbbbb/${name}`), "{}\n");
      return root;
    },
    run: (root) => compareVersions(dir(root), { old: "render-1-aaaaaaaa", new: "render-2-bbbbbbbb", times: [0] }), only: /(report\.json|changed\.jpg)$/,
    places: ["reviews/compare/render-1-aaaaaaaa--render-2-bbbbbbbb/changed.jpg", "reviews/compare/render-1-aaaaaaaa--render-2-bbbbbbbb/report.json"],
  },
  "a take heard": { make: spoken, run: (root) => heard(root), places: ["artifacts/takes/one.verification.json"] },
  "an archive's file": {
    make: () => {
      const root = library();
      mkdirSync(dir(root), { recursive: true });
      put(join(dir(root), "ATTRIBUTIONS.md"), "none\n");
      return root;
    },
    run: (root) => fetched(root), places: ["ATTRIBUTIONS.md", "artifacts/provenance/*.json", "assets/images/wave.png", "assets/images/wave.source.json"],
  },
  "media made here": {
    make: () => {
      const root = library();
      mkdirSync(dir(root), { recursive: true });
      return root;
    },
    run: (root) => publishMedia(dir(root), "assets/images", "made", ".png", {}, async (file) => {
      writeFileSync(file, png());
      const evidenceText = "{}\n";
      const { provider, item, licence, attribution } = {
        provider: { id: "museum", label: "A Museum" }, licence: { id: "public-domain", basis: "PDM-1.0", attributionRequired: false, statement: "Public domain" }, attribution: "A Museum",
        item: { id: "1", title: "Made", landingUrl: "https://museum.example/1", fileUrl: "https://files.example/1.png" },
      };
      return { evidenceText, record: producedRecord(file, "assets/images/made.png", { apiVersion: "studio.video/v1alpha1", kind: "MediaProvenance", provider, item, licence, attribution } as never, evidenceText, { mime: "image/png", width: 3000, height: 2000 }) };
    }),
    places: ["ATTRIBUTIONS.md", "artifacts/provenance/*.json", "assets/images/made.png", "assets/images/made.source.json"],
  },
  "a release's code, sealed": {
    make: unsealed, run: (root) => sealTemplateCode(series(root), "poetry-short", "1.0.0"),
    places: ["<series>/templates/poetry-short/1.0.0/compiler/compiler.cjs", "<series>/templates/poetry-short/1.0.0/series-template.json", "<series>/templates/poetry-short/1.0.0/validator/validator.cjs"],
  },
  "a fixture kept": {
    make: sealed, run: (root) => captureFixture(dir(root), { episodeRef: REF, name: "kept" }), places: ["<series>/templates/poetry-short/1.0.0/fixtures/kept/input.json"],
  },
  "a fixture's golden": {
    make: async () => {
      const root = await sealed();
      await atTheDoors(root, () => captureFixture(dir(root), { episodeRef: REF, name: "kept" }));
      return root;
    },
    run: (root) => verifyTemplateCode(series(root), "poetry-short", "1.0.0", { update: true }), places: ["<series>/templates/poetry-short/1.0.0/fixtures/kept/expected-timeline.json"],
  },
  "a kit, sealed": {
    make: () => {
      const root = library();
      cpSync(KIT, join(root, "sample/kits/sample-card/1.0.0/kit"), { recursive: true });
      return root;
    },
    run: (root) => sealKit({ channelDir: join(root, "sample"), name: "sample-card", version: "1.0.0" }), places: ["sample/kits/sample-card/1.0.0/kit.cjs", "sample/kits/sample-card/1.0.0/kit.json"],
  },
  "a manifest of the narration": {
    make: () => {
      const root = library();
      put(join(dir(root), "artifacts/narration/narration-manifest.json"), "{}\n");
      return root;
    },
    run: (root) => writeNarrationManifest(dir(root), NARRATION), places: ["artifacts/narration/narration-manifest.json"],
  },
};
const NARRATION: Record<string, unknown> = JSON.parse(readFileSync(new URL("../../contracts/fixtures/narration/valid.json", import.meta.url), "utf-8")).manifest;

