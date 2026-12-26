// A process tied to the one that runs it (`endsWithParent`): it runs as any
// other, its arguments, its output, its exit code and how it was ended as
// they are, and it is gone when the one that ran it is, killed included.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runProcess } from "../src/process-runner.js";

const worker = fileURLToPath(new URL("./process-parent.worker.ts", import.meta.url));
let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "vc-parent-")); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
async function until(what: () => boolean): Promise<void> {
  while (!what()) await new Promise((resolve) => setTimeout(resolve, 10));
}

describe.skipIf(process.platform === "win32")("a process that ends with the one that runs it", () => {
  const run = (command: string, args: string[] = [], more = {}) => runProcess(command, args, { endsWithParent: true, ...more });

  it("is given its arguments as they are, and says what it said and its exit code", async () => {
    const odd = ["a b", "$HOME", "`id`", "'\"", "", "*", "ünï"];
    expect(JSON.parse((await run(process.execPath, ["-e", "console.log(JSON.stringify(process.argv.slice(1)))", "--", ...odd])).stdout)).toEqual(odd);
    expect(await run("sh", ["-c", "echo out; echo err >&2; exit 183"])).toMatchObject({ exitCode: 183, signal: null, stdout: "out\n", stderr: "err\n", cancelled: false });
    // Nothing is there for it to read, and it waits for nothing.
    expect(await run("cat")).toMatchObject({ exitCode: 0, stdout: "" });
  }, 60_000);

  it("says a signal that ended it, and a command that is not there, as a process run by itself does", async () => {
    expect(await run("sh", ["-c", "kill -9 $$"])).toMatchObject({ exitCode: null, signal: "SIGKILL" });
    await expect(run(join(dir, "no-such-program"))).rejects.toMatchObject({ code: "ENOENT", syscall: `spawn ${join(dir, "no-such-program")}` });
  }, 60_000);

  it("is ended by its signal, with all it started", async () => {
    const file = join(dir, "pid");
    const controller = new AbortController();
    const running = run("sh", ["-c", 'sleep 1000 & echo $! > "$0.part"; mv "$0.part" "$0"; wait', file], { signal: controller.signal });
    await until(() => existsSync(file));
    controller.abort();
    expect((await running).cancelled).toBe(true);
    await until(() => !alive(Number(readFileSync(file, "utf-8"))));
  }, 60_000);

  it("is gone once the one that ran it was killed, which could end nothing itself", async () => {
    const file = join(dir, "pid");
    const parent = spawn(process.execPath, ["--import", "tsx", worker, file], { stdio: "ignore" });
    const ended = new Promise((resolve) => parent.on("close", resolve));
    await until(() => existsSync(file));
    const pid = Number(readFileSync(file, "utf-8"));
    expect(alive(pid)).toBe(true);
    parent.kill("SIGKILL");
    await ended;
    await until(() => !alive(pid));
  }, 60_000);
});
