// How a series is meant to be made, what an episode corrects of it, and what
// of either cannot be read (ADR-0082). What the gateway's routes make of it is
// held there.

import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { withLibraryLocks } from "@studio/contracts/src/file-locks.mjs";
import { placeIn } from "@studio/contracts/src/file-place.mjs";
import { changeEpisodeManifest, changeSeriesManifest, newEpisodeLayout, readEpisodeManifest, readSeriesManifest } from "../src/index.js";

const SERIES = { channel: "harbour", series: "tides" };
const REF = { ...SERIES, episode: "spring" };
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const APPROACH = {
  picture: { sources: ["stock", "graphics"], mostly: "stock" },
  sound: { voice: "cloned", music: "code" },
  direction: "Short sentences, long pictures.",
};
const NOTHING = { picture: null, sound: null, direction: null };

function scratch(): string {
  const root = mkdtempSync(join(tmpdir(), "series-manifest-"));
  roots.push(root);
  return root;
}

/** A series that says `approach`, or, null, none; with an episode that says none of its own. */
function library(approach: unknown = APPROACH) {
  const root = scratch();
  const series = join(root, "harbour", "series", "tides");
  const dir = join(series, "episodes", "spring");
  const { folders, files } = newEpisodeLayout({ ...SERIES, slug: "spring", title: "Spring", description: "High water." });
  for (const folder of folders) mkdirSync(join(dir, folder), { recursive: true });
  for (const [name, content] of files) writeFileSync(join(dir, name), content);
  const file = join(series, "series.json");
  writeFileSync(file, JSON.stringify({ version: 1, channel: "harbour", slug: "tides", title: "Tides", description: "The sea.", ...(approach === null ? {} : { approach }), mine: { kept: true } }));
  const setSeries = (set: Parameters<typeof changeSeriesManifest>[2], options?: Parameters<typeof changeSeriesManifest>[3]) =>
    changeSeriesManifest({ root, origin: "human" }, SERIES, set, options);
  return { root, series, dir, file, setSeries, json: () => JSON.parse(readFileSync(file, "utf-8")) };
}

const from = (level: string, value: unknown) => ({ value, from: level });

describe("a series' approach", () => {
  it("is read from its series.json, each part from the series, and a series that says none answers null", async () => {
    const { root } = library();
    expect(await readSeriesManifest(root, SERIES)).toMatchObject({
      level: "series", title: "Tides", description: "The sea.", problems: [], approachUnread: [],
      approach: {
        picture: from("series", APPROACH.picture),
        sound: { voice: from("series", "cloned"), music: from("series", "code"), effects: null, ambience: null },
        direction: from("series", APPROACH.direction),
      },
    });
    const bare = library(null);
    expect(await readSeriesManifest(bare.root, SERIES)).toMatchObject({ approach: NOTHING, problems: [], approachUnread: [] });
  });

  it("is changed part by part, its picture and sound field by field, every other field of the file kept in its place", async () => {
    const { setSeries, json, root, series } = library();
    const { answer, written } = await setSeries({ approach: { sound: { music: null, effects: "stock" }, picture: { mostly: null }, direction: "  Quiet.  " } });
    expect(written).toBe(true);
    expect(json()).toEqual({
      version: 1, channel: "harbour", slug: "tides", title: "Tides", description: "The sea.",
      approach: { picture: { sources: ["stock", "graphics"] }, sound: { voice: "cloned", effects: "stock" }, direction: "Quiet." }, mine: { kept: true },
    });
    expect(Object.keys(json())).toEqual(["version", "channel", "slug", "title", "description", "approach", "mine"]);
    expect(answer).toEqual(await readSeriesManifest(root, SERIES));
    // What was there is kept, as of any file of a series.
    expect(existsSync(join(series, ".revisions"))).toBe(true);
    await setSeries({ approach: null });
    expect(json()).not.toHaveProperty("approach");
  });

  it("writes nothing for a change that changes nothing", async () => {
    const { setSeries, file, series } = library();
    const before = readFileSync(file);
    for (const set of [{}, { approach: {} }, { approach: { sound: { voice: "cloned" } } }, { approach: { sound: { ambience: null } } }]) {
      expect(await setSeries(set), JSON.stringify(set)).toMatchObject({ written: false });
    }
    expect(readFileSync(file)).toEqual(before);
    expect(existsSync(join(series, ".revisions"))).toBe(false);
  });

  it("refuses one that would not hold, saying where, and writes nothing", async () => {
    const { setSeries, file } = library();
    const before = readFileSync(file);
    for (const [approach, path] of [
      [{ picture: { mostly: "footage" } }, "$.approach.picture.mostly"], [{ sound: { voice: "loud" } }, "$.approach.sound.voice"],
      [{ sound: "loud" }, "$.approach.sound"], [{ direction: 7 }, "$.approach.direction"], ["loud", "$.approach"], [[], "$.approach"],
      [{ look: "warm" }, "$.approach"], [{ direction: "x".repeat(4001) }, "$.approach.direction"],
    ] as const) {
      const refused = await setSeries({ approach }).catch((error) => error);
      expect(refused, path).toMatchObject({ code: "bad-manifest" });
      expect(refused.problems[0].path).toContain(path);
    }
    expect(readFileSync(file)).toEqual(before);
  });

  it("is made on the state read when one is named, and of two at once each holds when none is", async () => {
    const { setSeries, json, root } = library(null);
    const { hash } = await readSeriesManifest(root, SERIES);
    const both = await Promise.allSettled([setSeries({ approach: { direction: "One." } }, { expectedHash: hash }), setSeries({ approach: { direction: "Two." } }, { expectedHash: hash })]);
    expect(both.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(both.find((each) => each.status === "rejected")).toMatchObject({ reason: { code: "revision-conflict", details: { expectedHash: hash } } });
    await Promise.all([
      setSeries({ approach: { sound: { voice: "recorded" } } }), setSeries({ approach: { sound: { music: "own" } } }),
      setSeries({ approach: { sound: { effects: "none" } } }), setSeries({ approach: { picture: { sources: ["footage"] } } }),
    ]);
    expect(json().approach).toMatchObject({ sound: { voice: "recorded", music: "own", effects: "none" }, picture: { sources: ["footage"] } });
  });

  it("does not make a series.json longer than is read of one", async () => {
    const { file, setSeries } = library();
    const { approach: _, ...rest } = JSON.parse(readFileSync(file, "utf-8"));
    const full = JSON.stringify({ ...rest, pad: "" }, null, 2).length;
    writeFileSync(file, JSON.stringify({ ...rest, pad: "x".repeat(256 * 1024 - full - 1) }, null, 2));
    const before = readFileSync(file);
    await expect(setSeries({ approach: { direction: "Slow." } })).rejects.toMatchObject({ code: "bad-manifest" });
    expect(readFileSync(file)).toEqual(before);
  });

  it("is not written while another holds the file: said busy, to be asked again, and nothing changed", async () => {
    const { root, file } = library();
    const before = readFileSync(file);
    const place = (await placeIn(root, join(file, ".."), file))!;
    await withLibraryLocks(root, [place.lock], async () => {
      const refused = await changeSeriesManifest({ root, origin: "human", waitMs: 1 }, SERIES, { approach: { direction: "Over." } }).catch((error) => error);
      expect(refused).toMatchObject({ code: "not-written", refusal: { outcome: "busy", path: "series.json" } });
    });
    expect(readFileSync(file)).toEqual(before);
  });

  it("is made in a series that has no series.json yet, once by two at once, and says it is missing until then", async () => {
    const { setSeries, json, root, file } = library();
    rmSync(file);
    expect(await readSeriesManifest(root, SERIES)).toMatchObject({ manifest: null, hash: null, approachUnread: [], approach: NOTHING, problems: [{ code: "missing" }] });
    expect(await setSeries({ approach: null })).toMatchObject({ written: false });
    expect(existsSync(file)).toBe(false);
    await Promise.all([setSeries({ approach: { direction: "One." } }), setSeries({ approach: { sound: { music: "own" } } })]);
    expect(json()).toEqual({ version: 1, channel: "harbour", slug: "tides", approach: { sound: { music: "own" }, direction: "One." } });
  });
});

describe("an episode's approach", () => {
  it("is the series' where the episode says nothing, its own where it does, and the series' again once taken back", async () => {
    const { root, dir } = library();
    const inherited = (await readEpisodeManifest(root, REF)).approach;
    expect(inherited).toEqual((await readSeriesManifest(root, SERIES)).approach);
    const { answer, keys } = await changeEpisodeManifest(root, REF, { approach: { sound: { music: "none" }, picture: { sources: ["footage"] } } });
    expect(keys).toEqual(["approach"]);
    expect(answer.approach).toEqual({
      // The picture is a whole part: `mostly` is one of its own sources.
      picture: from("episode", { sources: ["footage"] }),
      sound: { voice: from("series", "cloned"), music: from("episode", "none"), effects: null, ambience: null },
      direction: from("series", APPROACH.direction),
    });
    expect(JSON.parse(readFileSync(join(dir, "episode.json"), "utf-8"))).toMatchObject({ title: "Spring", approach: { sound: { music: "none" }, picture: { sources: ["footage"] } } });
    // The other files of the record say what it is called: they do not move.
    expect(readFileSync(join(dir, "episode.yaml"), "utf-8")).not.toContain("approach");
    expect(readFileSync(join(dir, ".workspace", "metadata.json"), "utf-8")).not.toContain("approach");
    const back = await changeEpisodeManifest(root, REF, { approach: { sound: { music: null }, picture: null } });
    expect(back.answer.approach).toEqual(inherited);
    expect(back.answer.manifest).not.toHaveProperty("approach");
  });

  it("of two at once, each of another part, both hold; on one state named, one does", async () => {
    const { root } = library();
    await Promise.all([changeEpisodeManifest(root, REF, { approach: { direction: "One." } }), changeEpisodeManifest(root, REF, { approach: { sound: { voice: "none" } } }), changeEpisodeManifest(root, REF, { title: "Neap" })]);
    const { manifest, hash } = await readEpisodeManifest(root, REF);
    expect(manifest).toMatchObject({ title: "Neap", approach: { direction: "One.", sound: { voice: "none" } } });
    const both = await Promise.allSettled(["Two.", "Three."].map((direction) => changeEpisodeManifest(root, REF, { approach: { direction } }, { expectedHash: hash })));
    expect(both.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
  });

  it("makes no other file of the record for it, and none at all for nothing", async () => {
    const { root, dir } = library();
    for (const name of ["episode.json", "episode.yaml", join(".workspace", "metadata.json")]) rmSync(join(dir, name));
    expect(await changeEpisodeManifest(root, REF, { approach: null })).toMatchObject({ written: false, keys: [] });
    expect(readdirSync(dir)).not.toContain("episode.json");
    await changeEpisodeManifest(root, REF, { approach: { direction: "Quiet." } });
    expect(JSON.parse(readFileSync(join(dir, "episode.json"), "utf-8"))).toEqual({ version: 1, ...SERIES, slug: "spring", approach: { direction: "Quiet." } });
    expect(readdirSync(dir)).not.toContain("episode.yaml");
    expect(existsSync(join(dir, ".workspace", "metadata.json"))).toBe(false);
  });

  it("written null by hand is said, in either file, and read as not given", async () => {
    const { root, dir } = library();
    writeFileSync(join(dir, "episode.json"), '{"title":"Spring","description":"High water.","approach":null}');
    expect(await readEpisodeManifest(root, REF)).toMatchObject({ approach: { direction: from("series", APPROACH.direction) }, problems: [{ file: "episode.json", code: "invalid", path: "$.approach" }], problemsLeft: 0 });
    expect((await changeEpisodeManifest(root, REF, { approach: { direction: "Mine." } })).answer).toMatchObject({ approach: { direction: from("episode", "Mine.") }, problems: [] });
  });

  it("changed with the title is said among what changed", async () => {
    const { root } = library();
    expect((await changeEpisodeManifest(root, REF, { title: "Neap", approach: { direction: "Mine." } })).keys.sort()).toEqual(["approach", "title"]);
  });

  it("that does not hold is refused where it is, and one written by hand is said and read as not given", async () => {
    const { root, dir } = library();
    const refused = await changeEpisodeManifest(root, REF, { title: "Neap", approach: { picture: { sources: ["stock"], mostly: "screen" } } }).catch((error) => error);
    expect(refused).toMatchObject({ code: "bad-manifest", problems: [{ code: "mostly-not-a-source", path: "$.approach.picture.mostly" }] });
    expect(await readEpisodeManifest(root, REF)).toMatchObject({ title: "Spring", problems: [] });

    writeFileSync(join(dir, "episode.json"), JSON.stringify({ title: "Spring", description: "High water.", approach: { picture: "film", sound: { voice: 3, music: "own" }, direction: ["a"] } }));
    const read = await readEpisodeManifest(root, REF);
    expect(read.approach).toMatchObject({ picture: { from: "series" }, sound: { voice: from("series", "cloned"), music: from("episode", "own") }, direction: { from: "series" } });
    expect(new Set(read.problems.map(({ file, code, path }) => `${file} ${code} ${path}`))).toEqual(new Set([
      "episode.json invalid $.approach.picture", "episode.json invalid $.approach.sound.voice", "episode.json invalid $.approach.direction",
    ]));
    expect(read.approachUnread).toEqual([]);
    // What is wrong in it is no reason not to rename the episode.
    expect((await changeEpisodeManifest(root, REF, { title: "Neap" })).answer.title).toBe("Neap");
  });

  it("whose series says it wrong says so, by the series' file", async () => {
    const { root } = library({ sound: { voice: "loud", music: "own" } });
    expect(await readEpisodeManifest(root, REF)).toMatchObject({
      approach: { sound: { voice: null, music: from("series", "own") } }, approachUnread: [], problems: [{ file: "series.json", code: "invalid", path: "$.approach.sound.voice" }],
    });
  });

  it("whose series has no series.json is told nothing is wrong: the series says nothing", async () => {
    const { root, file } = library();
    rmSync(file);
    expect(await readEpisodeManifest(root, REF)).toMatchObject({ approach: NOTHING, approachUnread: [], problems: [] });
  });
});

/** What may stand where a file of a record goes, and is no text that says something. */
const HOSTILE: [name: string, put: (file: string, outside: string) => void][] = [
  ["a pipe nobody writes to", (file) => { execFileSync("mkfifo", [file]); }],
  // A document in all but its length: read, it would say something.
  ["a file longer than is read", (file) => { writeFileSync(file, `{"title":"Long","approach":{"direction":"Long."}}`.padEnd(8 * 1024 * 1024 + 1)); }],
  ["a text that is not UTF-8", (file) => { writeFileSync(file, Buffer.from('{"title":"Mar\u00e9e","approach":{"direction":"\u00c0 mar\u00e9e basse"}}', "latin1")); }],
  ["a list", (file) => { writeFileSync(file, "[]"); }],
  ["half a document", (file) => { writeFileSync(file, '{"approach":'); }],
  ["a document nested too deep to be answered", (file) => { writeFileSync(file, `{"x":${"[".repeat(200_000)}${"]".repeat(200_000)}}`); }],
  ["a text that begins with a byte order mark", (file) => { writeFileSync(file, '\uFEFF{"title":"Mark"}'); }],
  ["a link to nothing beside it", (file) => { symlinkSync("not-there.json", file); }],
  ["a folder", (file) => { mkdirSync(file); }],
  ["a link to itself", (file) => { symlinkSync(file, file); }],
];
/** One that leads out of its level: said of a series, and refused of an episode's own record, as before. */
const OUT: (typeof HOSTILE)[number] = ["a link out of the series", (file, outside) => {
  writeFileSync(join(outside, "secret.json"), '{"approach":{"direction":"secret"}}');
  symlinkSync(join(outside, "secret.json"), file);
}];

describe("a series.json that cannot be read", () => {
  for (const [name, put] of [...HOSTILE, OUT]) {
    it(`${name}: the episode's own parts are answered, and the rest is said unread, never unsaid`, async () => {
      const { root, file, setSeries } = library();
      await changeEpisodeManifest(root, REF, { approach: { sound: { music: "none" } } });
      rmSync(file);
      put(file, scratch());
      const read = await readEpisodeManifest(root, REF);
      expect(read).toMatchObject({
        title: "Spring", approach: { picture: null, sound: { voice: null, music: from("episode", "none") }, direction: null },
        approachUnread: ["series"], problems: [{ file: "series.json", code: "unreadable" }],
      });
      expect(JSON.stringify(read)).not.toContain("secret");
      // The episode goes on being changed.
      expect((await changeEpisodeManifest(root, REF, { approach: { direction: "Mine." } })).answer).toMatchObject({ approach: { direction: from("episode", "Mine.") }, approachUnread: ["series"] });
      expect(await readSeriesManifest(root, SERIES)).toMatchObject({ approach: NOTHING, approachUnread: ["series"], problems: [{ file: "series.json", code: "unreadable" }] });
      // And what is there is not written over.
      await expect(setSeries({ approach: { direction: "Over." } })).rejects.toMatchObject({ code: "bad-manifest" });
      expect(await readSeriesManifest(root, SERIES)).toMatchObject({ approachUnread: ["series"] });
      expect(existsSync(join(file, "..", "not-there.json"))).toBe(false);
    });
  }

  it("a link inside the series is read and written through, and stays a link", async () => {
    const { root, series, file, setSeries } = library();
    writeFileSync(join(series, "real.json"), readFileSync(file));
    rmSync(file);
    symlinkSync("real.json", file);
    expect((await readEpisodeManifest(root, REF)).approach.direction).toEqual(from("series", APPROACH.direction));
    await setSeries({ approach: { direction: "Through." } });
    expect(readdirSync(series, { withFileTypes: true }).find(({ name }) => name === "series.json")!.isSymbolicLink()).toBe(true);
    expect(JSON.parse(readFileSync(join(series, "real.json"), "utf-8")).approach.direction).toBe("Through.");
  });
});

describe("a file of an episode's record that cannot be read", () => {
  for (const [name, put] of HOSTILE) {
    it(`${name}, in the place of episode.json: the series' parts are answered, the episode's said unread, and it is not written over`, async () => {
      const { root, dir } = library();
      const file = join(dir, "episode.json");
      rmSync(file);
      put(file, dir);
      expect(await readEpisodeManifest(root, REF)).toMatchObject({
        manifest: null, approach: { direction: from("series", APPROACH.direction) }, approachUnread: ["episode"], problems: [{ file: "episode.json", code: "unreadable" }],
      });
      for (const set of [{ approach: { direction: "Over." } }, { title: "Over" }]) await expect(changeEpisodeManifest(root, REF, set)).rejects.toMatchObject({ code: "bad-manifest" });
      expect(await readEpisodeManifest(root, REF)).toMatchObject({ approachUnread: ["episode"], identity: { title: "Spring" } });
    });
  }

  for (const [name, put] of HOSTILE.slice(0, 3)) {
    it(`${name}, in the place of the others: it is said, left as it is, and the episode is answered and changed`, async () => {
      const { root, dir } = library();
      const others = [join(dir, "episode.yaml"), join(dir, ".workspace", "metadata.json")];
      for (const file of others) { rmSync(file); put(file, dir); }
      const { answer } = await changeEpisodeManifest(root, REF, { title: "Neap", approach: { direction: "Mine." } });
      expect(answer).toMatchObject({
        title: "Neap", identity: null, approachUnread: [], approach: { direction: from("episode", "Mine.") },
        problems: [{ file: "episode.yaml", code: "unreadable" }, { file: ".workspace/metadata.json", code: "unreadable" }],
      });
    });
  }
});
