// The bun of this machine, really started, with nothing of a developer's in its environment.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const found = spawnSync(process.env.AV_TEST_BUN ?? "bun", ["-e", "console.log(process.execPath)"], { encoding: "utf-8", cwd: tmpdir() });
/** Its path, or null when there is none. AV_TEST_BUN names another. */
export const bun = found.status === 0 ? found.stdout.trim() : null;
if (!bun) console.warn("Skipped: there is no bun on this machine to start (mise installs the pinned one)");

/** A folder with these files, gone when the test ends. */
export function folder(t, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), "start-environment-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text);
  return dir;
}

/** What `code` prints as JSON, run by bun in `dir`. */
export const ask = (dir, code, { env = {} } = {}) => JSON.parse(execFileSync(bun, ["-e", code], { cwd: dir, encoding: "utf-8", env: { PATH: process.env.PATH, HOME: dir, ...env } }));
