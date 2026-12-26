#!/usr/bin/env node
// ---------------------------------------------------------------------------
// Start Claude Code as Sergio in a studio folder, with live events.
// ---------------------------------------------------------------------------
// A plain `claude` in a studio folder (`bin/sergio init`) already is Sergio:
// the plugin brings the tools, the skills and the hook that hands review
// activity to the next prompt. This starts it with the pva server loaded as a
// development channel instead, so operator review activity starts a turn as
// it arrives — what Pi does with sendUserMessage. The server is declared on
// the command line (strict, so the plugin's own declaration of it stays out);
// the plugin's skills and hooks still load. Channels are a Claude Code
// research preview: interactive sessions only, and a confirmation at start.
//
//   npm run studio:claude -- <studio folder> [<more claude args>]
// ---------------------------------------------------------------------------

import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownRuntime } from "../packages/start-environment/src/runtime.mjs";
import { READ_ONLY_TOOLS } from "../studio/agent/cli/init.mjs";

const root = resolve(import.meta.dirname, "..");
const [folder, ...rest] = process.argv.slice(2);
if (!folder || !existsSync(folder)) {
  console.error("Usage: npm run studio:claude -- <studio folder> [<claude args>]   (make one with bin/sergio init)");
  process.exit(2);
}
const studio = resolve(folder);

const mcpConfig = {
  mcpServers: {
    pva: {
      ...ownRuntime([join(root, "bin", "sergio"), "mcp"]),
      env: { SERGIO_STUDIO_DIR: studio, AVG_CLAUDE_CHANNEL: "1" },
    },
  },
};

const child = spawn(
  process.env.CLAUDE_BIN ?? "claude",
  [
    "--strict-mcp-config",
    "--mcp-config",
    JSON.stringify(mcpConfig),
    "--dangerously-load-development-channels",
    "server:pva",
    // The studio's settings allow the read-only tools under the plugin's server name
    // (mcp__plugin_sergio_pva__…); this server is "pva", so they are allowed here by that name.
    "--allowedTools",
    READ_ONLY_TOOLS.map((tool) => `mcp__pva__${tool}`).join(","),
    ...rest,
  ],
  {
    cwd: studio,
    stdio: "inherit",
    env: { ...process.env, AVG_CLAUDE_CHANNEL: "1" },
    shell: process.platform === "win32",
  },
);
child.on("error", (err) => {
  console.error(`Could not start Claude Code (${err.message}). Install it, or set CLAUDE_BIN.`);
  process.exit(1);
});
child.on("exit", (code, signal) => process.exit(signal ? 1 : code ?? 0));
