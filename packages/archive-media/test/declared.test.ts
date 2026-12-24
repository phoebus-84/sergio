// What each provider declares of itself, which whoever lists them shows, is what its code gives: every provider answers a
// sample here, and one added without a sample fails.

import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createArchive } from "../src/archive.js";
import { licenceKind } from "../src/licence.js";
import { PROVIDERS } from "../src/providers/index.js";
import type { Http, MediaType, Provider } from "../src/types.js";

const recorded = (name: string): unknown => JSON.parse(readFileSync(join(__dirname, "fixtures", `${name}.json`), "utf-8"));
const BY = "https://creativecommons.org/licenses/by/4.0/";
const openverse = { "https://api.openverse.org/v1/images/": recorded("openverse-search") };
const commons = { "https://commons.wikimedia.org/": recorded("commons-search") };
const icons = { icons: ["noto:cat", "mdi:cat"], collections: { noto: { name: "Noto", license: { spdx: "Apache-2.0" } }, mdi: { name: "Material", license: { spdx: "CC-BY-4.0", url: BY } } } };
const inat = (license_code: string, id: number) => ({ id, license_code, url: `https://inaturalist-open-data.s3.amazonaws.com/photos/${id}/square.jpg` });

/** What each answers a search, by how the address asked begins. */
const SAMPLES: Record<string, Partial<Record<MediaType, Record<string, unknown>>>> = {
  aic: { image: { "https://api.artic.edu/": recorded("aic-search") } },
  met: { image: { "https://collectionapi.metmuseum.org/public/collection/v1.1/search": recorded("met-search"), "https://collectionapi.metmuseum.org/public/collection/v1/objects/": recorded("met-item") } },
  cleveland: { image: { "https://openaccess-api.clevelandart.org/": recorded("cma-search") } },
  commons: { image: commons, audio: { "https://commons.wikimedia.org/": recorded("commons-audio-search") } },
  nasa: { image: { "https://images-api.nasa.gov/search": recorded("nasa-search") } },
  "internet-archive": { video: { "https://archive.org/": recorded("ia-search") } },
  openverse: { image: openverse, audio: { "https://api.openverse.org/v1/audio/": recorded("openverse-audio-search") } },
  freesound: { audio: { "https://freesound.org/": { results: [{ id: 1, name: "Wind", license: BY, duration: 3, previews: { "preview-hq-ogg": "https://cdn.freesound.org/1.ogg", "preview-lq-mp3": "https://cdn.freesound.org/1.mp3" } }] } } },
  pexels: {
    image: { "https://api.pexels.com/v1/": { photos: [{ id: 1, src: { original: "https://images.pexels.com/1.jpg", medium: "https://images.pexels.com/1m.jpg" } }] } },
    video: { "https://api.pexels.com/videos/": { videos: [{ id: 2, image: "https://images.pexels.com/2.jpg", video_files: [] }] } },
  },
  pixabay: {
    image: { "https://pixabay.com/api/": { hits: [{ id: 1, previewURL: "https://cdn.pixabay.com/1.jpg", largeImageURL: "https://pixabay.com/get/1.jpg" }] } },
    video: { "https://pixabay.com/api/videos/": { hits: [{ id: 2, videos: { tiny: { url: "https://cdn.pixabay.com/2.mp4", thumbnail: "https://cdn.pixabay.com/2.jpg" } } }] } },
  },
  unsplash: { image: { "https://api.unsplash.com/": { results: [{ id: "a", urls: { full: "https://images.unsplash.com/a", small: "https://images.unsplash.com/a?w=400" } }] } } },
  coverr: { video: { "https://api.coverr.co/": { hits: [{ id: "a", thumbnail: "https://cdn.coverr.co/a.jpg", urls: { mp4: "https://cdn.coverr.co/a.mp4" } }] } } },
  smithsonian: { image: { "https://api.si.edu/": { response: { rows: [{ id: "a", content: { descriptiveNonRepeating: { online_media: { media: [{ type: "Images", usage: { access: "CC0" }, content: "https://ids.si.edu/a", thumbnail: "https://ids.si.edu/a?max=200" }] } } } }] } } } },
  wellcome: { image: { "https://api.wellcomecollection.org/": { results: [{ id: "a", locations: [{ url: "https://iiif.wellcomecollection.org/image/a/info.json", license: { id: "cc-by", url: BY } }] }] } } },
  rijksmuseum: { image: {
    "https://data.rijksmuseum.nl/search": { orderedItems: [{ id: "https://id.rijksmuseum.nl/1" }] }, "https://id.rijksmuseum.nl/1": { shows: [{ id: "https://id.rijksmuseum.nl/v" }] },
    "https://id.rijksmuseum.nl/v": { subject_to: [{ classified_as: [{ id: "https://creativecommons.org/publicdomain/mark/1.0/" }] }], digitally_shown_by: [{ id: "https://id.rijksmuseum.nl/d" }] },
    "https://id.rijksmuseum.nl/d": { access_point: [{ id: "https://iiif.micr.io/x/full/max/0/default.jpg" }] },
  } },
  inaturalist: { image: { "https://api.inaturalist.org/": { results: [{ id: 1, photos: [inat("cc0", 2), inat("cc-by", 3)] }] } } },
  jamendo: { audio: { "https://api.jamendo.com/": { headers: { status: "success" }, results: [{ id: "1", audiodownload_allowed: true, audiodownload: "https://storage.jamendo.com/1.mp3", image: "https://usercontent.jamendo.com/1.jpg", license_ccurl: BY }] } } },
  ccmixter: { audio: { "https://ccmixter.org/": [{ upload_id: 1, license_url: BY, files: [{ file_format_info: { mime_type: "audio/mpeg" }, download_url: "https://ccmixter.org/1.mp3" }] }] } },
  iconify: { image: { "https://api.iconify.design/": icons } },
  emoji: { image: { "https://api.iconify.design/": icons, "https://googlefonts.github.io/": { icons: [{ codepoint: "1f408", name: "cat", tags: ["cat"] }] } } },
  lottie: { video: { "https://graphql.lottiefiles.com/": { data: { searchPublicAnimations: { edges: [{ node: { id: 1, videoUrl: "https://assets.lottiefiles.com/1.mp4", imageUrl: "https://assets.lottiefiles.com/1.png" } }] } } } } },
  mapillary: { image: { "https://graph.mapillary.com/": { data: [{ id: "1", thumb_original_url: "https://scontent.fbcdn.net/1.jpg" }] } } },
  polyhaven: { image: { "https://api.polyhaven.com/search": { results: [{ slug: "brick" }] }, "https://api.polyhaven.com/assets": { brick: { type: 1, name: "Brick" } } } },
  ambientcg: { image: { "https://ambientcg.com/": { assets: [{ id: "Wood096", type: "material", thumbnails: { "512-PNG": "https://acg-media.struffelproductions.com/1.png" } }] } } },
  fontsource: { font: { "https://api.fontsource.org/": [{ id: "lora", family: "cat", category: "serif", subsets: ["latin"], weights: [400], styles: ["normal"], license: "OFL-1.1" }] } },
  illustrations: { image: { ...openverse, ...commons } },
};
/** Those with no picture to choose by, each with why: a new one is written here on purpose. */
const NONE: Record<string, string> = {
  freesound: "its previews are sounds", ccmixter: "its answer has none", mapillary: "its answer has only the whole picture", fontsource: "a font has none",
};

async function found(provider: Provider) {
  const items = await Promise.all(Object.entries(SAMPLES[provider.id]!).map(([mediaType, answers]) => {
    const http: Http = { userAgent: "test", json: async (url) => {
      const hit = Object.keys(answers).filter((start) => url.startsWith(start)).sort((a, b) => b.length - a.length)[0];
      if (!hit) throw new Error(`the sample has no answer for ${url}`);
      return structuredClone(answers[hit]);
    } };
    return provider.search(provider.searchedBy === "place" ? "41.9,12.5" : "cat", { mediaType: mediaType as MediaType, limit: 5 }, http, "a-key-for-tests");
  }));
  return items.flat();
}
const under = (host: string, hosts: readonly string[]) => hosts.some((one) => host === one || (one.startsWith(".") && host.endsWith(one)));

it("each provider has a sample, and each sample a provider", () => {
  expect(Object.keys(SAMPLES).sort()).toEqual(PROVIDERS.map((p) => p.id).sort());
});

describe.each(PROVIDERS.map((p) => [p.id, p] as const))("%s", (id, provider) => {
  it("gives media, licences and previews as it declares", async () => {
    const items = await found(provider);
    expect(items.length).toBeGreaterThan(0);
    for (const item of items) {
      expect(provider.mediaTypes).toContain(item.mediaType);
      const kind = licenceKind(item.licence);
      if (kind === "unknown") expect(provider.licencePerItem, "only an item that says its own can say none").toBe(true);
      else expect(provider.licences).toContain(kind);
      const preview = item.previewUrl ?? item.clientPreviewUrl;
      if (preview && !NONE[id]) expect(under(new URL(preview).hostname, provider.previewHosts), preview).toBe(true);
    }
    // One that shows pictures shows one in its sample, and one that shows none declares no host.
    expect([provider.previewHosts.length > 0, items.some((item) => item.previewUrl ?? item.clientPreviewUrl) && id !== "freesound"]).toEqual([!NONE[id], !NONE[id]]);
  });

  it("names its site, and one licence when it gives always the same", () => {
    expect(new URL(provider.site).protocol).toBe("https:");
    expect(provider.licences.length).toBeGreaterThan(0);
    if (!provider.licencePerItem) expect(provider.licences).toHaveLength(1);
    for (const host of provider.previewHosts) expect(host).toMatch(/^\.?([a-z0-9-]+\.)+[a-z]+$/);
  });
});

it("an archive lists them as they declare themselves, with the key each needs and whether it is there", () => {
  const listed = createArchive({ userAgent: "test", env: { PEXELS_API_KEY: "k" } }).providers();
  expect(listed.map((one) => one.id)).toEqual(PROVIDERS.map((p) => p.id));
  for (const provider of PROVIDERS) {
    const { id, label, site, mediaTypes, searchedBy, licences, licencePerItem } = provider;
    const enabled = !provider.keyEnv || id === "pexels";
    expect(listed.find((one) => one.id === id)).toEqual({ id, label, site, mediaTypes, searchedBy, licences, licencePerItem, previews: !NONE[id], enabled, ...(provider.keyEnv ? { keyEnv: provider.keyEnv } : {}), ...(enabled ? {} : { reason: `needs ${provider.keyEnv}` }) });
  }
});
