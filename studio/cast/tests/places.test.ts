/** The places of a channel and of its series (ADR-0133): which one an id means, and how one is written. */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createPlace, findPlace, judgePlaces, listPlaces, newPlace, patchedPlace, placeFrom, readPlace, serializeYaml, updatePlace, writePlace, type Owner, type PlaceRead } from "../src/index.js";

const CHANNEL = { channel: "lessons" };
const SERIES = { channel: "lessons", series: "physics" };
const [OF_CHANNEL, OF_SERIES]: Owner[] = [["lessons"], ["lessons", "physics"]];
const FILES = { channel: "lessons/locations/quay/location.yaml", series: "lessons/series/physics/locations/quay/location.yaml" };
let box: string, root: string;
const at = (...parts: string[]) => join(root, ...parts);
const put = (file: string, text: string | Buffer) => { mkdirSync(dirname(at(file)), { recursive: true }); writeFileSync(at(file), text); };
const text = (file: string) => readFileSync(at(file), "utf-8");
beforeEach(() => {
  box = mkdtempSync(join(tmpdir(), "places-"));
  root = join(box, "library");
  mkdirSync(at("lessons/series/physics/episodes"), { recursive: true });
  put("tide/film.yaml", "title: Tide\n");
});
afterEach(() => rmSync(box, { recursive: true, force: true }));
const nameOf = async (level: typeof CHANNEL, id = "quay") => {
  const found = await findPlace(root, level, id);
  return "missing" in found ? found.missing : [found.place.name, found.owner.join("/")];
};

describe("the place an id means", () => {
  it("is the series' own, whole, and else its channel's; the channel sees none of a series'", async () => {
    expect(await nameOf(SERIES)).toBe('there is no place "quay" in lessons/physics or lessons');
    await createPlace(root, CHANNEL, { id: "quay", name: "The quay", text: "Of stone.", tags: ["outside"] });
    expect(await nameOf(SERIES)).toEqual(["The quay", "lessons"]);
    await createPlace(root, SERIES, { id: "quay", name: "The old quay" });
    const found = await findPlace(root, SERIES, "quay");
    // Whole: the channel's text and tags are not lent to it.
    expect(found).toMatchObject({ owner: OF_SERIES, dir: at("lessons/series/physics/locations/quay"), place: { name: "The old quay" } });
    expect((found as { place: object }).place).not.toHaveProperty("text");
    expect(await nameOf(CHANNEL)).toEqual(["The quay", "lessons"]);
  });

  it("is the channel's while the series' own is broken, and is not known past one that is not read", async () => {
    await createPlace(root, CHANNEL, { id: "quay", name: "The quay" });
    put(FILES.series, "name: [");
    expect(await nameOf(SERIES)).toEqual(["The quay", "lessons"]);
    expect((await listPlaces(root, SERIES)).places.map(({ owner, read, hides, instead }) => [owner, read.state, hides, instead])).toEqual([[OF_SERIES, "broken", null, OF_CHANNEL], [OF_CHANNEL, "usable", null, null]]);
    rmSync(at(FILES.series));
    symlinkSync(at(FILES.channel), at(FILES.series));
    expect(await nameOf(SERIES)).toMatch(/is not known: in lessons\/physics, locations\/quay\/location\.yaml is a symbolic link/);
    rmSync(at("lessons/locations"), { recursive: true });
    rmSync(at(FILES.series));
    put(FILES.series, "name: [");
    expect(await nameOf(SERIES)).toMatch(/^the place lessons\/physics\/quay cannot be used: \$ location\.yaml is not YAML/);
  });

  it("of every way three owners can have one, by one rule", () => {
    const [u, b, n] = (["usable", "broken", "not-read"] as const).map((state) => ({ state }));
    const said = (...reads: ({ state: PlaceRead["state"] } | null)[]) => { const { used, seen } = judgePlaces(reads); return [used, ...seen.map(({ owner, hides, instead }) => [owner, hides, instead])]; };
    expect(said(null, null)).toEqual([null]);
    expect(said(u, u)).toEqual([0, [0, 1, null]]);
    expect(said(u, b)).toEqual([0, [0, 1, null]]);
    expect(said(u, null, n)).toEqual([0, [0, 2, null]]);
    expect(said(null, u)).toEqual([1, [1, null, null]]);
    expect(said(b, u)).toEqual([1, [0, null, 1], [1, null, null]]);
    expect(said(b, b)).toEqual([null, [0, null, null], [1, null, null]]);
    expect(said(b, n)).toEqual(["unknown", [0, null, null], [1, null, null]]);
    expect(said(n, u)).toEqual(["unknown", [0, null, null], [1, null, null]]);
  });

  it("is none of a film's, whatever its folder holds", async () => {
    put("tide/locations/quay/location.yaml", serializeYaml(newPlace({ id: "quay", name: "The quay" })));
    for (const level of [{ channel: "tide" }, { channel: "tide", series: "shore" }]) {
      for (const ask of [() => findPlace(root, level, "quay"), () => listPlaces(root, level), () => createPlace(root, level, { id: "pier", name: "The pier" }), () => updatePlace(root, level, "quay", { name: "x" })]) await expect(ask()).rejects.toMatchObject({ code: "a-film" });
    }
    expect(readdirSync(at("tide/locations"))).toEqual(["quay"]);
  });
});

describe("a place as it is read", () => {
  it("lists nothing of an older library: no folder, or one with no record in it", async () => {
    expect(await listPlaces(root, SERIES)).toEqual({ places: [], unread: [] });
    put("lessons/locations/quay/notes.md", "A quay.");
    put("lessons/locations/pier.md", "A pier.");
    expect(await listPlaces(root, SERIES)).toEqual({ places: [], unread: [] });
  });

  it("is broken when it says another id, is another record, or has a byte that is no text's", async () => {
    const good = serializeYaml(newPlace({ id: "quay", name: "The quay" }));
    for (const [content, said] of [[good.replace("id: quay", "id: pier"), /the folder is quay and the record says pier/], [good.replace("kind: Place", "kind: Character"), /\$\.kind/], ["- a", /mapping/], [Buffer.concat([Buffer.from(good), Buffer.from([0x23, 0xe9])]), /not UTF-8/]] as const) {
      put(FILES.channel, content);
      const read = await readPlace(root, OF_CHANNEL!, "quay");
      expect(read).toMatchObject({ state: "broken", revision: expect.stringMatching(/^[0-9a-f]{16}$/) });
      expect(JSON.stringify(read)).toMatch(said);
    }
  });

  it("is not read through a link on the way, where it is no file, or past its length", async () => {
    await createPlace(root, CHANNEL, { id: "quay", name: "The quay" });
    for (const place of ["lessons/locations", "lessons/locations/quay", FILES.channel]) {
      renameSync(at(place), join(box, "kept"));
      symlinkSync(join(box, "kept"), at(place));
      expect(await readPlace(root, OF_CHANNEL!, "quay")).toMatchObject({ state: "not-read", problem: { code: "link" } });
      await expect(updatePlace(root, CHANNEL, "quay", { name: "x" })).rejects.toMatchObject({ code: "not-read" });
      rmSync(at(place));
      renameSync(join(box, "kept"), at(place));
    }
    put(FILES.channel, "a".repeat(256 * 1024 + 1));
    expect(await readPlace(root, OF_CHANNEL!, "quay")).toMatchObject({ state: "not-read", problem: { code: "too-large" } });
    rmSync(at(FILES.channel));
    mkdirSync(at(FILES.channel));
    expect(await readPlace(root, OF_CHANNEL!, "quay")).toMatchObject({ state: "not-read", problem: { code: "not-regular" } });
  });
});

describe("a place as it is written", () => {
  it("is made once, changed part by part, and says so in the journal of its level", async () => {
    const made = await createPlace(root, SERIES, { id: "quay", name: "The quay", text: "Of stone.\n\nWet.", pictures: [{ path: "a.png", note: "" }], tags: [] });
    expect(made).toEqual({ apiVersion: "studio.video/v1alpha1", kind: "Place", id: "quay", name: "The quay", text: "Of stone.\n\nWet.", pictures: [{ path: "a.png" }], createdAt: expect.any(String) });
    const first = text(FILES.series);
    await expect(createPlace(root, SERIES, { id: "quay", name: "Another" })).rejects.toMatchObject({ code: "place-exists" });
    expect(text(FILES.series)).toBe(first);

    expect(await updatePlace(root, SERIES, "quay", { text: "Of wood.", pictures: null })).toEqual({ ...made, text: "Of wood.", pictures: undefined });
    const { ino } = statSync(at(FILES.series));
    await updatePlace(root, SERIES, "quay", { text: "Of wood.", tags: null });
    expect(statSync(at(FILES.series)).ino).toBe(ino);
    const lines = text("lessons/series/physics/journal/events.jsonl").trim().split("\n").map((line) => JSON.parse(line));
    expect(lines.map(({ type, data }) => [type, data.path, data.fromNothing === true])).toEqual([["file-changed", "locations/quay/location.yaml", true], ["file-changed", "locations/quay/location.yaml", false]]);
    expect(existsSync(at("lessons/journal"))).toBe(false);
  });

  it("is refused at a series for its channel's, saying where to change it", async () => {
    await createPlace(root, CHANNEL, { id: "quay", name: "The quay" });
    const before = text(FILES.channel);
    await expect(updatePlace(root, SERIES, "quay", { name: "x" })).rejects.toMatchObject({ code: "no-place", message: expect.stringMatching(/lessons\/physics has no place "quay" of its own: it sees lessons's/) });
    await expect(updatePlace(root, CHANNEL, "pier", { name: "x" })).rejects.toMatchObject({ code: "no-place" });
    expect([text(FILES.channel), existsSync(at("lessons/series/physics/locations"))]).toEqual([before, false]);
  });

  it("leaves one that is broken as it is, changed or made anew", async () => {
    put(FILES.channel, "name: [");
    await expect(updatePlace(root, CHANNEL, "quay", { name: "x" })).rejects.toMatchObject({ code: "invalid-place" });
    await expect(createPlace(root, CHANNEL, { id: "quay", name: "x" })).rejects.toMatchObject({ code: "place-exists" });
    expect(text(FILES.channel)).toBe("name: [");
  });

  it("goes through no link: nothing is written where one leads, in the library or out of it", async () => {
    const outside = join(box, "elsewhere");
    mkdirSync(join(outside, "quay"), { recursive: true });
    for (const target of [outside, at("lessons/kept")]) {
      mkdirSync(join(target, "quay"), { recursive: true });
      symlinkSync(target, at("lessons/locations"));
      await expect(createPlace(root, CHANNEL, { id: "quay", name: "x" })).rejects.toMatchObject({ code: "not-read" });
      rmSync(at("lessons/locations"));
      mkdirSync(at("lessons/locations"));
      symlinkSync(join(target, "quay"), at("lessons/locations/quay"));
      await expect(createPlace(root, CHANNEL, { id: "quay", name: "x" })).rejects.toMatchObject({ code: "not-read" });
      rmSync(at("lessons/locations"), { recursive: true });
      expect(readdirSync(join(target, "quay"))).toEqual([]);
    }
  });

  it("of two changes at once keeps both, each made on what there was", async () => {
    await createPlace(root, CHANNEL, { id: "quay", name: "The quay" });
    await Promise.all([updatePlace(root, CHANNEL, "quay", { text: "Of stone." }), updatePlace(root, CHANNEL, "quay", { tags: ["wet"] }), updatePlace(root, CHANNEL, "quay", { name: "The pier" })]);
    expect((await findPlace(root, CHANNEL, "quay") as { place: object }).place).toMatchObject({ name: "The pier", text: "Of stone.", tags: ["wet"] });
    const read = await readPlace(root, OF_CHANNEL!, "quay") as { place: ReturnType<typeof newPlace>; revision: string };
    await updatePlace(root, CHANNEL, "quay", { name: "The mole" });
    await expect(writePlace(root, OF_CHANNEL!, read, { ...read.place, name: "The jetty" })).rejects.toMatchObject({ code: "stale", refusal: { stale: { currentRevision: expect.any(String) } } });
  });

  it("reads back what was written, whatever the text", () => {
    for (const said of ["a: b\n# no comment", " leading\n\n\ntrailing  \n", "\u0000\u0085\u2028\r\n\t", "---\n...\n&a *a !!b", "yes", "1e3", "~", "\ufeffé \u{1f4a1}", "'\"\\"]) {
      const place = patchedPlace(newPlace({ id: "quay", name: said, text: said, pictures: [{ path: "a.png", note: said }], tags: [said] }), {});
      expect(placeFrom("quay", () => serializeYaml(place))).toEqual({ place, problems: [] });
    }
  });

  it("refuses what is no place: a blank name, an id that is a path, a picture outside its folder", async () => {
    for (const input of [{ id: "quay", name: " " }, { id: "../quay", name: "x" }, { id: "lessons/quay", name: "x" }, { id: "quay", name: "x", pictures: [{ path: "../pier/a.png" }] }]) await expect(createPlace(root, CHANNEL, input)).rejects.toMatchObject({ name: "PlaceError" });
    expect(existsSync(at("lessons/locations"))).toBe(false);
  });
});
