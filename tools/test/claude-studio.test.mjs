// npm run studio:claude starts Claude Code in a studio folder with the pva
// server named "pva": the read-only tools a studio's settings allow are named
// for the plugin's server, so the launcher allows them under this name.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const LAUNCHER = fileURLToPath(new URL("../claude-studio.mjs", import.meta.url));

test("allows the studio's read-only tools under the server's name here", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "claude-studio-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const log = join(dir, "args.json");
  const fake = join(dir, "claude");
  writeFileSync(fake, `#!/usr/bin/env node\nrequire("node:fs").writeFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)));\n`);
  chmodSync(fake, 0o755);
  const run = spawnSync(process.execPath, [LAUNCHER, dir], { env: { ...process.env, CLAUDE_BIN: fake }, encoding: "utf8" });
  assert.equal(run.status, 0, run.stderr);
  const args = JSON.parse(readFileSync(log, "utf8"));
  const at = args.indexOf("--allowedTools");
  assert.ok(at >= 0, "an --allowedTools flag");
  const allowed = args[at + 1].split(",");
  assert.ok(allowed.includes("mcp__pva__pva_budget_status"));
  assert.ok(allowed.includes("mcp__pva__pva_report_issue"));
  assert.ok(allowed.every((tool) => tool.startsWith("mcp__pva__pva_")));
});
