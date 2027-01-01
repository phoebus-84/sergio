/**
 * The tools a person may run (ADR-0085): the one list, what each is called
 * with, and who a run says it is. The routes are the gateway's to test.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { reserveSpend } from "@studio/contracts/src/budget.mjs";
import { createFilm, createScene, createShot, editCut, unitOf } from "@studio/film";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import * as door from "../mcp/operator.mjs";
import { createToolHost, runHostedTool, type HostedTool } from "../mcp/host.js";
import { OPERATOR_TOOLS, LEFT_OUT, openOperatorTools, prepareParams, type OperatorTool, type OperatorTools, type RunUnit } from "../mcp/operator-tools.js";
import { runActor, runContext, withRunContext } from "../src/run-context.js";
import { NONVERBAL_EMOTIONS } from "../src/nonverbal-audio.js";
import { settleLeftover } from "../src/rented-ledger.js";
import { includedCall, paidCall } from "../src/spend.js";

// The door's types are written by hand: each is what the module gives, or this does not compile.
const _open: typeof door.openOperatorTools = openOperatorTools;
const _prepare: typeof door.prepareParams = prepareParams;

const EPISODE: RunUnit = { channel: "kitchen", series: "basics", episode: "ep-one", film: false };
const SHOT: RunUnit = { channel: "tide", series: "010-shore", episode: "010-sky", film: true };
const SCENE: RunUnit = { channel: "tide", series: "010-shore", episode: "_", film: true };
const FILM: RunUnit = { channel: "tide", series: "_", episode: "_", film: true };

const hasFfmpeg = spawnSync("ffmpeg", ["-version"]).status === 0;
const EMOTION = NONVERBAL_EMOTIONS[0];

let library: string;
let tools: OperatorTools;

beforeAll(async () => {
  library = mkdtempSync(join(tmpdir(), "pva-operator-"));
  tools = await openOperatorTools({ cwd: library, environment: { AVG_LIBRARY_ROOT: library } });
}, 60_000);

afterAll(async () => {
  await tools?.close();
  rmSync(library, { recursive: true, force: true });
});

const tool = (name: string): OperatorTool => tools.get(name)!;

describe("the list of a person's tools", () => {
  it("is every tool on the allowlist, each registered by the studio's extension", () => {
    expect(door.openOperatorTools).toBe(openOperatorTools);
    expect(tools.list().map((t) => t.name)).toEqual(Object.keys(OPERATOR_TOOLS));
    for (const t of tools.list()) {
      expect(t.parameters, t.name).toMatchObject({ type: "object" });
      expect(t.label && t.description, t.name).toBeTruthy();
      expect(t.readOnly || t.kind !== "read", `${t.name} is for reading, so it only reads`).toBe(true);
    }
  });

  it("takes the research tools on an episode and on a film's unit: no parameter of theirs is a unit's name that means something else", () => {
    for (const unit of [EPISODE, SHOT]) {
      for (const [name, sent] of [
        ["pva_add_research_source", { title: "A page", url: "https://example.org", level: "channel" }], ["pva_research_sources", { query: "tide" }], ["pva_citations", { path: "notes.md" }],
        ["pva_search_reference_pictures", { title: "A film", director: "D. Rector" }], ["pva_save_reference_picture", { file: "references/a.png", use: "reference-only", title: "A film" }], ["pva_reference_pictures", {}],
      ] as const) {
        const prepared = prepareParams(tool(name), unit, sent);
        const own = name === "pva_search_reference_pictures" ? {} : { channel: unit.channel, series: unit.series, episode: unit.episode };
        expect(prepared, name).toEqual({ ok: true, params: { ...sent, ...own } });
      }
    }
  });

  it("takes a character for a release by its id alone, and refuses another owner's, whoever that is; the agent's own call is held by nothing here", () => {
    const release = tool("pva_release_model");
    for (const unit of [EPISODE, SHOT]) {
      expect(prepareParams(release, unit, { modelPath: "assets/models/a.glb", character: "guide" })).toMatchObject({ ok: true, params: { character: "guide", channel: unit.channel, series: unit.series, episode: unit.episode } });
      for (const character of ["other/guide", `${unit.channel}/guide`, `${unit.channel}/${unit.series}/guide`, "../guide", `${unit.channel}\\guide`, ".", "..", "_", "", "a".repeat(65)]) {
        expect(prepareParams(release, unit, { modelPath: "assets/models/a.glb", character }), character).toMatchObject({ ok: false, reason: "params", problems: [{ path: "$.character" }] });
      }
      // So is one asked about.
      expect(prepareParams(tool("pva_estimate_cost"), unit, { tool: "pva_release_model", params: { character: "other/guide" } }, (name) => tools.get(name))).toMatchObject({ ok: false, problems: [{ path: "$.params.character" }] });
    }
  });

  it("holds no tool a person has a route for, nor one of the agent's own", () => {
    for (const name of [
      "pva_claim_stage", "pva_complete_stage", "pva_run_stage", "pva_run_pipeline", "pva_request_approval", "pva_snapshot", "pva_journal",
      "pva_create_channel", "pva_create_series", "pva_create_episode", "pva_create_film", "pva_create_scene", "pva_create_shot", "pva_create_character",
      "pva_load_skill", "pva_config", "pva_report_issue", "pva_run_job", "pva_compose_videos",
    ]) expect(tools.get(name), name).toBeNull();
  });

  it("holds the research tools, those that only read said so", () => {
    const research = Object.entries(OPERATOR_TOOLS).filter(([, t]) => t.kind === "research").map(([name]) => name);
    expect(research).toEqual([
      "pva_location_sets", "pva_fetch_media", "pva_index_media_meaning", "pva_reuse_local_media", "pva_derive_media", "pva_mapillary", "pva_poly_haven", "pva_create_source",
      "pva_add_research_source", "pva_save_reference_picture", "pva_ingest_footage", "pva_footage", "pva_inspect_media",
    ]);
    for (const name of ["pva_search_media", "pva_search_local_media", "pva_check_provenance", "pva_sources", "pva_research_sources", "pva_citations", "pva_search_reference_pictures", "pva_reference_pictures"]) expect(tool(name)).toMatchObject({ kind: "read", readOnly: true });
  });

  it("leaves out, with why, a tool that a parameter could turn on another place, that runs commands, or that writes in the unit unkept", () => {
    expect(Object.keys(LEFT_OUT).sort()).toEqual([
      "pva_blender_create_scene", "pva_render_terminal",
    ]);
    for (const [name, why] of Object.entries(LEFT_OUT)) {
      expect([name, tools.get(name), name in OPERATOR_TOOLS]).toEqual([name, null, false]);
      expect(why.length, name).toBeGreaterThan(20);
    }
  });

  it("is open on one library of a process at a time, and puts the environment back", async () => {
    await expect(openOperatorTools({ cwd: "/elsewhere" })).rejects.toThrow(/another library/);
    expect(process.env.AVG_LIBRARY_ROOT).toBe(library);
  });
});

describe("a stop of what has several parts", () => {
  it.skipIf(!hasFfmpeg)("ends an ingest stopped as it measures a clip as stopped, saying what is logged, what is missing and what was not brought in", async () => {
    createFilm(library, { slug: "ebb", title: "Ebb" });
    const camera = mkdtempSync(join(tmpdir(), "pva-operator-camera-"));
    try {
      const [first, second] = ["a.mp4", "b.mp4"].map((name, index) => {
        execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `testsrc=size=320x180:rate=24:duration=${index + 2}`, "-c:v", "libx264", "-pix_fmt", "yuv420p", join(camera, name)]);
        return join(camera, name);
      });
      const controller = new AbortController();
      const media = join(library, "ebb/footage/media");
      // The copy is in: its measurements are what runs now.
      const watch = setInterval(() => { if (existsSync(media) && readdirSync(media).length > 0) controller.abort(); }, 2);
      const context = { origin: "human", actor: "human", correlationId: "run_1" } as const;
      const result = await tools.run("pva_ingest_footage", { film: "ebb", files: [first, second] }, { signal: controller.signal, context, onUpdate: () => {} }).finally(() => clearInterval(watch));
      const details = result.details as { code: string; clips: { id: string }[]; missing: { clip: string; what: string[] }[]; notBrought: string[] };
      expect(result).toMatchObject({ isError: true, stopped: true, details: { code: "cancelled", notBrought: [second] } });
      const logged = JSON.parse(readFileSync(join(library, "ebb/footage/catalog.json"), "utf8")).clips as { id: string }[];
      expect(details.clips.map(({ id }) => id)).toEqual(logged.map(({ id }) => id));
      expect(details.missing).toEqual([{ clip: logged[0]!.id, what: expect.arrayContaining(["its proxy"]) }]);
      const text = String(result.content![0]!.text);
      expect(text).toContain(`✅ ${logged[0]!.id}`);
      expect(text).toMatch(/not made: .*its proxy/);
      expect(text).toContain(`Not brought in: ${second}`);
      expect(text).not.toContain("could not be made");
    } finally {
      rmSync(camera, { recursive: true, force: true });
    }
  }, 60_000);

  it.skipIf(!hasFfmpeg)("ends a render stopped as it probes what its cut reads as stopped, and one that breaks for another reason as failed", async () => {
    createFilm(library, { slug: "neap", title: "Neap" });
    createScene(library, { film: "neap", slug: "010-pier", title: "Pier" });
    const bin = mkdtempSync(join(tmpdir(), "pva-operator-bin-"));
    const path = process.env.PATH;
    try {
      const media = join(library, "neap/footage/media");
      mkdirSync(media, { recursive: true });
      execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=320x180:rate=24:duration=1", join(media, "good.mp4")]);
      writeFileSync(join(media, "bad.mp4"), "no picture at all");
      const shot = (slug: string, file: string) => {
        createShot(library, { film: "neap", scene: "010-pier", slug, title: slug, source: "footage", durationSeconds: 1 });
        editCut(library, unitOf("neap", "010-pier", slug), [{ op: "add-clip", track: "v1", clip: { id: "a", source: { project: `footage/media/${file}` }, duration: 24 } }]);
      };
      shot("010-good", "good.mp4");
      shot("020-bad", "bad.mp4");
      const render = (slug: string, signal: AbortSignal) => tools.run("pva_render_cut", { film: "neap", scene: "010-pier", shot: slug }, {
        signal, context: { origin: "human", actor: "human", correlationId: "run_1" }, onUpdate: () => {},
      });

      // Asked before the probe starts.
      expect(await render("010-good", AbortSignal.abort())).toMatchObject({ isError: true, stopped: true, details: { code: "PROCESS_CANCELLED" } });

      // Asked while it runs: an ffprobe that says it started, and never ends.
      const started = join(bin, "started");
      writeFileSync(join(bin, "ffprobe"), `#!/bin/sh\n: > '${started}'\nexec sleep 60\n`, { mode: 0o755 });
      process.env.PATH = `${bin}:${path}`;
      const controller = new AbortController();
      const watch = setInterval(() => { if (existsSync(started)) controller.abort(); }, 2);
      const midway = await render("010-good", controller.signal).finally(() => clearInterval(watch));
      process.env.PATH = path;
      expect(midway).toMatchObject({ isError: true, stopped: true, details: { code: "PROCESS_CANCELLED" } });

      // A file that is no picture is that, and nothing of a stop.
      expect(await render("020-bad", new AbortController().signal)).toMatchObject({ isError: true, stopped: false, details: { code: "invalid-cut" } });
      // After a stop was asked too: what the cut reads is not there, whatever was asked.
      rmSync(join(media, "good.mp4"));
      expect(await render("010-good", AbortSignal.abort())).toMatchObject({ isError: true, stopped: false });
    } finally {
      process.env.PATH = path;
      rmSync(bin, { recursive: true, force: true });
    }
  }, 60_000);
});

describe("what a tool is called with", () => {
  it("names the unit of the address in the words each tool has for it", () => {
    expect(prepareParams(tool("pva_synthesize_nonverbal_audio"), EPISODE, { cueId: "surf", emotion: EMOTION, durationSeconds: 2 }))
      .toEqual({ ok: true, params: { channel: "kitchen", series: "basics", episode: "ep-one", cueId: "surf", emotion: EMOTION, durationSeconds: 2 } });
    expect(prepareParams(tool("pva_music"), FILM, {})).toEqual({ ok: true, params: { channel: "tide", series: "_", episode: "_" } });
    expect(prepareParams(tool("pva_render_cut"), SHOT, { quality: "preview" })).toEqual({ ok: true, params: { film: "tide", scene: "010-shore", shot: "010-sky", quality: "preview" } });
    // The tools of a cut name an episode too, for the agent (ADR-0116): a run is told its film's unit one way, and a person has an episode's cut by its routes.
    expect(prepareParams(tool("pva_render_cut"), SHOT, { channel: "tide" })).toEqual({ ok: true, params: { film: "tide", scene: "010-shore", shot: "010-sky" } });
    expect(prepareParams(tool("pva_render_cut"), FILM, { scene: "_" })).toEqual({ ok: true, params: { film: "tide" } });
    expect(prepareParams(tool("pva_styles"), EPISODE, {})).toEqual({ ok: true, params: { project: "kitchen" } });
    expect(prepareParams(tool("pva_capability_status"), EPISODE, {})).toEqual({ ok: true, params: { channel: "kitchen", series: "basics" } });
  });

  it("holds the rest to the tool's own schema, inside a list too", () => {
    expect(prepareParams(tool("pva_generate_images"), EPISODE, { images: [{ sceneId: "s1" }] }))
      .toEqual({ ok: false, reason: "params", problems: [{ path: "$.images[0].prompt", message: "is required" }] });
    expect(prepareParams(tool("pva_render_cut"), SHOT, { quality: "best" })).toMatchObject({ ok: false, reason: "params" });
  });

  it("refuses what a schema does not name inside an object or a list, which a tool would write as it is", () => {
    expect(prepareParams(tool("pva_footage"), FILM, { annotate: { id: "c1", notes: "dusk", path: "../../elsewhere" } }))
      .toEqual({ ok: false, reason: "params", problems: [{ path: "$.annotate.path", message: "is not a parameter of pva_footage" }] });
    expect(prepareParams(tool("pva_generate_images"), EPISODE, { images: [{ sceneId: "s1", prompt: "a", provder: "x" }] })).toMatchObject({ problems: [{ path: "$.images[0].provder" }] });
    expect(prepareParams(tool("pva_edit_audio"), EPISODE, { recipe: { anything: 1 } })).toMatchObject({ ok: true });
    expect(prepareParams(tool("pva_retarget_clip"), EPISODE, { rigPath: "r.glb", sourcePath: "s.glb", name: "walk", map: { Hips: "hips" } })).toMatchObject({ ok: true });
  });

  it("lets a unit's name through in what a tool takes as opaque data, and nowhere else", () => {
    const comfy = tool("pva_comfyui_run");
    const inputs = { scene: "a wide shot of the sea", shot: 3, project: "tide", episode: "one", channel: 2 };
    expect(prepareParams(comfy, EPISODE, { workflow: "w", name: "a", inputs })).toMatchObject({ ok: true, params: { inputs } });
    expect(prepareParams(comfy, EPISODE, { workflow: "w", batch: [{ name: "a", inputs }, { name: "b", inputs }] })).toMatchObject({ ok: true, params: { batch: [{ inputs }, { inputs }] } });
    expect(prepareParams(tool("pva_edit_audio"), EPISODE, { recipe: { tracks: [{ id: "scene", scene: "s1" }] } })).toMatchObject({ ok: true });
    expect(prepareParams(tool("pva_retarget_clip"), EPISODE, { rigPath: "r.glb", sourcePath: "s.glb", name: "walk", map: { shot: "hips" } })).toMatchObject({ ok: true });
    expect(prepareParams(tool("pva_synthesize_speech"), EPISODE, { sceneId: "s1", text: "a", voiceSettings: { scene: 0.4 } })).toMatchObject({ ok: true });
    // Beside the inputs, a run of the batch is the tool's own to read.
    expect(prepareParams(comfy, EPISODE, { workflow: "w", batch: [{ name: "a", episode: "ep-two", inputs }] })).toMatchObject({ reason: "unit", problems: [{ path: "$.batch[0].episode" }] });
    expect(prepareParams(comfy, EPISODE, { workflow: "w", name: "a", inputs, episode: "ep-two" })).toMatchObject({ reason: "unit", problems: [{ path: "$.episode" }] });
    // What is let through is still held to the schema.
    expect(prepareParams(comfy, EPISODE, { workflow: "w", name: "a", inputs: { scene: { path: "a" } } })).toMatchObject({ reason: "params" });
  });

  it("says of every place a listed tool's schema leaves open that it is opaque data", () => {
    const openPlaces = (schema: unknown, path: string): string[] => {
      const node = (schema ?? {}) as Record<string, any>;
      if (node.anyOf ?? node.oneOf) return (node.anyOf ?? node.oneOf).flatMap((branch: unknown) => openPlaces(branch, path));
      if (node.type === "array") return openPlaces(node.items, `${path}[]`);
      if (node.properties) return Object.entries(node.properties).flatMap(([name, each]) => openPlaces(each, `${path}.${name}`));
      return node.type === "object" || !(node.type || "const" in node || node.enum) ? [path] : [];
    };
    for (const t of tools.list()) expect([t.name, [...t.opaque, ...(t.asksOfAnother ? ["$.params"] : [])].sort()]).toEqual([t.name, openPlaces(t.parameters, "$").sort()]);
  });

  it("refuses another unit named below the top, in what the schema names, in a union and in what it leaves open", () => {
    expect(prepareParams(tool("pva_generate_images"), EPISODE, { images: [{ sceneId: "s1", prompt: "a", episode: "ep-two" }] }))
      .toEqual({ ok: false, reason: "unit", problems: [{ path: "$.images[0].episode", message: "names a unit below the top: the run is of kitchen/basics/ep-one, which the address names" }] });
    // Open, and not said to be opaque: the tool may read it as its unit.
    const open = { name: "fx", parameters: { type: "object", properties: { more: {}, map: { type: "object", additionalProperties: true } } } };
    expect(prepareParams(open, EPISODE, { more: { deep: [{ episode: "ep-two" }] } })).toMatchObject({ reason: "unit", problems: [{ path: "$.more.deep[0].episode" }] });
    expect(prepareParams(open, EPISODE, { map: { channel: "garden" } })).toMatchObject({ reason: "unit", problems: [{ path: "$.map.channel" }] });
    const union = { name: "fx", parameters: { type: "object", properties: { m: { anyOf: [{ type: "string" }, { type: "object", required: ["path"], properties: { path: { type: "string" } } }] } } } };
    expect(prepareParams(union, EPISODE, { m: { path: "a" } })).toMatchObject({ ok: true });
    expect(prepareParams(union, EPISODE, { m: { path: "a", extra: 1 } })).toMatchObject({ reason: "params", problems: [{ path: "$.m.extra" }] });
    expect(prepareParams(union, EPISODE, { m: { path: "a", series: "x" } })).toMatchObject({ reason: "unit", problems: [{ path: "$.m.series" }] });
    // What the schema itself names there is the tool's: the scene a clip was shot for.
    expect(prepareParams(tool("pva_footage"), FILM, { annotate: { id: "c", scene: "010-shore" } })).toMatchObject({ ok: true });
    // And a recipe's own `source` is no channel source.
    expect(prepareParams(tool("pva_edit_audio"), EPISODE, { recipe: { tracks: [{ clips: [{ source: { take: "t" } }] }] } })).toMatchObject({ ok: true });
  });

  it("runs the steps of a place's 3D set on a film itself, or for the episode of the address, which pays", () => {
    const names = ["pva_location_set", "pva_location_views", "pva_location_splat", "pva_location_mesh", "pva_location_sets"];
    expect(tools.list().filter(({ filmOrEpisode }) => filmOrEpisode).map(({ name }) => name).sort()).toEqual([...names].sort());
    const sent = { location: "yard", set: "a", pictures: ["a.png"], viewsId: "v", path: "orbit" };
    for (const name of names) {
      const params = Object.fromEntries(Object.entries(sent).filter(([key]) => key in (tool(name).parameters.properties as object)));
      expect(prepareParams(tool(name), FILM, params), name).toEqual({ ok: true, params: { ...params, film: "tide" } });
      expect(prepareParams(tool(name), EPISODE, params), name).toEqual({ ok: true, params: { ...params, channel: "kitchen", series: "basics", episode: "ep-one" } });
      for (const unit of [SCENE, SHOT]) expect(prepareParams(tool(name), unit, params), name).toMatchObject({ ok: false, reason: "unit", problems: [{ path: "$.scene" }] });
      // Another episode is not made to pay by naming it.
      for (const other of [{ episode: "ep-two" }, { channel: "garden" }, { film: "tide" }]) expect(prepareParams(tool(name), EPISODE, { ...params, ...other }), name).toMatchObject({ ok: false, reason: "unit" });
    }
  });

  it("runs on a film's levels what works there, its settings the film's or the scene's, and refuses an episode's tool plainly", () => {
    for (const unit of [FILM, SCENE, SHOT]) {
      const prepared = prepareParams(tool("pva_search_media"), unit, { query: "tide" });
      expect(prepared).toEqual({ ok: true, params: { channel: "tide", query: "tide", ...(unit === FILM ? {} : { series: "010-shore" }) } });
      for (const name of ["pva_compose_video", "pva_layout_sheet", "pva_compose_multitrack_video", "pva_extend_episode"]) {
        expect(prepareParams(tool(name), unit, {}), name).toMatchObject({ ok: false, reason: "unit", problems: [{ message: expect.stringContaining("series' episode") }] });
      }
    }
    expect(prepareParams(tool("pva_capability_status"), FILM, {})).toEqual({ ok: true, params: { channel: "tide" } });
    expect(prepareParams(tool("pva_fetch_media"), FILM, { provider: "met", id: "1", name: "a" })).toMatchObject({ ok: true, params: { series: "_", episode: "_" } });
  });

  it("runs a real archive tool on the film itself", async () => {
    createFilm(library, { slug: "tide", title: "Tide" });
    for (const [name, sent] of [["pva_search_media", { query: "tide", providers: [] }], ["pva_check_provenance", {}], ["pva_search_local_media", { query: "" }], ["pva_sources", {}]] as const) {
      const prepared = prepareParams(tool(name), FILM, sent);
      if (!prepared.ok) throw new Error(JSON.stringify(prepared));
      const result = await tools.run(name, prepared.params, { signal: new AbortController().signal, context: { origin: "human", actor: "human", correlationId: "run_1" }, onUpdate: () => {} });
      expect([name, result.isError, result.content], name).toEqual([name, false, expect.anything()]);
    }
  });

  it("asks for media by what they show from the unit of the address, a scene looked for apart from the scene asked from", async () => {
    const find = tool("pva_find_by_meaning");
    expect(find).toMatchObject({ kind: "read", readOnly: true, episodeOnly: false });
    const shot: RunUnit = { channel: "tide", series: "010-shore", episode: "010-sky", film: true };
    const episode: RunUnit = { channel: "sample", series: "one", episode: "today", film: false };
    for (const [unit, sent] of [[FILM, { description: "rain" }], [shot, { description: "rain", forScene: "020-wood" }], [episode, { description: "rain" }]] as const) {
      const { film: _film, ...names } = unit;
      expect(prepareParams(find, unit, sent)).toEqual({ ok: true, params: { ...names, ...sent } });
    }
    expect(prepareParams(find, episode, { description: "rain", film: "tide" })).toMatchObject({ ok: false });
    const id = "held:assets/images/x.source.json";
    expect(prepareParams(tool("pva_find_similar_media"), shot, { id })).toMatchObject({ ok: true });
    expect(prepareParams(tool("pva_pick_different_media"), shot, { ids: [id], keep: 1 })).toMatchObject({ ok: true });

    const before = process.env.SERGIO_MODELS_DIR;
    process.env.SERGIO_MODELS_DIR = "/no/models";
    try {
      const said = await tools.run("pva_find_by_meaning", { channel: "tide", series: "_", episode: "_", description: "rain" }, { signal: new AbortController().signal, context: { origin: "human", actor: "human", correlationId: "run_1" }, onUpdate: () => {} });
      expect(said).toMatchObject({ isError: true, details: { code: "model-missing", message: expect.stringContaining("sergio meaning install") } });
    } finally {
      if (before === undefined) delete process.env.SERGIO_MODELS_DIR;
      else process.env.SERGIO_MODELS_DIR = before;
    }
  });

  it("gives a research tool the part of the unit it names", () => {
    expect(prepareParams(tool("pva_search_local_media"), EPISODE, { query: "" })).toEqual({ ok: true, params: { channel: "kitchen", query: "" } });
    expect(prepareParams(tool("pva_ingest_footage"), SHOT, { files: ["/a.mov"] })).toEqual({ ok: true, params: { film: "tide", scene: "010-shore", shot: "010-sky", files: ["/a.mov"] } });
    expect(prepareParams(tool("pva_create_source"), EPISODE, { name: "poem", title: "Poem", channel: "garden" })).toMatchObject({ ok: false, reason: "unit" });
  });

  it("refuses an integration's tool another unit as it does the studio's own", () => {
    expect(prepareParams(tool("pva_generate_wan_video"), EPISODE, { name: "a", prompt: "b", imagePath: "c.png", episode: "ep-two" })).toMatchObject({ ok: false, reason: "unit" });
  });
});

describe("who runs a tool", () => {
  const person = { origin: "human", actor: "human", correlationId: "run_1" } as const;

  it("is nobody said, and the agent in the journal, when no host says", () => {
    expect([runContext(), runActor()]).toEqual([undefined, "pi"]);
  });

  it("is around the tool's execute, after its awaits, and not around another run", async () => {
    const host = createToolHost({ mode: "test", cwd: library, modelRegistry: { getApiKeyForProvider: async () => undefined }, notify: () => {}, setStatus: () => {}, message: () => {} });
    const who: HostedTool = {
      name: "fx_who", description: "Says who runs it.", parameters: {},
      execute: async () => { await new Promise((done) => setTimeout(done, 2)); return { details: runContext() }; },
    };
    (host.api.registerTool as (t: HostedTool) => void)(who);
    const [a, b, none] = await Promise.all([
      runHostedTool(host, "fx_who", {}, { context: person }),
      runHostedTool(host, "fx_who", {}, { context: { ...person, correlationId: "run_2" } }),
      runHostedTool(host, "fx_who", {}),
    ]);
    expect([a.details, b.details, none.details]).toEqual([person, { ...person, correlationId: "run_2" }, undefined]);
  });

  it("is the actor of what the run spends, and of what the subscription covers", async () => {
    const spent = async (episode: string, context?: typeof person) => {
      const target = { libraryRoot: library, channel: "kitchen", series: "basics", episode };
      const dir = join(library, "kitchen", "series", "basics", "episodes", episode);
      mkdirSync(dir, { recursive: true });
      const perform = vi.fn(async () => ({ value: null }));
      const work = async () => {
        const call = { capability: "image.generate", provider: "fake", model: "fake", purpose: "image s1" };
        await paidCall(target, { ...call, estimate: { estimate: { currency: "USD", micros: 5_000 }, priced: true, profile: "fake@v1" } }, perform);
        await includedCall(target, call, async () => null);
      };
      await (context ? withRunContext(context, work) : work());
      expect(perform).toHaveBeenCalledOnce();
      return parseJournal(readFileSync(join(dir, JOURNAL_RELATIVE_PATH), "utf-8")).map((line) => line.actor);
    };
    // A leftover machine settled in a person's run is theirs to have settled, as its reservation is.
    const settled = async (context?: typeof person) => {
      const dir = join(library, "kitchen", "series", "basics", "episodes", context ? "left-by-a-person" : "left-by-the-agent");
      mkdirSync(dir, { recursive: true });
      const episode = { channel: "kitchen", series: "basics", episode: context ? "left-by-a-person" : "left-by-the-agent" };
      const reserved = await reserveSpend(dir, { episode, capability: "machine.rent", provider: "fake", profile: "m", purpose: "p", estimate: { currency: "USD", micros: 5_000 }, priced: true, envelope: null, detail: { machine: "m", maxPerHour: 1 } });
      if (!reserved.ok) throw new Error("not reserved");
      const spend = { ledger: relative(library, dir), episode, reserveId: reserved.reserveId, unit: "u" };
      const lease = { id: "l1", machine: "m", provider: "fake", type: "t", pricePerHour: 1, meta: { spend } } as unknown as Parameters<typeof settleLeftover>[1];
      const work = () => settleLeftover(library, lease, { cost: 0.004, seconds: 10 } as Parameters<typeof settleLeftover>[2]);
      expect(await (context ? withRunContext(context, work) : work())).toMatchObject({ settled: true });
      return parseJournal(readFileSync(join(dir, JOURNAL_RELATIVE_PATH), "utf-8")).find((line) => line.type === "spend-settled")!.actor;
    };
    expect([await settled(person), await settled()]).toEqual(["human", "pi"]);
    expect(new Set(await spent("by-a-person", person))).toEqual(new Set(["human"]));
    expect(new Set(await spent("by-the-agent"))).toEqual(new Set(["pi"]));
  });
});
