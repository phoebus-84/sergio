// The archives there are, as one list made from what each provider declares, and the clients the tools, the list and the
// previews share (ADR-0109). No provider is asked: a test's own `fetch` answers.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ArchiveError, NOT_DRAWN, NotDrawn, PROVIDERS as MEDIA, type NotDrawnWhy } from "@av/archive-media";
import { PROVIDERS as STILLS, StillsError } from "@av/reference-stills";
import { fakePicture, filmGrabFetch } from "@av/reference-stills/testing";
import { ARCHIVE_KEY_NAMES } from "@studio/contracts/src/provider-keys.mjs";
import { validateArchives } from "@studio/contracts/src/archives.mjs";
import archivesSchema from "@studio/contracts/schemas/v1alpha1/archives.schema.json" with { type: "json" };
import { listArchives, previewError, savePreview } from "../src/archives.js";
import { registerArchiveTools } from "../src/archive-tools.js";
import { registerResearchTools } from "../src/research-tools.js";

let dir: string;
let asked: string[];
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "archives-"));
  asked = [];
  vi.stubEnv("HOME", dir);
  vi.stubEnv("AVG_LIBRARY_ROOT", dir);
  vi.stubEnv("SERGIO_ENV_FILE", join(dir, ".env"));
  for (const key of ARCHIVE_KEY_NAMES) vi.stubEnv(key, undefined);
  vi.stubGlobal("fetch", async (url: string | URL) => {
    asked.push(String(url));
    if (String(url).startsWith("https://api.pexels.com/")) return Response.json({ photos: [{ id: 1, width: 3000, height: 2000, src: { original: "https://images.pexels.com/1.jpg", medium: "https://images.pexels.com/1m.jpg" } }] });
    if (String(url).startsWith("https://images.pexels.com/")) return new Response(new Uint8Array(fakePicture(400, 300)));
    return filmGrabFetch()(url);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
const tools = () => {
  const found = new Map<string, any>();
  const api = { registerTool: (tool: { name: string }) => found.set(tool.name, tool) } as never;
  registerArchiveTools(api);
  registerResearchTools(api);
  return found;
};

describe("the list of the archives", () => {
  it("has every provider there is, once, as it declares itself, and asks none", async () => {
    const answer = await listArchives();
    expect(validateArchives("ArchiveList", answer)).toEqual([]);
    expect(answer.archives.map((one) => one.id)).toEqual([...MEDIA, ...STILLS].map((provider) => provider.id));
    expect(new Set(answer.archives.map((one) => one.id)).size).toBe(answer.archives.length);
    for (const provider of MEDIA) {
      expect(answer.archives.find((one) => one.id === provider.id), provider.id).toEqual({
        id: provider.id, name: provider.label, site: provider.site, use: "material", media: provider.mediaTypes, key: provider.keyEnv ? { name: provider.keyEnv, set: false } : null,
        ready: !provider.keyEnv, ...(provider.keyEnv ? { why: `needs ${provider.keyEnv}` } : {}), licences: provider.licences, licencePerItem: provider.licencePerItem,
        previews: provider.previewHosts.length > 0, search: { tool: "pva_search_media", by: [{ by: provider.searchedBy, param: "query" }] },
      });
    }
    for (const provider of STILLS) {
      const listed = answer.archives.find((one) => one.id === provider.id)!;
      expect(listed).toMatchObject({ name: provider.label, site: provider.site, use: "reference-only", media: ["image"], key: null, ready: !provider.unverified?.length, licences: [], previews: true });
      expect(listed.search.by.map((one) => one.by)).toEqual(provider.searches.map((field) => (field === "film" ? "title" : field)));
      expect(listed.search.by.find((one) => one.by === "genre")?.values).toEqual(provider.genres);
    }
    expect(asked).toEqual([]);
  });

  it("names only parameters that the tool of each has", async () => {
    const registered = tools();
    for (const { id, search } of (await listArchives()).archives) {
      for (const { param } of search.by) expect(Object.keys(registered.get(search.tool).parameters.properties), `${id} ${param}`).toContain(param);
    }
  });

  it("says a key is set as soon as it is, in the environment or in the file, by either name of Freesound's", async () => {
    const set = async (id: string, file?: string) => { const one = (await listArchives(file)).archives.find((each) => each.id === id)!; return [one.key!.set, one.ready, one.why]; };
    expect(await set("pexels")).toEqual([false, false, "needs PEXELS_API_KEY"]);
    vi.stubEnv("PEXELS_API_KEY", "a-key-for-tests");
    expect(await set("pexels")).toEqual([true, true, undefined]);
    writeFileSync(join(dir, "other.env"), "FREESOUND_API_TOKEN=a-key-for-tests\n");
    expect(await set("freesound")).toEqual([false, false, "needs FREESOUND_API_KEY"]);
    expect(await set("freesound", join(dir, "other.env"))).toEqual([true, true, undefined]);
  });
});

it("a search uses a key added since the last one, with nothing started again", async () => {
  const search = tools().get("pva_search_media");
  const look = () => search.execute("call", { channel: "sample", query: "storm", providers: ["pexels"], onlyAllowed: false });
  expect((await look()).content[0].text).toContain("needs PEXELS_API_KEY");
  writeFileSync(join(dir, ".env"), "PEXELS_API_KEY=a-key-for-tests\n");
  expect((await look()).details.candidates).toHaveLength(1);
  rmSync(join(dir, ".env"));
  expect((await look()).content[0].text).toContain("needs PEXELS_API_KEY");
});

it("a preview is saved from where its provider says, of media whose key is gone since and of a still", async () => {
  const file = join(dir, "p");
  await expect(savePreview({ of: "media", provider: "pexels", url: "https://images.pexels.com/1m.jpg" }, { file })).resolves.toMatchObject({ mime: "image/png", width: 400 });
  expect(readFileSync(file)).toEqual(fakePicture(400, 300));
  await expect(savePreview({ of: "stills", provider: "film-grab", url: "https://film-grab.com/wp-content/uploads/photo-gallery/thumb/a.jpg" }, { file })).resolves.toMatchObject({ width: 1920 });
  for (const [preview, why] of [
    [{ of: "media", provider: "pexels", url: "https://elsewhere.example/1.jpg" }, "host-refused"], [{ of: "stills", provider: "film-grab", url: "https://images.pexels.com/1m.jpg" }, "host-refused"],
    [{ of: "media", provider: "freesound", url: "https://cdn.freesound.org/1.mp3" }, "not-a-picture"], [{ of: "media", provider: "none-such", url: "https://images.pexels.com/1m.jpg" }, "unavailable"],
  ] as const) await expect(savePreview(preview, { file: join(dir, "q") }), preview.url).rejects.toMatchObject({ why });
  expect(asked).toHaveLength(2);
});

describe("a preview that is an SVG and was not drawn", () => {
  const LATER: readonly NotDrawnWhy[] = ["too-slow", "too-busy"], OURS: readonly NotDrawnWhy[] = ["not-started", "no-bound"];
  it.each(NOT_DRAWN)("says %s, and whether that is of the moment, of this installation or of the picture", (reason) => {
    const cause = new NotDrawn(reason);
    for (const error of [new ArchiveError("wrong-type", "A Museum: it was not drawn", { cause }), new StillsError("wrong-type", "it was not drawn", { cause })]) {
      expect(previewError(error)).toMatchObject({ reason, why: LATER.includes(reason) ? "unavailable" : OURS.includes(reason) ? "not-started" : "not-a-picture", retryable: LATER.includes(reason) });
    }
  });

  it("has its reasons in the contract, those and no other", () => {
    expect([...archivesSchema.$defs.PreviewReason.enum].sort()).toEqual([...NOT_DRAWN].sort());
  });
});
