/**
 * Whose a budget is to change (ADR-0115), in a process that loads one of the
 * ways in to the tools and nothing else of the engine's: this one has loaded
 * more than any of them does, so each is a process of its own.
 */

import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const ALONE = fileURLToPath(new URL("./fixtures/settings-alone.ts", import.meta.url));

let dir: string;
beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "settings-alone-")));
  mkdirSync(join(dir, "library/chan/series"), { recursive: true });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const of = (answer: string) => ({ putFile: answer, putFiles: answer, putCopy: answer, putMade: answer, writeFiles: answer, "putFile, of bytes": answer });

async function written(way: string): Promise<unknown> {
  const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", ALONE, way, dir], {
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: { PATH: process.env.PATH, HOME: dir, AVG_LIBRARY_ROOT: join(dir, "library"), AVG_CLAUDE_STATE_DIR: join(dir, "state") },
  });
  return JSON.parse(stdout.trim().split("\n").at(-1)!);
}

describe("a settings.yaml written by a tool, in a process that loads only", () => {
  for (const way of ["the MCP server", "the Pi extension", "the gateway's tools"]) {
    it(`${way}: a person's budget stays what it is, one that cannot be read is not put, and one that sets none is`, async () => {
      expect(await written(way)).toEqual({ raised: of("refused"), "not readable": of("refused"), "not readable over the same": of("refused"), "sets one": of("refused"), "sets none": of("put") });
    }, 120_000);
  }

  it("the writers, and nothing that reads YAML: every one that says anything is refused", async () => {
    expect(await written("nothing")).toEqual({ raised: of("refused"), "not readable": of("refused"), "not readable over the same": of("refused"), "sets one": of("refused"), "sets none": of("refused") });
  }, 120_000);
});
