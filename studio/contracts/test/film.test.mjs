import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  FILM_FORMATS, filmFormat, DEFAULT_FILM_FORMAT, validateFilm, validateScene, validateShot, validateManifest,
  sceneOrder, shotOrder, runningOrder, compareSlugs, timecode, formatRuntime, SHOT_SOURCES, SHOT_SOURCE_DESCRIPTIONS, validateFilmFormat,
  PICTURE_SOURCES, VOICE_SOURCES, MUSIC_SOURCES, EFFECTS_SOURCES, AMBIENCE_SOURCES, APPROACH_PARTS, approachInForce,
} from "../src/film.mjs";
import { check } from "../src/schema-lite.mjs";
import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";

const film = (extra = {}) => ({
  apiVersion: "studio.video/v1alpha1", kind: "Film", slug: "tide", title: "Tide",
  format: { id: "hd-24", width: 1920, height: 1080, fps: 24 }, ...extra,
});

describe("film formats", () => {
  it("have unique ids, even sizes and a default", () => {
    assert.equal(new Set(FILM_FORMATS.map((f) => f.id)).size, FILM_FORMATS.length);
    for (const f of FILM_FORMATS) {
      assert.equal(f.width % 2, 0, f.id);
      assert.equal(f.height % 2, 0, f.id);
      assert.deepEqual(validateFilm(film({ format: { id: f.id, width: f.width, height: f.height, fps: f.fps } })), [], f.id);
    }
    assert.ok(filmFormat(DEFAULT_FILM_FORMAT));
    assert.throws(() => { FILM_FORMATS[0].fps = 1; }, TypeError);
  });
});

describe("film manifests", () => {
  it("accept a film, a scene and a shot", () => {
    assert.deepEqual(validateFilm(film()), []);
    assert.deepEqual(validateScene({ apiVersion: "studio.video/v1alpha1", kind: "Scene", slug: "010", title: "Beach" }), []);
    assert.deepEqual(validateShot({ apiVersion: "studio.video/v1alpha1", kind: "Shot", slug: "010", title: "Wave", source: "footage" }), []);
    assert.deepEqual(validateManifest("shot", { apiVersion: "studio.video/v1alpha1", kind: "Shot", slug: "010", title: "Wave", source: "stock" }), []);
  });

  it("refuse what is not a mapping, naming the level", () => {
    assert.match(validateScene(null)[0].message, /scene manifest/);
    assert.match(validateFilm([])[0].message, /film manifest/);
    assert.throws(() => validateManifest("episode", {}), RangeError);
  });

  it("let a film carry its own format under its own id", () => {
    assert.deepEqual(validateFilm(film({ format: { id: "super8", width: 1440, height: 1080, fps: 24 } })), []);
    assert.deepEqual(validateFilm(film({ format: { id: "hd-24", width: 1920, height: 1080, fps: 30 } })).map((p) => p.code), ["format-mismatch"]);
  });

  it("describe every source a shot can have", () => {
    for (const source of SHOT_SOURCES) assert.ok(SHOT_SOURCE_DESCRIPTIONS[source], source);
  });
});

describe("a film's and a scene's approach (#300)", () => {
  const scene = (extra = {}) => ({ apiVersion: "studio.video/v1alpha1", kind: "Scene", slug: "010", title: "Beach", ...extra });
  const whole = {
    picture: { sources: ["footage", "generated"], mostly: "footage" },
    sound: { voice: "recorded", music: "code", effects: "stock" },
    direction: "Handheld and close; let the silences run.",
  };

  it("is optional on a film and a scene, and each of its parts is optional", () => {
    assert.deepEqual(validateFilm(film({ approach: whole })), []);
    assert.deepEqual(validateScene(scene({ approach: whole })), []);
    assert.deepEqual(validateScene(scene({ approach: { sound: { music: "none" } } })), []);
    assert.deepEqual(validateFilm(film({ approach: { picture: { mostly: "animation" } } })), []);
    assert.deepEqual(validateFilm(film({ approach: { direction: "Slow." } })), []);
  });

  it("names pictures in the shot's own words, `mixed` aside: a film says which sources, not their mix", () => {
    assert.deepEqual([...PICTURE_SOURCES], SHOT_SOURCES.filter((source) => source !== "mixed"));
    assert.deepEqual(validateFilm(film({ approach: { picture: { sources: ["mixed"] } } })).map((p) => [p.code, p.path]), [["enum", "$.approach.picture.sources[0]"]]);
  });

  it("names the sound by what the studio can make and a person can bring", () => {
    assert.deepEqual([...VOICE_SOURCES], ["none", "synthetic", "cloned", "recorded"]);
    assert.deepEqual([...MUSIC_SOURCES], ["none", "code", "generated", "stock", "own"]);
    assert.deepEqual([...EFFECTS_SOURCES], ["none", "code", "generated", "stock", "own"]);
    // Ambience is its own track (the film-sound skill), with the same words as music and effects.
    assert.deepEqual([...AMBIENCE_SOURCES], ["none", "code", "generated", "stock", "own"]);
    assert.deepEqual(validateScene(scene({ approach: { sound: { ambience: "stock" } } })), []);
    assert.deepEqual(validateScene(scene({ approach: { sound: { ambience: "field" } } })).map((p) => [p.code, p.path]), [["enum", "$.approach.sound.ambience"]]);
    assert.deepEqual([...APPROACH_PARTS], ["picture", "sound", "direction"]);
  });

  it("refuses a bad value where it is", () => {
    const codes = (approach) => validateScene(scene({ approach })).map((p) => [p.code, p.path]);
    assert.deepEqual(codes({ picture: { sources: ["footage", "footage"] } }), [["uniqueItems", "$.approach.picture.sources"]]);
    assert.deepEqual(codes({ picture: { sources: [] } }), [["minItems", "$.approach.picture.sources"]]);
    assert.deepEqual(codes({ picture: { sources: ["stock"], mostly: "generated" } }), [["mostly-not-a-source", "$.approach.picture.mostly"]]);
    assert.deepEqual(codes({ sound: { voice: "whispered" } }), [["enum", "$.approach.sound.voice"]]);
    assert.deepEqual(codes({ direction: "x".repeat(4001) }), [["maxLength", "$.approach.direction"]]);
    assert.deepEqual(codes({ tempo: "slow" }), [["additionalProperties", "$.approach.tempo"]]);
    assert.deepEqual(validateFilm(film({ approach: { picture: { sources: ["stock"], mostly: "screen" } } })).map((p) => p.code), ["mostly-not-a-source"]);
  });

  const fromFilm = {
    voice: { value: "recorded", from: "film" }, music: { value: "code", from: "film" }, effects: { value: "stock", from: "film" }, ambience: null,
  };

  it("is read part by part: a scene's own part, else the film's, with where it comes from", () => {
    const filmDoc = film({ approach: whole });
    const sceneDoc = scene({ approach: { picture: { mostly: "graphics" }, direction: "Still." } });
    assert.deepEqual(approachInForce(filmDoc, sceneDoc), {
      picture: { value: { mostly: "graphics" }, from: "scene" },
      sound: fromFilm,
      direction: { value: "Still.", from: "scene" },
    });
    assert.deepEqual(approachInForce(filmDoc, null), {
      picture: { value: whole.picture, from: "film" }, sound: fromFilm, direction: { value: whole.direction, from: "film" },
    });
    assert.deepEqual(approachInForce(film(), scene()), { picture: null, sound: null, direction: null });
    assert.deepEqual(approachInForce(null, null), { picture: null, sound: null, direction: null });
  });

  it("reads the sound field by field: voice, music, effects and ambience are separate choices", () => {
    // A scene that says only its music keeps the film's voice and effects.
    const filmDoc = film({ approach: whole });
    assert.deepEqual(approachInForce(filmDoc, scene({ approach: { sound: { music: "none", ambience: "own" } } })).sound, {
      voice: { value: "recorded", from: "film" },
      music: { value: "none", from: "scene" },
      effects: { value: "stock", from: "film" },
      ambience: { value: "own", from: "scene" },
    });
    // A field that does not hold is not given, and the film's is in force; the fields beside it that hold are read.
    assert.deepEqual(approachInForce(filmDoc, scene({ approach: { sound: { voice: "whispered", effects: "code" } } })).sound, {
      ...fromFilm, effects: { value: "code", from: "scene" },
    });
    // Sound is null only when no field is said anywhere.
    assert.equal(approachInForce(film({ approach: { sound: {} } }), scene({ approach: { sound: { tempo: "x" } } })).sound, null);
    assert.deepEqual(approachInForce(film(), scene({ approach: { sound: { voice: "cloned" } } })).sound, {
      voice: { value: "cloned", from: "scene" }, music: null, effects: null, ambience: null,
    });
  });

  it("skips a part that does not hold, or says nothing, and reads the film's in its place", () => {
    const filmDoc = film({ approach: { picture: { mostly: "graphics" }, direction: "Bold." } });
    const sceneDoc = scene({ approach: { picture: { sources: ["stock"], mostly: "footage" }, sound: {}, direction: 12 } });
    assert.deepEqual(approachInForce(filmDoc, sceneDoc), {
      picture: { value: { mostly: "graphics" }, from: "film" },
      sound: null,
      direction: { value: "Bold.", from: "film" },
    });
    assert.deepEqual(approachInForce({ approach: "all of it" }, { approach: ["x"] }), { picture: null, sound: null, direction: null });
  });

  it("reads a blank direction, written by hand, as not given", () => {
    const filmDoc = film({ approach: { direction: "Bold." } });
    for (const blank of ["   ", "\n\t "]) {
      assert.deepEqual(approachInForce(filmDoc, scene({ approach: { direction: blank } })).direction, { value: "Bold.", from: "film" });
      assert.equal(approachInForce(film({ approach: { direction: blank } }), null).direction, null);
    }
  });
});

describe("a film's format, alone", () => {
  it("holds a format as the film's schema says, and nothing else (#202)", () => {
    assert.deepEqual(validateFilmFormat({ id: "hd-24", width: 1920, height: 1080, fps: 24 }), []);
    assert.deepEqual(validateFilmFormat("hd-24").map((p) => p.code), ["type"]);
    assert.deepEqual(validateFilmFormat({ id: "mine", width: 160 }).map((p) => [p.code, p.path]), [["required", "$.height"], ["required", "$.fps"]]);
  });
});

describe("running order", () => {
  it("sorts slugs as a script numbers them", () => {
    assert.deepEqual(["10-b", "2-a", "10a-c", "1-z"].sort(compareSlugs), ["1-z", "2-a", "10-b", "10a-c"]);
  });

  it("puts declared names first, then the rest by slug, and reports what is missing", () => {
    assert.deepEqual(runningOrder(["c", "gone", "a"], ["a", "b", "c", "10", "9"]), { order: ["c", "a", "9", "10", "b"], missing: ["gone"], unlisted: ["9", "10", "b"] });
  });

  it("gives each scene its sequence and act", () => {
    const order = sceneOrder(film({ sequences: [{ id: "open", act: "I", scenes: ["020", "010"] }, { id: "close", scenes: ["040"] }] }), ["010", "020", "030", "040"]);
    assert.deepEqual(order.scenes, [
      { scene: "020", sequence: "open", act: "I" },
      { scene: "010", sequence: "open", act: "I" },
      { scene: "040", sequence: "close", act: null },
      { scene: "030", sequence: null, act: null },
    ]);
    assert.deepEqual(order.unlisted, ["030"]);
  });

  it("orders a film with no manifest by slug", () => {
    assert.deepEqual(sceneOrder(null, ["b", "a"]).scenes.map((s) => s.scene), ["a", "b"]);
    assert.deepEqual(shotOrder({ shots: ["z"] }, ["a", "z"]).order, ["z", "a"]);
  });
});

describe("timecode", () => {
  it("counts frames at the film's rate", () => {
    assert.equal(timecode(0, 24), "00:00:00:00");
    assert.equal(timecode(24 * 3661 + 5, 24), "01:01:01:05");
  });

  it("reads a runtime as a person says it", () => {
    assert.equal(formatRuntime(12.52), "12.5s");
    assert.equal(formatRuntime(245), "4m 05s");
    assert.equal(formatRuntime(5520), "1h 32m");
    assert.equal(formatRuntime(Number.NaN), "–");
  });
});

describe("the browser's schema reader", () => {
  it("refuses a keyword it does not read rather than accepting everything", () => {
    assert.throws(() => check({}, { type: "object", patternProperties: {} }, {}), /does not read "patternProperties"/);
    assert.throws(() => check({}, { $ref: "other.json#/$defs/X" }, {}), /cannot resolve/);
  });

  it("reports every problem with its path", () => {
    const schema = { type: "object", required: ["a"], additionalProperties: false, properties: { a: { type: "array", items: { type: "integer", minimum: 1 } } } };
    assert.deepEqual(check(schema, schema, { a: [1, 0, "x"], b: 1 }).map((p) => [p.code, p.path]), [
      ["minimum", "$.a[1]"], ["type", "$.a[2]"], ["additionalProperties", "$.b"],
    ]);
  });

  it("reads a date and time as ajv-formats does: the calendar, the hour and the zone, not the shape alone (#199)", () => {
    const ajv = new Ajv2020({ strict: true });
    addFormats(ajv);
    const schema = { type: "string", format: "date-time" };
    const byAjv = ajv.compile(schema);
    const cases = [
      "2026-12-15T10:00:00Z", "2026-12-15T10:00:00.123+01:00", "2024-02-29T00:00:00Z", "2026-12-15t10:00:00z",
      "2026-12-15 10:00:00Z", "2026-12-15T10:00:00+0100", "2026-12-31T23:59:60Z", "2027-01-01T00:59:60+01:00",
      "2026-13-45T99:99:99Z", "2026-02-30T10:00:00Z", "2025-02-29T10:00:00Z", "2026-04-31T08:00:00Z",
      "2026-01-01T24:00:00Z", "2026-01-01T10:60:00Z", "2026-01-01T10:00:60Z", "2026-01-01T10:00:00+25:00",
      "2026-01-01T10:00:00", "2026-00-10T10:00:00Z", "2026-01-00T10:00:00Z", "26-01-01T10:00:00Z",
    ];
    for (const value of cases) {
      assert.equal(check(schema, schema, value).length === 0, byAjv(value), value);
    }
    assert.deepEqual(validateFilm(film({ createdAt: "2026-13-45T99:99:99Z" })).map((p) => [p.code, p.path]), [["format", "$.createdAt"]]);
  });

  it("knows a key every object inherits for no field: constructor, toString, hasOwnProperty, valueOf, __proto__ (#199)", () => {
    for (const key of ["constructor", "toString", "hasOwnProperty", "valueOf", "__proto__"]) {
      // As the yaml parser gives them: own keys of what it parses.
      const doc = JSON.parse(JSON.stringify(film()).replace(/}$/, `,${JSON.stringify(key)}:"x"}`));
      assert.ok(Object.prototype.hasOwnProperty.call(doc, key), key);
      assert.deepEqual(validateManifest("film", doc).map((p) => [p.code, p.path]), [["additionalProperties", `$.${key}`]], key);
    }
    const required = { type: "object", required: ["toString"], properties: { toString: { type: "string" } } };
    assert.deepEqual(check(required, required, {}).map((p) => p.code), ["required"]);
  });
});

it("an episode's approach is read over its series' by the rule a scene's is over its film's, and says its own two levels", async () => {
  const { approachInForce, episodeApproachInForce } = await import("../src/film.mjs");
  const above = { approach: { picture: { sources: ["footage", "stock"], mostly: "stock" }, sound: { voice: "cloned", music: "code" }, direction: "Slow." } };
  const own = { approach: { picture: { sources: ["screen"] }, sound: { music: "none" }, direction: "  " } };
  const read = episodeApproachInForce(above, own);
  assert.deepEqual(read, {
    picture: { value: { sources: ["screen"] }, from: "episode" },
    sound: { voice: { value: "cloned", from: "series" }, music: { value: "none", from: "episode" }, effects: null, ambience: null },
    direction: { value: "Slow.", from: "series" },
  });
  const renamed = JSON.stringify(read).replaceAll('"episode"', '"scene"').replaceAll('"series"', '"film"');
  assert.deepEqual(approachInForce(above, own), JSON.parse(renamed));
  assert.deepEqual(episodeApproachInForce(null, null), { picture: null, sound: null, direction: null });
});

it("an approach alone is held as a film's is, and says where it does not hold", async () => {
  const { validateApproach } = await import("../src/film.mjs");
  assert.deepEqual(validateApproach({ sound: { voice: "none" } }), { problems: [], left: 0 });
  assert.deepEqual(validateApproach({ picture: { sources: ["stock"], mostly: "screen" } }).problems.map(({ code, path }) => [code, path]), [["mostly-not-a-source", "$.approach.picture.mostly"]]);
  assert.deepEqual(validateApproach({ sound: { voice: "loud" } }, "$.own").problems.map(({ code, path }) => [code, path]), [["enum", "$.own.sound.voice"]]);
  assert.deepEqual(validateApproach(null).problems.map(({ code }) => code), ["type"]);
});
