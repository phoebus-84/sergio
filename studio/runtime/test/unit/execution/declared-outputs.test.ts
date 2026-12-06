// ---------------------------------------------------------------------------
// A completion delivers what the stage's manifest declares
// ---------------------------------------------------------------------------
// `complete` checked that the named files exist, hold bytes and stay inside
// the episode — and never looked at what the stage said it would make. A stage
// declaring `cut.json` completed on `artifacts/notes.md`, and a `.json` that
// no parser would read was recorded as its output. Both through the real
// service, with a pipeline written for the purpose.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { ExecutionService } from "../../../src/execution/service.js";
import { undelivered } from "../../../src/execution/declared-outputs.js";
import { ok } from "../../../src/result.js";

const REF = { channel: "childrens", series: "fairy-tales", episode: "ep" };

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((r) => rm(r, { recursive: true, force: true })));
});

/** One stage, `make`, that declares `labels`. */
async function service(labels: string[]) {
  const root = await mkdtemp(join(tmpdir(), "exec-declared-"));
  const pipelines = await mkdtemp(join(tmpdir(), "exec-declared-pipeline-"));
  roots.push(root, pipelines);
  const dir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
  await mkdir(join(dir, "artifacts"), { recursive: true });
  await writeFile(join(pipelines, "declared.yaml"), [
    "pipeline:",
    "  id: declared",
    '  version: "1.0.0"',
    "  stages:",
    "    - id: make",
    '      name: "Make"',
    "      type: editorial",
    "      outputs:",
    ...labels.flatMap((label) => [`        - contract: ${label}`, '          version: "1.0.0"']),
    "      gates:",
    "        autopilot: true",
    "        review: none",
    "        retry_on_failure: 3",
    "      depends_on: []",
    "",
  ].join("\n"));
  const svc = new ExecutionService({
    libraryRoot: root, builtinPipelines: pipelines,
    dispatcher: { dispatch: async () => [] },
    budget: { maySpend: async () => ok({ reserveId: "r", estimatedCost: 0 }) },
  });
  /** Write `files`, then claim and complete `make` naming them. */
  const complete = async (files: Record<string, string>) => {
    for (const [rel, content] of Object.entries(files)) {
      await mkdir(dirname(join(dir, rel)), { recursive: true });
      await writeFile(join(dir, rel), content);
    }
    const claimed = await svc.claim(REF, "declared", { stage: "make" });
    if (!claimed.ok || !claimed.value.leaseId) throw new Error(`claim refused: ${JSON.stringify(claimed)}`);
    const done = await svc.complete(REF, "declared", "make", { outputs: Object.keys(files), leaseId: claimed.value.leaseId });
    if (!done.ok) throw new Error(done.error.message);
    return done.value;
  };
  return { complete };
}

const CUT = JSON.stringify({
  apiVersion: "studio.video/v1alpha1", kind: "CutTimeline", unit: REF, revision: 1,
  format: { width: 1920, height: 1080, fps: 24 },
  tracks: [{ id: "v1", kind: "video", clips: [{ id: "a", source: { color: "#000000" }, at: 0, duration: 24 }] }],
});

describe("undelivered", () => {
  const ref = (label: string) => ({ label, kind: "" });
  it("is answered by a file of the declared kind, wherever the performer keeps it", () => {
    expect(undelivered([ref("layout-sheet.json")], ["artifacts/layout-sheet/sheet.json"])).toEqual([]);
    expect(undelivered([ref("output.mp4")], ["output/episode-2026-abc.mp4"])).toEqual([]);
  });
  it("names a declared file no output is the kind of", () => {
    expect(undelivered([ref("cut.json")], ["artifacts/notes.md"]).map((u) => u.label)).toEqual(["cut.json"]);
  });
  it("wants one file per declared file", () => {
    expect(undelivered([ref("a.json"), ref("b.json")], ["artifacts/a.json"]).map((u) => u.label)).toEqual(["b.json"]);
    expect(undelivered([ref("manifest.json"), ref("full.wav")], ["artifacts/n/manifest.json", "artifacts/n/full.wav"])).toEqual([]);
  });
  it("gives a file named as declared to its own declaration first", () => {
    expect(undelivered([ref("b.json"), ref("a.json")], ["artifacts/a.json", "artifacts/b.json"])).toEqual([]);
  });
  it("is answered for a directory by a file kept in one", () => {
    expect(undelivered([ref("illustrations/")], ["artifacts/frames/one.png"])).toEqual([]);
    expect(undelivered([ref("images/")], ["notes.md"]).map((u) => u.label)).toEqual(["images/"]);
    expect(undelivered([ref("report.json"), ref("images/")], ["artifacts/report.json"]).map((u) => u.label)).toEqual(["images/"]);
  });
  it("asks nothing of a declaration whose kind it cannot tell", () => {
    expect(undelivered([ref("something.xyz")], ["artifacts/notes.md"])).toEqual([]);
  });
});

describe("completing a stage", () => {
  it("fails the attempt when a declared file is not among the outputs", async () => {
    const { complete } = await service(["cut.json"]);
    const done = await complete({ "artifacts/notes.md": "I cut it, trust me" });
    expect(done.status).toBe("failed");
    expect(done.reason).toMatch(/declares "cut\.json"/);
    expect(done.reason).toMatch(/artifacts\/notes\.md/);
  });

  it("fails the attempt when a .json output is not JSON", async () => {
    const { complete } = await service(["report.json"]);
    const done = await complete({ "artifacts/report.json": "{ not json" });
    expect(done.status).toBe("failed");
    expect(done.reason).toMatch(/artifacts\/report\.json.*not JSON/);
  });

  it("fails the attempt when a cut does not meet the cut's contract", async () => {
    const { complete } = await service(["cut.json"]);
    const done = await complete({ "artifacts/cut.json": JSON.stringify({ tracks: "none" }) });
    expect(done.status).toBe("failed");
    expect(done.reason).toMatch(/artifacts\/cut\.json" does not meet its contract/);
  });

  it("completes on a cut that meets it", async () => {
    const { complete } = await service(["cut.json"]);
    const done = await complete({ "artifacts/cut.json": CUT });
    expect(done.reason ?? "").toBe("");
    expect(done.status).toBe("completed");
  });

  it("completes on a file of the declared kind under another name", async () => {
    const { complete } = await service(["layout-sheet.json"]);
    const done = await complete({ "artifacts/layout-sheet/sheet.json": "{}", "artifacts/layout-sheet/sheet.png": "png" });
    expect(done.status).toBe("completed");
  });

  it("can be tried again after a refusal, and then completes", async () => {
    const { complete } = await service(["brief.md"]);
    expect((await complete({ "artifacts/brief.txt": "wrong kind" })).status).toBe("failed");
    expect((await complete({ "artifacts/brief.md": "a brief" })).status).toBe("completed");
  });
});
