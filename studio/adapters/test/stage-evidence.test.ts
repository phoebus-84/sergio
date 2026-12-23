import { afterEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { specEpisode } from "@studio/episode/testing";
import { createStudioStageEvidence } from "../src/index.js";

/** The studio's stage evidence applies to a spec-driven episode on the series-production stages only (avg-qwc). */

const REF = { channel: "sample", series: "poetry", episode: "morning" };
const SERIES = ["spec", "pictures", "takes", "timeline", "check", "sheet", "render"];
const roots: string[] = [];
afterEach(() => { for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true }); });

function episode(withSpec = true) {
  const root = mkdtempSync(join(tmpdir(), "adapters-evidence-"));
  roots.push(root);
  const episodeDir = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
  specEpisode(episodeDir, REF);
  if (!withSpec) rmSync(join(episodeDir, "episode-spec.json"));
  return episodeDir;
}

describe("createStudioStageEvidence", () => {
  it("applies to a spec-driven episode on the series-production stages", async () => {
    const evidence = createStudioStageEvidence();
    const episodeDir = episode();
    expect(evidence.appliesTo({ ref: REF, episodeDir, stageIds: SERIES })).toBe(true);
    const stages = await evidence.stages({ ref: REF, episodeDir, operatorKey: null });
    expect(stages.spec!.state).toBe("completed");
  });

  it("leaves another pipeline, a series' extra stage, and an episode without a spec to the journal", () => {
    const evidence = createStudioStageEvidence();
    expect(evidence.appliesTo({ ref: REF, episodeDir: episode(), stageIds: ["script", "narration", "compose"] })).toBe(false);
    expect(evidence.appliesTo({ ref: REF, episodeDir: episode(), stageIds: [...SERIES, "subtitles"] })).toBe(false);
    expect(evidence.appliesTo({ ref: REF, episodeDir: episode(false), stageIds: SERIES })).toBe(false);
  });
});

describe("vpr approve and reject, on an episode's spec (ADR-0099)", () => {
  it("are the decision the gateway takes: the spec is read from its files, and the note is the person's", { timeout: 60_000 }, () => {
    const episodeDir = episode();
    const root = roots.at(-1)!;
    writeFileSync(join(episodeDir, "pipeline.yaml"), "pipeline: series-production\n");
    const key = join(root, ".operator-key");
    writeFileSync(key, "test-operator-key", { mode: 0o600 });
    const cli = createRequire(import.meta.url).resolve("@studio/runtime/cli");
    const vpr = (...args: string[]) => {
      const run = spawnSync("node", [cli, ...args, "--library", root, "--json"], { encoding: "utf-8", env: { ...process.env, AVG_HEADLESS: "", AVG_OPERATOR_KEY_FILE: key } });
      return JSON.parse(run.stdout) as { status?: string; message?: string };
    };
    expect(vpr("approve", "sample/poetry/morning", "spec")).toMatchObject({ status: "approved" });
    expect(vpr("reject", "sample/poetry/morning", "spec", "--note", "shorter")).toMatchObject({ status: "rejected" });
    const lines = readFileSync(join(episodeDir, "journal", "events.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line) as { type: string });
    expect(lines.map(({ type }) => type)).toEqual(["approval-granted", "approval-rejected"]);
  });
});
