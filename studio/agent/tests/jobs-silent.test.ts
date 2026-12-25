// A disk of another project that stops answering as a job's results come: the
// run is not lost for it, nor left as one that runs. The thread that looks is
// really held (contracts scripts/lib/silent-disk.mjs).

import { expect, it } from "vitest";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { beginThread, threads } from "@studio/contracts/src/look-threads.mjs";
import { at, job, lib, record, run, top, usable } from "./job-library.js";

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
  } finally {
    rmSync(join(top, "silent"), { force: true });
  }
}, 120_000);
