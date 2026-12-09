/**
 * `sergio`, the command a harness starts: it runs the studio from whatever
 * directory a person works in, never from the repository.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { SessionState } from "../mcp/state.js";

const ROOT = resolve(__dirname, "..", "..", "..");
const BIN = join(ROOT, "bin", "sergio");
const VERSION = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf-8")).version as string;

let dir: string;

beforeEach(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "sergio-cli-")));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

function sergio(args: string[], env: Record<string, string> = {}) {
  const result = spawnSync(process.execPath, [BIN, ...args], {
    cwd: dir,
    encoding: "utf-8",
    env: { PATH: process.env.PATH ?? "", HOME: dir, ...env },
    timeout: 60_000,
  });
  return { stdout: result.stdout, stderr: result.stderr, status: result.status };
}

describe("sergio", () => {
  it("says which engine it is, from any directory", () => {
    const out = sergio(["version"]);
    expect(out.status).toBe(0);
    expect(out.stdout).toContain(`sergio ${VERSION}`);
    expect(out.stdout).toContain(realpathSync(ROOT));
  });

  it("answers an unknown command with its usage", () => {
    const out = sergio(["paint"]);
    expect(out.status).toBe(2);
    expect(out.stderr).toContain("sergio mcp");
  });

  it("lists machines in its help, and answers a wrong machines subcommand with that command's usage", () => {
    expect(sergio(["help"]).stdout).toContain("sergio machines");
    const out = sergio(["machines", "paint"]);
    expect(out.status).toBe(2);
    expect(out.stderr).toContain("sergio machines: no subcommand paint");
    expect(out.stderr).toContain("sergio machines delete-retired <machine> [--include-kept]");
  });

  it("machines runs on the studio folder's library: nothing rented in a new one, and a build waits for the operator's cap, nothing started", () => {
    // no cloud reachable: no aws CLI on PATH, no keys; a build that is not approved asks no provider anyway
    const env = { PATH: dirname(process.execPath), SERGIO_STUDIO_DIR: dir };
    const empty = sergio(["machines", "--json"], env);
    expect(empty.status).toBe(0);
    expect(JSON.parse(empty.stdout)).toMatchObject({ leases: [], instances: [], unsettled: [], retired: [], problems: [] });

    mkdirSync(join(dir, "library", ".render"), { recursive: true });
    writeFileSync(join(dir, "library", ".render", "machines.json"), JSON.stringify({
      machines: {
        "cloud-render": {
          provision: { provider: "aws", type: "c8a.24xlarge", market: "spot", image: "auto", region: "us-east-1", user: "ubuntu", securityGroups: ["sg-0abc"], maxPerHour: 2 },
          roles: { remotion: {} },
        },
      },
    }));
    const asked = sergio(["machines", "build-image", "cloud-render"], env);
    expect(asked.status).toBe(2);
    expect(asked.stdout).toMatch(/^Nothing was started: building cloud-render's Remotion image takes about 15 min and \$0\.50/);
    expect(asked.stdout).toContain("  sergio machines build-image cloud-render --approved-usd=0.63\n");
    expect(existsSync(join(dir, "library", ".render", "spend"))).toBe(false);
    expect(existsSync(join(dir, "library", ".render", "leases"))).toBe(false);
  });

  it("runs Claude Code's prompt hook against the project it is given", () => {
    new SessionState(join(dir, ".claude", "pva")).post("review", "New review thread on \"scene-2\"");
    const out = sergio(["hook", "inbox"], { CLAUDE_PROJECT_DIR: dir });
    expect(out.status).toBe(0);
    expect(JSON.parse(out.stdout).hookSpecificOutput.additionalContext).toContain("scene-2");
  });

  it("prints the status line from the studio folder's server status", () => {
    new SessionState(join(dir, ".claude", "pva")).setStatus("pva", "pva 0.2.0 (ready)");
    const out = sergio(["statusline"], { CLAUDE_PROJECT_DIR: dir });
    expect(out.status).toBe(0);
    expect(out.stdout).toContain("pva 0.2.0 (ready)");
  });

  it("stays quiet at session start when no gateway is running", () => {
    const out = sergio(["hook", "session-start"], { CLAUDE_PROJECT_DIR: dir, AVG_GATEWAY_URL: "http://127.0.0.1:9" });
    expect(out.status).toBe(0);
    expect(out.stdout).toBe("");
  });

  it("serves the studio's tools over MCP from a studio folder", async () => {
    const transport = new StdioClientTransport({
      command: process.execPath,
      args: [BIN, "mcp"],
      cwd: tmpdir(),
      env: {
        PATH: process.env.PATH ?? "",
        HOME: dir,
        SERGIO_STUDIO_DIR: dir,
        AVG_CLAUDE_STATE_DIR: join(dir, "state"),
        AVG_GATEWAY_URL: "http://127.0.0.1:9",
      },
      stderr: "ignore",
    });
    const client = new Client({ name: "test", version: "0" });
    await client.connect(transport);
    try {
      const { tools } = await client.listTools();
      expect(tools.map((t) => t.name)).toContain("pva_version");
      const config = await client.callTool({ name: "pva_config", arguments: {} });
      const text = (config.content as Array<{ text: string }>)[0]!.text;
      expect(JSON.parse(text).libraryRoot).toBe(join(dir, "library"));
    } finally {
      await client.close();
    }
  }, 120_000);
});
