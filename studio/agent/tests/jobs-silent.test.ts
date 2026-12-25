// A disk of another project that stops answering as a job's results come: the
// run is not lost for it, nor left as one that runs. The thread that looks is
// really held (contracts scripts/lib/silent-disk.mjs).

import { expect, it } from "vitest";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beginThread, threads } from "@studio/contracts/src/look-threads.mjs";
import { jobRunStatus } from "../src/job-tools.js";
import { at, job, lib, record, root, run, top, usable } from "./job-library.js";

it.skipIf(!usable)("a disk of another project goes silent as the results come: the run's heartbeat goes on, its result is kept and said, and it is written as ended", async () => {
  Object.assign(threads, { silentMs: 300, begin: () => beginThread(["--import", lib("silent-disk.mjs")]) });
  mkdirSync(join(top, "silent-disk", "far", "series"), { recursive: true });
  symlinkSync(join(top, "silent-disk", "far"), at("far"));
  const beats = new Set<string>();
  job.asTheyCome = async () => {
    writeFileSync(join(top, "silent"), "");
    while (beats.size < 5) {
      const { heartbeat, state } = record("run-1");
      expect(state).toBe("running");
      beats.add(heartbeat);
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
  };
  try {
    const { details } = await run("u1");
    expect(details.state).not.toBe("running");
    expect(details.log.join("\n")).toMatch(/output\/u1\.txt was not written, and is kept at \.render\/job-runs\/run-1\/kept\/u1\/u1\.txt: far does not answer/);
    expect(readFileSync(at(".render/job-runs/run-1/kept/u1/u1.txt"), "utf-8").trim()).toBe("made");
    expect(record("run-1").state).toBe(details.state);
    // Its last step was not done, for the same: the work was, and where its result is is said, now and to whoever asks later.
    const at1 = ".render/job-runs/run-1/kept/u1/u1.txt";
    expect(details.state).toBe("failed");
    expect(details.note).toContain(`the work was done: the results are at ${at1}`);
    expect(details.note).toMatch(/final step of u1 was not done: far does not answer/);
    expect(details.kept).toEqual([{ unit: "u1", file: "chan/series/s/episodes/e/output/u1.txt", at: at1, why: expect.stringMatching(/^far does not answer/) }]);
    expect(jobRunStatus(root, "run-1")).toMatchObject({ state: "failed", note: details.note, kept: details.kept });
  } finally {
    rmSync(join(top, "silent"), { force: true });
  }
}, 120_000);
