// ---------------------------------------------------------------------------
// End a process and all it started (ADR-0093)
// ---------------------------------------------------------------------------
// A run apart leads a process group: what it starts is in it, unless it asked
// for a group of its own. So the group is ended, and with it the processes
// found under it, whatever their group. One that made itself a daemon (its
// parent gone, its group its own) is found by neither.
// ---------------------------------------------------------------------------

import { execFile } from "node:child_process";
import { readFileSync, readdirSync } from "node:fs";
import { promisify } from "node:util";

const run = promisify(execFile);

/** Every process with its parent: `[pid, ppid]`. */
async function processes() {
  if (process.platform === "linux") {
    return readdirSync("/proc").filter((name) => /^\d+$/.test(name)).flatMap((name) => {
      try {
        // The name, in parentheses, may hold anything: the state and the parent follow the last one.
        const stat = readFileSync(`/proc/${name}/stat`, "utf8");
        return [[Number(name), Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1])]];
      } catch {
        return []; // it ended meanwhile
      }
    });
  }
  const { stdout } = await run("ps", ["-axo", "pid=,ppid="]);
  return stdout.trim().split("\n").map((line) => line.trim().split(/\s+/).map(Number));
}

/** The processes under `pid`, at any depth, without it. */
export async function descendantsOf(pid) {
  const all = await processes().catch(() => []);
  const found = [pid];
  for (const at of found) for (const [child, parent] of all) if (parent === at && !found.includes(child)) found.push(child);
  return found.slice(1);
}

/** Send `signal` to a process, or to a group by its negative number; nothing when it is gone. */
function kill(pid, signal) {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if (error.code !== "ESRCH" && error.code !== "EPERM") throw error;
  }
}

/** End the group `pid` leads, at once: all that is left of it once `pid` itself has ended. */
export function endGroup(pid) {
  if (process.platform !== "win32") kill(-pid, "SIGKILL");
}

/** End `pid`, which leads a group, and everything under it, at once: none is asked. */
export async function endTree(pid) {
  if (process.platform === "win32") {
    await run("taskkill", ["/pid", String(pid), "/T", "/F"], { windowsHide: true }).catch(() => undefined);
    return;
  }
  const under = await descendantsOf(pid);
  // The group first, `pid` with it: a tool that saw its program end would go on, and answer that it failed.
  // Last when the process that asks is in it (the watch of a run apart), or the others would be left.
  if (pid !== process.pid) endGroup(pid);
  for (const each of under) kill(each, "SIGKILL");
  if (pid === process.pid) endGroup(pid);
}
