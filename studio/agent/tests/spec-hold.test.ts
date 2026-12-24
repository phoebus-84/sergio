// ---------------------------------------------------------------------------
// A spec sent back holds the building of its episode (ADR-0107, #360)
// ---------------------------------------------------------------------------
// The agent's tools that build from the spec, on an episode whose spec a
// person decided on. The renderer is a fake, as in compose-spec.test.ts, and
// waits where a test says: a decision made while it works lets it end.
// ---------------------------------------------------------------------------

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { withFileLocks } from "@studio/contracts/src/file-locks.mjs";
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { validateProductionAnswer } from "@studio/contracts/src/production-answers.mjs";
import { NO_MACHINES } from "@av/machines";
import { approveSheet, decideSpec, editSpec, sha256, specEpisode } from "@studio/episode/testing";

/** What the fake renderer does before it writes. */
const work = vi.hoisted(() => ({ renders: 0, sheets: 0, during: null as null | (() => void | Promise<void>) }));

vi.mock("@av/remotion-composer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@av/remotion-composer")>();
  return {
    ...actual,
    renderTimeline: async (options: { timeline: any; outputPath: string }) => {
      work.renders += 1;
      await work.during?.();
      mkdirSync(dirname(options.outputPath), { recursive: true });
      writeFileSync(options.outputPath, "fake mp4");
      return {
        path: options.outputPath, durationSeconds: options.timeline.durationInFrames / options.timeline.fps, sizeBytes: 8, hash: `sha256:${"0".repeat(64)}`,
        kits: [], profile: options.timeline.profile.id, loudness: null,
        cache: { wholeVideoReused: false, segmentsReused: 0, segmentsRendered: 1, totalSegments: 1, warnings: [] },
      };
    },
    auditRender: async () => ({ passed: true, checks: ["decode"], findings: [] }),
    renderLayoutSheet: async (options: { timeline: any; picks: { frame: number; label: string }[]; outDir: string }) => {
      work.sheets += 1;
      mkdirSync(join(options.outDir, "frames"), { recursive: true });
      const frames = options.picks.map((p, index) => {
        const path = join(options.outDir, "frames", `${String(index).padStart(3, "0")}.jpg`);
        writeFileSync(path, `still ${p.frame}`);
        return { index, frame: p.frame, seconds: p.frame / options.timeline.fps, label: p.label, path, hash: sha256(`still ${p.frame}`) };
      });
      const path = join(options.outDir, "sheet.jpg");
      writeFileSync(path, "sheet");
      return { frames, sheet: { path, hash: sha256("sheet"), columns: 8, rows: 1, width: 2160, height: 1600 }, kits: actual.timelineKits(options.timeline)! };
    },
  };
});

const REF = { channel: "sample", series: "poetry", episode: "morning" };
let root: string;
let previousRoot: string | undefined;
const dir = () => join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
const at = (relative: string) => join(dir(), relative);
const pipeline = (text: string) => writeFileSync(at("pipeline.yaml"), text);

// Loading the tools takes seconds, which are no test's.
beforeAll(async () => {
  await import("../src/capability-tools.js");
  await import("../extensions/index.js");
}, 120_000);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pva-spec-hold-"));
  previousRoot = process.env.AVG_LIBRARY_ROOT;
  process.env.AVG_LIBRARY_ROOT = root;
  Object.assign(work, { renders: 0, sheets: 0, during: null });
  specEpisode(dir(), REF);
  pipeline("pipeline: series-production\n");
});

afterEach(() => {
  if (previousRoot === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = previousRoot;
  rmSync(root, { recursive: true, force: true });
});

async function tool(name: string, params: Record<string, unknown> = {}) {
  const { registerCapabilityTools } = await import("../src/capability-tools.js");
  const tools = new Map<string, { execute: (...a: unknown[]) => Promise<any> }>();
  registerCapabilityTools({ registerTool: (t: { name: string }) => tools.set(t.name, t as never) } as never);
  return tools.get(name)!.execute("call-1", { ...REF, ...params }, undefined, undefined, undefined);
}

const HELD = ["pva_build_timeline", "pva_layout_sheet", "pva_compose_video"] as const;

function expectHeld(result: any, note = "Shorter."): void {
  expect(result.isError).toBe(true);
  expect(validateProductionAnswer("SpecHold", result.details), JSON.stringify(result)).toEqual([]);
  expect(result.details).toMatchObject({ code: "spec-sent-back", unit: "sample/poetry/morning", stage: "spec", origin: "human", note, stages: ["timeline", "check", "sheet", "render"] });
  expect(result.details.tools).toEqual(expect.arrayContaining([...HELD, "pva_compose_videos"]));
  expect(result.content[0].text).toContain("spec-sent-back");
  expect(result.content[0].text).toContain(result.details.message);
}

/** The episode built and rendered, its sheet approved. */
async function built(): Promise<void> {
  expect((await tool("pva_build_timeline")).isError).toBeFalsy();
  expect((await tool("pva_layout_sheet")).isError).toBeFalsy();
  approveSheet(dir(), REF);
  expect((await tool("pva_compose_video")).isError).toBeFalsy();
}

/** Every file of the unit but its journal, with its bytes. */
function files(): Record<string, string> {
  const all = readdirSync(dir(), { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => join(e.parentPath, e.name));
  return Object.fromEntries(all.filter((file) => !file.includes("journal")).map((file) => [file, sha256(readFileSync(file))]));
}

describe("a spec sent back", () => {
  it.each(HELD)("refuses %s, which writes nothing, and lets it run once the spec is approved", async (name) => {
    if (name === "pva_compose_video") {
      await tool("pva_layout_sheet");
      approveSheet(dir(), REF);
    }
    decideSpec(dir(), REF, "rejected", "Shorter.");
    const before = files();
    const counted = { ...work };
    expectHeld(await tool(name));
    expect(files()).toEqual(before);
    expect(work).toEqual(counted);
    decideSpec(dir(), REF, "approved");
    const run = await tool(name);
    expect(run.isError, run.content[0].text).toBeFalsy();
  });

  it("holds the render also where no person is asked about the sheet (sheet.approval: auto)", async () => {
    writeFileSync(join(dir(), "../../settings.yaml"), "sheet:\n  approval: auto\n");
    await tool("pva_layout_sheet");
    expect((await tool("pva_record_sheet_reading", { problems: [] })).isError).toBeFalsy();
    decideSpec(dir(), REF, "rejected", "Shorter.");
    expectHeld(await tool("pva_compose_video"));
    expect(work.renders).toBe(0);
  });

  it("holds while it is rewritten, and when its review is asked for again: only a decision frees it", async () => {
    decideSpec(dir(), REF, "rejected", "Shorter.");
    editSpec(dir(), (spec) => { spec.revision = 7; });
    expectHeld(await tool("pva_build_timeline"));
    decideSpec(dir(), REF, "requested");
    expectHeld(await tool("pva_build_timeline"));
    decideSpec(dir(), REF, "approved");
    expect((await tool("pva_build_timeline")).isError).toBeFalsy();
    decideSpec(dir(), REF, "rejected", "Still too long.");
    expectHeld(await tool("pva_build_timeline"), "Still too long.");
  });

  it("deletes and marks nothing of an episode built before", async () => {
    await built();
    const before = files();
    decideSpec(dir(), REF, "rejected", "Shorter.");
    for (const name of HELD) expectHeld(await tool(name));
    expect(files()).toEqual(before);
  });

  it("holds none of the tools that read, or that mend the spec", async () => {
    decideSpec(dir(), REF, "rejected", "Shorter.");
    expect((await tool("pva_check_episode")).isError).toBeFalsy();
    // Refused for a reason of its own: the spec is there.
    expect((await tool("pva_init_spec", { template: "poetry-short", version: "1.0.0" })).content[0].text).toContain("spec-exists");
    expect((await tool("pva_upgrade_spec", { version: "1.0.0" })).content[0].text).toContain("bad-version");
  });

  it("is read past a line of the journal that cannot be read", async () => {
    decideSpec(dir(), REF, "rejected", "Shorter.");
    appendFileSync(at(JOURNAL_RELATIVE_PATH), "{ half a line\n");
    expectHeld(await tool("pva_build_timeline"));
  });
});

describe("what a spec's decision does not hold", () => {
  it("an episode nobody decided on: with no journal, and with a review asked for", async () => {
    await built();
    decideSpec(dir(), REF, "requested");
    for (const name of HELD) expect((await tool(name)).isError).toBeFalsy();
  });

  it("an approved spec that was changed since: as before", async () => {
    decideSpec(dir(), REF, "approved");
    editSpec(dir(), (spec) => { spec.revision = 7; });
    expect((await tool("pva_build_timeline")).isError).toBeFalsy();
  });

  it("the agent's own rejection: only a person sends a spec back", async () => {
    const record = decideSpec(dir(), REF, "rejected", "Mine.");
    const file = at(JOURNAL_RELATIVE_PATH);
    const line = JSON.parse(readFileSync(file, "utf-8"));
    const { signature: _signature, ...own } = record;
    writeFileSync(file, `${JSON.stringify({ ...line, data: { ...own, origin: "agent" } })}\n`);
    expect((await tool("pva_build_timeline")).isError).toBeFalsy();
  });
});

describe("a run under way when the spec is sent back", () => {
  it("ends, and the next is refused", async () => {
    await tool("pva_layout_sheet");
    approveSheet(dir(), REF);
    work.during = () => { decideSpec(dir(), REF, "rejected", "Shorter."); };
    const run = await tool("pva_compose_video");
    expect(run.isError, run.content[0].text).toBeFalsy();
    const current = readFileSync(at("output/current.json"), "utf-8");
    expect(existsSync(at(`output/${JSON.parse(current).path}`))).toBe(true);
    work.during = null;
    expectHeld(await tool("pva_compose_video"));
    expect(readFileSync(at("output/current.json"), "utf-8")).toBe(current);
    expect(work.renders).toBe(1);
  });

  it("does not take with it one that waited its turn: that one had not started", async () => {
    await tool("pva_layout_sheet");
    approveSheet(dir(), REF);
    let waiting: Promise<any> | undefined;
    work.during = () => {
      waiting = tool("pva_build_timeline");
      decideSpec(dir(), REF, "rejected", "Shorter.");
    };
    expect((await tool("pva_compose_video")).isError).toBeFalsy();
    expectHeld(await waiting);
  });
});

describe("pva_compose_video asks twice", () => {
  it("before anything else, also of an estimate, which goes no further", async () => {
    decideSpec(dir(), REF, "rejected", "Shorter.");
    // Without the first ask the estimate would answer that it goes with a rented machine.
    expectHeld(await tool("pva_compose_video", { estimateOnly: true }));
  });

  it("and as the render starts: one that waited its turn while the spec was sent back does not render", async () => {
    await tool("pva_layout_sheet");
    approveSheet(dir(), REF);
    let done!: () => void;
    const turn = `turn:${at("output/current.json")}`;
    const other = withFileLocks([turn], () => new Promise<void>((resolve) => { done = resolve; }));
    const { registerCapabilityTools } = await import("../src/capability-tools.js");
    let compose!: { execute: (...a: unknown[]) => Promise<any> };
    registerCapabilityTools({ registerTool: (t: { name: string }) => { if (t.name === "pva_compose_video") compose = t as never; } } as never);
    // It has asked the first time when it reads the machines: they are read after, and before its turn.
    const machines = await import("../src/machines.js");
    let asked!: () => void;
    const past = new Promise<void>((resolve) => { asked = resolve; });
    const read = vi.spyOn(machines, "studioMachines").mockImplementation(() => { asked(); return NO_MACHINES; });
    const run = compose.execute("call-1", { ...REF }, undefined, undefined, undefined);
    await past;
    decideSpec(dir(), REF, "rejected", "Shorter.");
    done();
    await other;
    expectHeld(await run);
    expect(work.renders).toBe(0);
    read.mockRestore();
  });
});

describe("every way to build goes through the functions that refuse", () => {
  const root = join(import.meta.dirname, "../../..");
  const sources = (folder: string): string[] => readdirSync(join(root, folder), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && /\.(ts|mts|mjs)$/.test(e.name) && !/\.d\.m?ts$/.test(e.name) && !/(^|\/)(node_modules|dist|tests?|fixtures|bindings)(\/|$)/.test(e.parentPath.slice(root.length + 1)))
    .map((e) => join(e.parentPath, e.name).slice(root.length + 1));
  const using = (what: RegExp) => ["studio", "integrations"].flatMap(sources)
    .filter((file) => what.test(readFileSync(join(root, file), "utf-8").replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, ""))).sort();

  it("the renderer of a timeline and of its sheet is called by them alone, and a timeline written by nothing else", () => {
    // A new file here draws an episode past the hold: build through @studio/episode's renderEpisode or makeLayoutSheet.
    expect(using(/\brenderTimeline\b/)).toEqual(["studio/episode/src/episode-render.ts"]);
    expect(using(/\brenderLayoutSheet\b/)).toEqual(["studio/episode/src/layout-sheet.ts"]);
    expect(using(/\breplaceTimeline\(/)).toEqual(["studio/episode/src/episode-render.ts"]);
    // What lets a render go on without asking is said by the one that asked before its machine started.
    expect(using(/\bspecAsked\b/)).toEqual(["studio/agent/src/rented-render.ts", "studio/episode/src/episode-render.ts"]);
  });

  it("each refuses, whoever calls it", async () => {
    const episode = await import("@studio/episode");
    decideSpec(dir(), REF, "rejected", "Shorter.");
    const before = files();
    for (const build of [
      () => episode.writeEditTimeline(dir(), { episodeRef: REF }), () => episode.currentEditTimeline(dir(), { episodeRef: REF }),
      () => episode.makeLayoutSheet(dir(), { episodeRef: REF }), () => episode.renderEpisode(dir(), { episodeRef: REF, sheetApproval: "pipeline-gate" }),
    ]) await expect((async () => build())()).rejects.toMatchObject({ code: "spec-sent-back", unit: "sample/poetry/morning" });
    expect(files()).toEqual(before);
  });

  it("the tools said to be held are those a session has", async () => {
    const { SPEC_HELD_TOOLS } = await import("@studio/runtime/spec-hold");
    const { default: extension } = await import("../extensions/index.js");
    const names = new Set<string>();
    await extension(new Proxy({}, { get: (_t, key) => (key === "registerTool" ? (t: { name: string }) => names.add(t.name) : () => undefined) }) as never);
    expect(SPEC_HELD_TOOLS.filter((name) => !names.has(name))).toEqual([]);
  });
});
