// What a test tells a scripted agent through a file is read whole, or not yet
// (#348): never the file made and not filled.

import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { writeWhole } from "./support/whole-file.js";

const WRITES = 40;
// Large, so that a file filled under its name is there unfilled for longer than a look takes.
const TEXT = "out of memory ".repeat(600_000);

/** Looks for the file, reads it and removes it, as the scripted agents' `has` and `take` do, without a pause; says the length of each it read. */
const READER = `
  const { existsSync, readFileSync, rmSync } = require("node:fs");
  const { parentPort, workerData } = require("node:worker_threads");
  parentPort.postMessage("looking");
  for (let read = 0; read < workerData.writes; ) {
    if (!existsSync(workerData.path)) continue;
    const { length } = readFileSync(workerData.path, "utf-8");
    rmSync(workerData.path, { force: true });
    read += 1;
    parentPort.postMessage(length);
  }
`;

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const clean of cleanups.splice(0).reverse()) await clean(); });

describe("a file a scripted agent polls for and reads", () => {
  it("is never found empty or in part, however often it is written", { timeout: 0 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), "whole-file-"));
    cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
    const path = join(dir, "die");
    const reader = new Worker(READER, { eval: true, workerData: { path, writes: WRITES } });
    cleanups.push(() => reader.terminate());
    const lengths: number[] = [];
    let wake = () => {};
    const ended = new Promise<never>((_, reject) => { reader.once("error", reject); });
    reader.on("message", (said: number | "looking") => { if (said !== "looking") lengths.push(said); wake(); });
    await Promise.race([ended, new Promise<void>((resolve) => { wake = resolve; })]);
    for (let i = 0; i < WRITES; i++) {
      const read = new Promise<void>((resolve) => { wake = resolve; });
      writeWhole(path, TEXT);
      await Promise.race([ended, read]);
    }
    expect(lengths.filter((length) => length !== TEXT.length)).toEqual([]);
    expect([lengths.length, existsSync(path)]).toEqual([WRITES, false]);
  });
});
