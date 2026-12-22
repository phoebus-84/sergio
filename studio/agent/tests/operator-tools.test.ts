/**
 * The tools a person may run (ADR-0085): the one list, what each is called
 * with, and who a run says it is. The routes are the gateway's to test.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import * as door from "../mcp/operator.mjs";
import { createToolHost, runHostedTool, type HostedTool } from "../mcp/host.js";
import { OPERATOR_TOOLS, UNSAFE_TOOLS, openOperatorTools, prepareParams, type OperatorTool, type OperatorTools, type RunUnit } from "../mcp/operator-tools.js";
import { runActor, runContext, withRunContext } from "../src/run-context.js";
import { includedCall, paidCall } from "../src/spend.js";

// The door's types are written by hand: each is what the module gives, or this does not compile.
const _open: typeof door.openOperatorTools = openOperatorTools;
const _prepare: typeof door.prepareParams = prepareParams;

const EPISODE: RunUnit = { channel: "kitchen", series: "basics", episode: "ep-one", film: false };
const SHOT: RunUnit = { channel: "tide", series: "010-shore", episode: "010-sky", film: true };
const FILM: RunUnit = { channel: "tide", series: "_", episode: "_", film: true };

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
      "pva_fetch_media", "pva_reuse_local_media", "pva_derive_media", "pva_mapillary", "pva_poly_haven", "pva_create_source", "pva_ingest_footage", "pva_footage",
    ]);
    for (const name of ["pva_search_media", "pva_search_local_media", "pva_check_provenance", "pva_sources"]) expect(tool(name)).toMatchObject({ kind: "read", readOnly: true });
  });

  it("leaves out, with why, a tool whose shell command or path a parameter could take over", () => {
    expect(Object.keys(UNSAFE_TOOLS)).toEqual(["pva_probe_media", "pva_inspect_media", "pva_render_terminal", "pva_register_take"]);
    for (const name of Object.keys(UNSAFE_TOOLS)) expect([name, tools.get(name), name in OPERATOR_TOOLS]).toEqual([name, null, false]);
  });

  it("is open on one library of a process at a time, and puts the environment back", async () => {
    await expect(openOperatorTools({ cwd: "/elsewhere" })).rejects.toThrow(/another library/);
    expect(process.env.AVG_LIBRARY_ROOT).toBe(library);
  });
});

describe("what a tool is called with", () => {
  it("names the unit of the address in the words each tool has for it", () => {
    expect(prepareParams(tool("pva_synthesize_sound"), EPISODE, { soundId: "surf", kind: "wind", durationSeconds: 2 }))
      .toEqual({ ok: true, params: { channel: "kitchen", series: "basics", episode: "ep-one", soundId: "surf", kind: "wind", durationSeconds: 2 } });
    expect(prepareParams(tool("pva_music"), FILM, {})).toEqual({ ok: true, params: { channel: "tide", series: "_", episode: "_" } });
    expect(prepareParams(tool("pva_render_cut"), SHOT, { quality: "preview" })).toEqual({ ok: true, params: { film: "tide", scene: "010-shore", shot: "010-sky", quality: "preview" } });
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

  it("gives a research tool the part of the unit it names", () => {
    expect(prepareParams(tool("pva_search_local_media"), EPISODE, { query: "" })).toEqual({ ok: true, params: { channel: "kitchen", query: "" } });
    expect(prepareParams(tool("pva_ingest_footage"), SHOT, { files: ["/a.mov"] })).toEqual({ ok: true, params: { film: "tide", scene: "010-shore", shot: "010-sky", files: ["/a.mov"] } });
    expect(prepareParams(tool("pva_create_source"), EPISODE, { name: "poem", title: "Poem", channel: "garden" })).toMatchObject({ ok: false, reason: "unit" });
  });

  it("refuses an integration's tool another unit as it does the studio's own", () => {
    expect(prepareParams(tool("pva_render_graphics"), EPISODE, { contentKind: "title", text: "a", source: "poem" })).toMatchObject({ ok: false, reason: "unit" });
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
    expect(new Set(await spent("by-a-person", person))).toEqual(new Set(["human"]));
    expect(new Set(await spent("by-the-agent"))).toEqual(new Set(["pi"]));
  });
});
