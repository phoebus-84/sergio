// A test's own folder in the temporary one, gone when the test is: at its end,
// when it is interrupted, and, when it was killed outright, at the next start
// of one that asks for the same name. Held by own-folder.test.mjs.

import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const windows = process.platform === "win32";
const running = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

/** Every command is a group of its own: what it started ends with it, and writes nothing in a folder that is gone. */
const end = (child) => { try { process.kill(windows ? child.pid : -child.pid, "SIGKILL"); } catch { /* it has ended */ } };

/** `path` is the folder, `scratch` one in it for what its commands put in the temporary folder, `start` a command that ends with it. */
export function ownFolder(name) {
  // By the process that made it: one that is running is left alone.
  const ours = new RegExp(`^${name}-(\\d+)-\\w+$`);
  for (const left of readdirSync(tmpdir())) {
    const pid = Number(ours.exec(left)?.[1]);
    if (pid && !running(pid)) rmSync(join(tmpdir(), left), { recursive: true, force: true });
  }
  const path = mkdtempSync(join(tmpdir(), `${name}-${process.pid}-`));
  const scratch = join(path, "tmp");
  mkdirSync(scratch);
  const children = new Set();
  const clear = () => {
    for (const child of children) end(child);
    rmSync(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  };
  process.once("exit", clear);
  for (const [signal, code] of [["SIGINT", 130], ["SIGTERM", 143]]) process.once(signal, () => process.exit(code));
  const start = (command, args, options) => {
    const child = spawn(command, args, { ...options, detached: !windows });
    children.add(child);
    child.once("close", () => children.delete(child));
    return child;
  };
  return { path, scratch, start, end };
}
