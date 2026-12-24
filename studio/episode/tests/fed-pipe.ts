import { execFileSync, spawn } from "node:child_process";
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FEEDS = fileURLToPath(new URL("../../contracts/scripts/lib/fed-pipe.mjs", import.meta.url));

/** A pipe at a path, and a process that gives `content` to whoever reads it: nobody waits on it for good, and who read it is told by what it does. No time is measured. */
export function fedPipe(path: string, content: Buffer | string): { stop(): Promise<void> } {
  rmSync(path, { force: true });
  execFileSync("mkfifo", [path]);
  const child = spawn(process.execPath, [FEEDS, path, Buffer.from(content).toString("base64")], { stdio: "ignore" });
  const over = new Promise<void>((resolve) => { child.on("close", () => resolve()); });
  return { stop: () => { child.kill("SIGKILL"); return over; } };
}
