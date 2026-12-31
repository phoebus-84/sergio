// A picture kept as a reference only is no model's content, and may guide one
// (ADR-0095): asked of every tool that gives a model a picture, before it does anything.

import type { Integration } from "@av/integration";
import { INTEGRATIONS } from "../src/integrations.generated.js";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { UnitNameError } from "@studio/contracts/src/layout.mjs";
import { referenceRecordPath } from "@studio/contracts/src/research.mjs";
import { REFERENCE_AS_GUIDANCE, referenceGuide } from "../src/reference-guidance.js";
import createExtension from "../extensions/index.js";
import { LET_THROUGH, picturesGiven, refuseReferencesGiven, refusingReferences, type Schema } from "../src/reference-door.js";
import { TOOL_ROLES } from "../src/tool-roles.js";

/** One library for the file: some tools read which it is as they are registered. */
const root = mkdtempSync(join(tmpdir(), "reference-door-"));
const previous = process.env.AVG_LIBRARY_ROOT;
process.env.AVG_LIBRARY_ROOT = root;
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  if (previous === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = previous;
});
const EPISODE = { channel: "lessons", series: "physics", episode: "tides" };
const SHOT = { channel: "tide", series: "010-shore", episode: "010-sky" };
const STILL = Buffer.from("a frame");
const put = (path: string, content: string | Buffer) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), content);
};
beforeEach(() => {
  put("tide/film.yaml", "title: Tide\n");
  for (const project of ["lessons", "tide"]) {
    put(`${project}/references/ferry.png`, STILL);
    put(`${project}/${referenceRecordPath("ferry")}`, JSON.stringify({
      apiVersion: "studio.video/v1alpha1", kind: "ReferencePicture", id: "ferry", use: "reference-only", useSetBy: "human",
      file: { path: "references/ferry.png", hash: `sha256:${createHash("sha256").update(STILL).digest("hex")}`, bytes: STILL.length, mime: "image/png", width: 2, height: 2 },
      from: { kind: "film", title: "A made-up film" }, addedAt: "2026-01-10T10:00:00Z", addedBy: "human",
    }));
  }
  for (const unit of ["lessons/series/physics/episodes/tides", "tide/scenes/010-shore/shots/010-sky", "lessons/sources/storm", "lessons", "tide"]) {
    put(`${unit}/assets/copy.png`, STILL);
    put(`${unit}/assets/own.png`, "mine");
  }
});
afterEach(() => { for (const name of readdirSync(root)) rmSync(join(root, name), { recursive: true, force: true }); });

/** Every place a tool names a picture it gives a model, and what for. */
const GIVEN = Object.keys(TOOL_ROLES).flatMap((tool) => [...picturesGiven(tool)].map(([param, use]) => ({ tool, param, use })));
const call = (tool: string, param: string, path: string, unit: typeof EPISODE): Record<string, unknown> => {
  if (tool === "pva_location_set") return { film: unit.channel, [param]: [path] };
  const value = param === "referenceImagePaths" ? ["assets/own.png", path] : path;
  return tool === "pva_generate_images" ? { ...unit, images: [{ prompt: "one" }, { prompt: "two", [param]: value }] } : { ...unit, [param]: value };
};

describe("a reference-only picture", () => {
  it("is looked for in every picture a tool gives a model as its content or as guidance", () => {
    // An integration's are what it says in its modelRoles, and each is tried below with the rest.
    const written = GIVEN.filter(({ tool }) => !(INTEGRATIONS as readonly Integration[]).some(({ tools }) => tools.some(({ name }) => name === tool)));
    expect(written.map(({ tool, param, use }) => `${tool} ${param} ${use}`).sort()).toEqual([
      "pva_generate_avatar_speech imagePath source", "pva_generate_flux3_max_video endImagePath last-frame", "pva_generate_flux3_max_video imagePath first-frame",
      "pva_generate_image referenceImagePaths reference", "pva_generate_images referenceImagePaths reference",
      "pva_generate_minimax_h3_video firstFramePath first-frame", "pva_generate_minimax_h3_video lastFramePath last-frame",
      "pva_generate_model imagePath source",
      "pva_location_set pictures source", "pva_rig_model imagePath reference",
    ]);
    expect(GIVEN).toContainEqual({ tool: "pva_generate_wan_video", param: "endImagePath", use: "last-frame" });
  });

  it.each(GIVEN.filter(({ use }) => use !== "reference"))("is refused as the $use of $tool ($param)", ({ tool, param }) => {
    for (const unit of tool === "pva_location_set" ? [SHOT] : [EPISODE, SHOT]) {
      expect(() => refuseReferencesGiven(root, tool, call(tool, param, "assets/copy.png", unit))).toThrow(/copy\.png is kept as a reference only: it is a frame of «A made-up film».*What is made from it would be it$/);
      expect(() => refuseReferencesGiven(root, tool, call(tool, param, "assets/own.png", unit))).not.toThrow();
    }
  });

  // The owner's rule, "for now": the one line that decides it is REFERENCE_AS_GUIDANCE.
  it.each(GIVEN.filter(({ use }) => use === "reference"))("is allowed as guidance of $tool ($param), and refused if the rule is taken back", ({ tool, param }) => {
    expect(REFERENCE_AS_GUIDANCE).toBe("allowed");
    for (const unit of [EPISODE, SHOT]) {
      expect(() => refuseReferencesGiven(root, tool, call(tool, param, "assets/copy.png", unit))).not.toThrow();
      expect(() => refuseReferencesGiven(root, tool, call(tool, param, "assets/copy.png", unit), { guidance: "refused" })).toThrow(/copy\.png is kept as a reference only.*the owner's rule/);
    }
  });

  it("named by its id is held by the same line", async () => {
    const workspace = { kind: "episode", dir: "", label: "", ...EPISODE } as const;
    expect((await referenceGuide(root, workspace, "ferry")).reference).toEqual({ id: "ferry", use: "reference-only", at: { level: "channel", channel: "lessons" }, byId: true });
    await expect(referenceGuide(root, workspace, "ferry", "refused")).rejects.toThrow(/the reference ferry is reference-only.*the owner's rule/);
  });

  it("guides nothing when its record cannot be read: what is made could not say which it was", () => {
    put("lessons/series/physics/episodes/tides/references/broken.png", "x");
    put(`lessons/series/physics/episodes/tides/${referenceRecordPath("broken")}`, "{");
    expect(() => refuseReferencesGiven(root, "pva_generate_image", { ...EPISODE, referenceImagePaths: ["references/broken.png"] })).toThrow(/broken\.reference\.json cannot be read/);
  });

  it("is refused among a workflow's inputs, of a run and of a batch, and from a channel's source", () => {
    expect(() => refuseReferencesGiven(root, "pva_comfyui_run", { ...EPISODE, inputs: { prompt: "a sea", start: "assets/copy.png" } })).toThrow(/reference only/);
    expect(() => refuseReferencesGiven(root, "pva_comfyui_run", { ...EPISODE, batch: [{ inputs: { start: "assets/own.png" } }, { inputs: { start: "assets/copy.png" } }] })).toThrow(/reference only/);
    expect(() => refuseReferencesGiven(root, "pva_comfyui_run", { ...EPISODE, inputs: { prompt: "a sea ".repeat(400), seed: 3 } })).not.toThrow();
    expect(() => refuseReferencesGiven(root, "pva_comfyui_run", { channel: "lessons", source: "storm", inputs: { start: "assets/copy.png" } })).toThrow(/reference only/);
    expect(() => refuseReferencesGiven(root, "pva_generate_model", { ...EPISODE, imageSource: "storm", imagePath: "assets/copy.png" })).toThrow(/reference only/);
  });

  it("stops the call before the tool starts, whether or not it asks a model, and no other call", async () => {
    const started: string[] = [];
    const tools = new Map<string, { execute(...args: unknown[]): Promise<unknown> }>();
    const api = refusingReferences({ registerTool: (tool: { name: string; execute(...args: unknown[]): Promise<unknown> }) => tools.set(tool.name, tool) }, () => root);
    for (const name of ["pva_generate_wan_video", "pva_made_up"]) api.registerTool({ name, execute: async () => void started.push(name) });
    for (const name of tools.keys()) {
      await expect(tools.get(name)!.execute("1", { ...EPISODE, thing: { anywhere: ["assets/copy.png"] } })).rejects.toThrow(/^thing\.anywhere|^\S+: .*reference only/);
      await tools.get(name)!.execute("1", { ...EPISODE, thing: { anywhere: ["assets/own.png"] } });
    }
    expect(started).toEqual(["pva_generate_wan_video", "pva_made_up"]);
  });
});

/** The studio's tools, as its extension registers them: with whatever stands around each. */
interface Registered { name: string; parameters: Schema; execute(...args: unknown[]): Promise<unknown> }
const registered = new Map<string, Registered>();
createExtension(new Proxy({}, { get: (_target, key) => (key === "registerTool" ? (tool: Registered) => registered.set(tool.name, tool) : () => undefined) }) as never);

/** Where in a call a unit is named: the object that names it, with its names there and nowhere else. */
type Named = Record<string, unknown>;
/** The names of a unit an object of a schema takes, for this library's; none when it takes none. */
const UNIT_FOLDER = "lessons/series/physics/episodes/tides";
function namesIn({ properties = {} }: Schema): Named {
  if (properties.film) return { film: "tide", ...(properties.scene ? { scene: "010-shore" } : {}), ...(properties.shot ? { shot: "010-sky" } : {}) };
  if (properties.channel) return { ...EPISODE };
  if (properties.dir) return { dir: UNIT_FOLDER };
  if (properties.unit) return { unit: properties.unit.type === "string" ? Object.values(EPISODE).join("/") : { ...EPISODE } };
  return properties.owner ? { owner: "lessons" } : properties.project ? { project: "lessons" } : {};
}

/** Two calls made one, a list's items one by one. */
function merged(a: unknown, b: unknown): unknown {
  if (Array.isArray(a) && Array.isArray(b)) return Array.from({ length: Math.max(a.length, b.length) }, (_, i) => (i in a && i in b ? merged(a[i], b[i]) : i in b ? b[i] : a[i]));
  if (a && b && typeof a === "object" && typeof b === "object") return Object.fromEntries([...new Set([...Object.keys(a), ...Object.keys(b)])].map((key) => [key, key in a && key in b ? merged((a as Named)[key], (b as Named)[key]) : key in b ? (b as Named)[key] : (a as Named)[key]]));
  return b;
}

/** Every text parameter of a tool, by its place in its schema, with a call that gives it one value; and, for each object around it that can name a unit, that naming alone. */
function textParameters(schema: Schema, at = "", wrap: (value: unknown) => unknown = (value) => value, units: Named[] = []): { param: string; call: (text: string) => Record<string, unknown>; units: Named[] }[] {
  const branches = [...(schema.anyOf ?? []), ...(schema.oneOf ?? [])];
  if (branches.length > 0) return branches.flatMap((branch) => textParameters(branch, at, wrap, units));
  if (schema.type === "array") return textParameters(schema.items ?? {}, `${at}[]`, (value) => wrap([value]), units);
  if (schema.type === "object" || schema.properties) {
    const names = namesIn(schema);
    const around = Object.keys(names).length > 0 ? [...units, wrap(names) as Named] : units;
    const named = Object.entries(schema.properties ?? {}).flatMap(([name, one]) => textParameters(one, at ? `${at}.${name}` : name, (value) => wrap({ [name]: value }), around));
    return schema.properties ? named : [{ param: `${at}.*`, call: (text) => wrap({ "any-name": text }) as Record<string, unknown>, units }];
  }
  if (schema.type === "string" ? "enum" in schema || "const" in schema : schema.type !== undefined || "const" in schema) return [];
  return [{ param: at, call: (text) => wrap(text) as Record<string, unknown>, units }];
}
const UNIT = new Set(["channel", "series", "episode", "film", "scene", "shot", "source", "imageSource", "owner", "project"]);
/** The calls that give a parameter a text, each with the unit named in one place that can; with none, the text alone. */
const callsOf = (one: { call(text: string): Named; units: Named[] }, text: string): Named[] => (one.units.length > 0 ? one.units.map((unit) => merged(unit, one.call(text)) as Named) : [one.call(text)]);

describe("every tool the studio registers", () => {
  const all = [...registered.values()].flatMap((tool) => textParameters(tool.parameters).filter(({ param }) => !UNIT.has(param)).map((one) => ({ tool, one })));

  it("is looked at in each of its text parameters, or named with why not: a new one is held with no word here", () => {
    expect(registered.size).toBeGreaterThan(130);
    expect(all.length).toBeGreaterThan(300);
    const passed: string[] = [];
    for (const { tool, one } of all) {
      const guides = picturesGiven(tool.name).get(one.param.replace(/\[\]/g, "").split(".").at(-1)!) === "reference";
      for (const near of callsOf(one, "assets/copy.png")) {
        // Where a call names no unit, or the parameter is itself where it would, a path is whole.
        const names = JSON.stringify(near);
        const call = /"(lessons|tide)[/"]/.test(names) ? near : JSON.parse(names.replace("assets/copy.png", join(root, "tide/assets/copy.png"))) as Named;
        try {
          refuseReferencesGiven(root, tool.name, call, { schema: tool.parameters, guidance: guides ? "refused" : "allowed" });
          passed.push(`${tool.name} ${one.param}`);
        } catch (error) {
          expect((error as Error).message, `${tool.name} ${one.param}`).toMatch(/kept as a reference only/);
        }
      }
    }
    // A job's unit is named by its own folder as well as at the top: both were tried.
    expect(callsOf(all.find(({ tool, one }) => tool.name === "pva_run_job" && one.param === "units[].params.*")!.one, "x")).toHaveLength(2);
    expect([...new Set(passed)].sort()).toEqual(Object.entries(LET_THROUGH).flatMap(([tool, params]) => Object.keys(params).map((param) => `${tool} ${param}`)).sort());
    for (const why of Object.values(LET_THROUGH).flatMap((params) => Object.values(params))) expect(why.length).toBeGreaterThan(15);
  });

  it("is refused a folder that holds one, not the level's own references beside it, and a file its schema gives when none is named", () => {
    const folders = ["pva_update_character release.path", "pva_rig_sheet rigPath"];
    for (const { tool, one } of all.filter(({ tool: { name }, one: { param } }) => folders.includes(`${name} ${param}`))) {
      put("lessons/series/physics/episodes/tides/frames/deep/still.png", STILL);
      put("lessons/frames/deep/still.png", STILL);
      put("lessons/series/physics/episodes/tides/clean/own.png", "mine");
      const [call] = callsOf(one, "frames/");
      expect(() => refuseReferencesGiven(root, tool.name, call!), `${tool.name} ${one.param}`).toThrow(/still\.png is kept as a reference only/);
      expect(() => refuseReferencesGiven(root, tool.name, callsOf(one, "clean/")[0]!)).not.toThrow();
    }
    // Looked into wholly: one in a references/ of the folder's own is as much in it.
    put("lessons/characters/guide/forms/face/r1/references/still.png", STILL);
    expect(() => refuseReferencesGiven(root, "pva_update_character", { owner: "lessons", id: "guide", release: { form: "face", release: "r1", path: "forms/face/r1" } })).toThrow(/references\/still\.png is kept as a reference only/);
    // A job's unit is where it reads from: what it reads of it is tried when it is found (job-references.test.ts). What it is given by name is refused here already.
    const job = (dir: string, params = {}) => refuseReferencesGiven(root, "pva_run_job", { job: "x", units: [{ id: "a", dir, params }] });
    rmSync(join(root, UNIT_FOLDER, "assets/copy.png"));
    rmSync(join(root, UNIT_FOLDER, "frames"), { recursive: true });
    put(`${UNIT_FOLDER}/references/x1.png`, STILL);
    expect(() => job(UNIT_FOLDER)).not.toThrow();
    expect(() => job(UNIT_FOLDER, { still: "references/x1.png" })).toThrow(/^units\[\]\.params\.\S+: references\/x1\.png is kept/);
    // A search for a word is no folder.
    expect(() => refuseReferencesGiven(root, "pva_search_local_media", { ...EPISODE, query: "assets" })).not.toThrow();
    put("lessons/series/physics/episodes/tides/assets/animation/visuals.mp4", STILL);
    const multitrack = registered.get("pva_compose_multitrack_video")!;
    expect(() => refuseReferencesGiven(root, multitrack.name, { ...EPISODE }, { schema: multitrack.parameters })).toThrow(/^videoPath: assets\/animation\/visuals\.mp4 is kept as a reference only/);
  });

  it("is refused one from a unit named only inside a parameter, by its names, its folder or its place, beside the path or around it", () => {
    const refused = (params: Named) => expect(() => refuseReferencesGiven(root, "pva_made_up", params), JSON.stringify(params)).toThrow(/copy\.png is kept as a reference only/);
    put("tide/scenes/010-shore/shots/010-sky/refs/copy.png", STILL);
    const still = "assets/copy.png";
    refused({ takes: [{ unit: { ...EPISODE }, still }] });
    refused({ takes: [{ ...EPISODE, shots: [{ still }] }] });
    refused({ takes: [{ id: "a", dir: UNIT_FOLDER, params: { still } }] });
    refused({ takes: [{ at: "lessons/physics/tides", still }] });
    refused({ units: ["lessons/physics/tides"], still });
    refused({ film: "tide", scenes: [{ scene: "010-shore", shots: [{ shot: "010-sky", still: "refs/copy.png" }] }] });
    // Two projects in a call: each is looked into.
    refused({ film: "tide", from: { channel: "lessons" }, still: join(root, "tide", still) });
    refused({ project: "lessons", takes: [{ dir: "tide", still }] });
    expect(() => refuseReferencesGiven(root, "pva_made_up", { takes: [{ at: "lessons/physics/none", still: "nothing/there.png" }, { channel: "nobody", still: "own.png" }] })).not.toThrow();
  });

  it("is refused one of a place of a channel or of its series, named from the place's own folder", () => {
    for (const level of ["lessons", "lessons/series/physics"]) {
      put(`${level}/locations/harbour/photos/still.png`, STILL);
      const { parameters } = registered.get("pva_location_set")!;
      const ask = (pictures: string[]) => () => refuseReferencesGiven(root, "pva_location_set", { ...EPISODE, location: "harbour", set: "a", pictures }, { schema: parameters });
      expect(ask(["photos/still.png"]), level).toThrow(/photos\/still\.png is kept as a reference only/);
      put(`${level}/locations/harbour/photos/still.png`, "mine");
      expect(ask(["photos/still.png"]), level).not.toThrow();
    }
  });

  it("is refused one by a list that names it, a list in that list, and a numbered name that counts it", () => {
    const at = "lessons/series/physics/episodes/tides";
    const stitch = (clip: string) => refuseReferencesGiven(root, "pva_stitch_video_clips", { ...EPISODE, clipPaths: [clip] });
    put(`${at}/refs/x1.png`, STILL);
    put(`${at}/refs/x%d.png`, "a name that counts");
    put(`${at}/clean/x%03d.png`, "a name that counts");
    put(`${at}/clean/x001.png`, "mine");
    put(`${at}/lists/a.txt`, "# the clips\nfile '../assets/own.png'\nfile ../refs/x1.png\n");
    put(`${at}/lists/b.mp4`, "ffconcat version 1.0\nfile 'a.txt'\n");
    put(`${at}/lists/quoted.txt`, "file '../refs/it'\\''s.png'\n");
    put(`${at}/refs/it's.png`, STILL);
    put(`${at}/lists/c.m3u8`, "#EXTM3U\n#EXT-X-MAP:URI=\"../refs/x1.png\"\n#EXTINF:1,\n../assets/own.png\n");
    put(`${at}/lists/clean.txt`, "file '../assets/own.png'\n");
    put(`${at}/lists/round.txt`, "file 'round.txt'\n");
    put(`${at}/lists/web.txt`, "ffconcat version 1.0\nfile 'https://example.org/x.png'\n");
    put(`${at}/lists/long.txt`, "file 'x'\n".repeat(20_001));
    for (const clip of ["refs/x%d.png", "lists/a.txt", "lists/b.mp4", "lists/quoted.txt", "lists/c.m3u8"]) expect(() => stitch(clip), clip).toThrow(/is kept as a reference only/);
    for (const clip of ["clean/x%03d.png", "lists/clean.txt"]) expect(() => stitch(clip), clip).not.toThrow();
    for (const clip of ["lists/round.txt", "lists/web.txt", "lists/long.txt"]) expect(() => stitch(clip), clip).toThrow(/is a list of files, and .* cannot be looked at/);
    // A text that says a picture's name is no list of files.
    put(`${at}/notes.txt`, "references/ferry.png\nassets/copy.png is the light I want\n");
    expect(() => refuseReferencesGiven(root, "pva_citations", { ...EPISODE, path: "notes.txt" })).not.toThrow();
  });

  // Two doors stand around every tool as registered: its unit's names (ADR-0097), then this one. Neither is the other's.
  const still = join(root, "tide/assets/copy.png");
  /** For each tool, the calls that name a unit and give it the picture, each with a name of the unit's that leads out, and with a good one. */
  const doors = new Map<string, { param: string; bad: string; good: string }[]>();
  for (const { tool, one } of all) {
    const guides = picturesGiven(tool.name).get(one.param.replace(/\[\]/g, "").split(".").at(-1)!) === "reference";
    if (guides || one.param in (LET_THROUGH[tool.name] ?? {})) continue;
    for (const call of callsOf(one, still)) {
      const good = JSON.stringify(call);
      const bad = good.replace(/"(channel|film|owner|project)":"(lessons|tide)"/g, '"$1":"../$2"');
      // A unit named by its folder alone has no name to hold.
      if (bad !== good) doors.set(tool.name, [...(doors.get(tool.name) ?? []), { param: one.param, bad, good }]);
    }
  }

  it("has a call to be refused for its unit's name and for the picture: more than 80 of them do", () => {
    expect(doors.size).toBeGreaterThan(80);
  });

  // One test a tool: what all of them take together is no one test's to take.
  it.each([...doors.keys()])("is refused first for a unit's name that leads out, and with a good name for the picture (%s)", async (name) => {
    vi.stubGlobal("fetch", async () => { throw new Error("no test asks a provider"); });
    const wrong: string[] = [];
    const refused = async (params: string): Promise<unknown> => registered.get(name)!.execute("c", JSON.parse(params), AbortSignal.abort(), undefined, {}).then(() => "it ran", (error: unknown) => error);
    try {
      for (const { param, bad, good } of doors.get(name)!) {
        const [forName, forPicture] = [await refused(bad), await refused(good)];
        if (!(forName instanceof UnitNameError)) wrong.push(`${name} ${param}, a name that leads out: ${forName}`);
        if (!/kept as a reference only/.test(String(forPicture))) wrong.push(`${name} ${param}, a good name: ${forPicture}`);
      }
    } finally {
      vi.unstubAllGlobals();
    }
    expect(wrong).toEqual([]);
  });

  // Through what the extension registers, called as a harness calls it: the door is not there unless it is put there.
  it("refuses one as content through the registration itself, and lets one guide", async () => {
    const asked = vi.fn(async () => { throw new Error("no test asks a provider"); });
    vi.stubGlobal("fetch", asked);
    const ctx = { modelRegistry: { getApiKeyForProvider: async () => undefined } };
    const said = async (name: string, params: Record<string, unknown>): Promise<string> => {
      try {
        const answer = await registered.get(name)!.execute("c", { ...EPISODE, ...params }, undefined, undefined, ctx) as { content: { text: string }[] };
        return answer.content[0]!.text;
      } catch (error) {
        return (error as Error).message;
      }
    };
    try {
      for (const [name, params] of [
        ["pva_compose_multitrack_video", { videoPath: "assets/copy.png" }], ["pva_stitch_video_clips", { clipPaths: ["assets/own.png", "assets/copy.png"] }],
        ["pva_generate_wan_video", { name: "a", prompt: "x", imagePath: "assets/copy.png" }], ["pva_generate_minimax_h3_video", { shotId: "a", prompt: "x", firstFramePath: "assets/copy.png" }],
      ] as const) expect(await said(name, params), name).toMatch(/copy\.png is kept as a reference only.*What is made from it would be it/);
      const guided = await said("pva_generate_image", { sceneId: "s1", prompt: "x", provider: "openai-codex", referenceImagePaths: ["assets/copy.png"], referenceIds: ["ferry"] });
      expect(guided).not.toMatch(/reference only/);
      expect(guided).toMatch(/ChatGPT|openai-codex|log/i);
      expect(asked).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe.skipIf(process.platform === "win32")("what is no ordinary file", () => {
  /** The door asked in a process of its own, which is ended if it waits. */
  const asked = async (tool: string, params: Record<string, unknown>, most?: number) => {
    const door = new URL("../src/reference-door.ts", import.meta.url).href;
    const code = `import { refuseReferencesGiven } from ${JSON.stringify(door)};
      try { refuseReferencesGiven(process.argv[1], process.argv[2], JSON.parse(process.argv[3])); console.log("let through"); } catch (error) { console.log(error.message); }`;
    const from = performance.now();
    const said = await promisify(execFile)(process.execPath, ["--import", "tsx", "--input-type=module", "-e", code, root, tool, JSON.stringify(params)], { ...(most ? { timeout: most } : {}), killSignal: "SIGKILL" })
      .then(({ stdout }) => stdout, (error: Error & { killed?: boolean }) => (error.killed ? "it waited" : error.message));
    return { said, ms: performance.now() - from };
  };

  it.each(["pva_analyze_audio", "pva_probe_media", "pva_run_job"])("is refused before it is opened: a pipe, a device, one a list names (%s)", async (tool) => {
    const unit = join(root, "lessons/series/physics/episodes/tides");
    execFileSync("mkfifo", [join(unit, "assets/pipe.wav")]);
    put("lessons/series/physics/episodes/tides/assets/list.txt", "file pipe.wav\n");
    const quiet = await asked(tool, { ...EPISODE, path: "assets/own.png" });
    expect(quiet.said).toBe("let through\n");
    for (const [path, named] of [["assets/pipe.wav", "assets/pipe.wav"], ["/dev/zero", "/dev/zero"], ["assets/list.txt", "pipe.wav, which assets/list.txt names,"]] as const) {
      expect((await asked(tool, { ...EPISODE, path }, Math.ceil(quiet.ms * 10))).said, path).toBe(`path: ${named} is not a file: a pipe, a device or a socket is not opened\n`);
    }
  }, 60_000);
});
