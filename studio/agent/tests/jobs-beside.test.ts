// What a job made is not lost for what another process does to the library
// meanwhile (contracts doors.mjs `inOneGo`): beside a gateway that moves
// folders, each result has its place; beside a disk that does not answer it is
// kept, and said; and no run that ended is left as one that runs.
//
// The gateway is another process, told to move something as the library is
// looked at, so that the move falls within the look: no clock is counted on.

import { expect, it } from "vitest";
import { fork, type ChildProcess } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { hostname } from "node:os";
import { answering } from "@studio/contracts/src/look-thread.mjs";
import { threads } from "@studio/contracts/src/look-threads.mjs";
import { jobRunStatus } from "../src/job-tools.js";
import { at, lib, put, record, root, run, usable } from "./job-library.js";

it.skipIf(!usable)("fourteen jobs, one after the other, beside a gateway that moves a folder while they look: each has its place, and is written as done", async () => {
  const mover: ChildProcess = fork(lib("mover-beside.mjs"), [root]);
  const said = () => new Promise((resolve) => mover.once("message", resolve));
  await said();
  let questions = 0;
  let moves = 0;
  let line: Promise<unknown> = Promise.resolve();
  const wasBegin = threads.begin;
  // Each fifth thing a look asks is answered once the other process has moved something.
  threads.begin = () => {
    const answer = answering();
    let calls = 1;
    return {
      ask: (question: never, done: (error: Error | null, value?: unknown) => void) => {
        line = line.then(async () => {
          questions += 1;
          calls += 1;
          if (questions % 5 === 0) {
            const moved = said();
            mover.send("move");
            expect(await moved).toBe("moved");
            moves += 1;
          }
          done(null, answer(question));
        });
      },
      beats: () => (calls += 1), leave: () => undefined, end: () => undefined,
    } as never;
  };
  try {
    for (let n = 1; n <= 14; n += 1) {
      const { details } = await run(`u${n}`);
      expect(details, details.log.join("\n")).toMatchObject({ state: "done", outcome: { ok: 1, failed: 0 } });
      expect(readFileSync(at(`chan/series/s/episodes/e/output/u${n}-final.txt`), "utf-8").trim()).toBe("made");
      expect(record(`run-${n}`)).toMatchObject({ state: "done" });
      expect(existsSync(at(".render/job-runs", `run-${n}`, "kept"))).toBe(false);
    }
    expect(moves).toBeGreaterThan(14);
  } finally {
    threads.begin = wasBegin;
    mover.kill();
  }
}, 120_000);

it("a run whose process stopped says where its results are, those that could not be put in their place too", () => {
  put(".render/job-runs/run-9/run.json", JSON.stringify({
    runId: "run-9", job: "shout", executor: "local", kind: "here", state: "running", started: "2026-11-29T10:00:00.000Z", heartbeat: "2026-11-29T10:00:00.000Z",
    process: { pid: 1, host: `not-${hostname()}` }, log: [],
  }));
  expect(jobRunStatus(root, "run-9")).toMatchObject({ state: "unknown", note: expect.stringContaining("in the units' output folders, or, where one could not be put there, in .render/job-runs/run-9/kept/") });
});
