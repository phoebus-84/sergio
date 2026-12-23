/**
 * `sergio`, the command a harness starts: it runs the studio from whatever
 * directory a person works in, never from the repository.
 */

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { OPERATOR_TOOLS } from "../mcp/operator-tools.js";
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
    expect(asked.stdout).toContain("  sergio machines build-image cloud-render --approved-usd=0.73\n");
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

  it("asks for a configuration file before it starts the gateway", () => {
    const out = sergio(["gateway"]);
    expect(out.status).toBe(2);
    expect(out.stderr).toContain("sergio gateway: name a configuration file");
    const missing = sergio(["gateway", "nowhere.json"]);
    expect(missing.status).toBe(2);
    expect(missing.stderr).toContain(join(dir, "nowhere.json"));
  });

  // Started from a studio folder, a default would make the token and the
  // operator key there, where the agent reads, and serve the folder itself.
  it("refuses a configuration that leaves the token, the operator key or the library to a default", () => {
    mkdirSync(join(dir, "library"));
    writeFileSync(join(dir, "gateway.json"), JSON.stringify({ libraryRoots: ["library"], operatorKey: { file: "operator-key" } }));
    const out = sergio(["gateway", "gateway.json"]);
    expect(out.status).toBe(2);
    expect(out.stderr).toContain("token.file");
    expect(out.stderr).not.toContain("operatorKey.file");
    writeFileSync(join(dir, "empty.json"), "{}");
    const empty = sergio(["gateway", "empty.json"]);
    expect(empty.status).toBe(2);
    expect(empty.stderr).toMatch(/token\.file, operatorKey\.file, libraryRoots/);
    for (const made of [".gateway-token", ".operator-key", "operator-key"]) expect(existsSync(join(dir, made))).toBe(false);
  });

  it("starts the gateway from a configuration file, in whatever directory it is run, with its paths from the file's folder", async () => {
    const port = await new Promise<number>((done, fail) => {
      const probe = createServer();
      probe.on("error", fail);
      probe.listen(0, "127.0.0.1", () => {
        const address = probe.address();
        probe.close(() => done(typeof address === "object" && address ? address.port : 0));
      });
    });
    // A library beside the directory it is run in too: not the one it serves.
    const config = join(dir, "config");
    mkdirSync(join(config, "library", "kitchen", "series", "basics", "episodes", "ep-one"), { recursive: true });
    mkdirSync(join(dir, "library"));
    writeFileSync(join(config, "gateway.json"), JSON.stringify({
      port,
      libraryRoots: ["library"],
      token: { file: "token" },
      operatorKey: { file: "operator-key" },
    }));
    const child = spawn(process.execPath, [BIN, "gateway", join("config", "gateway.json")], {
      cwd: dir,
      env: { PATH: process.env.PATH ?? "", HOME: dir },
      stdio: "ignore",
    });
    try {
      let healthy = false;
      for (let attempt = 0; attempt < 240 && !healthy; attempt++) {
        healthy = await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok, () => false);
        if (!healthy) await new Promise((wait) => setTimeout(wait, 250));
      }
      expect(healthy).toBe(true);
      const token = readFileSync(join(config, "token"), "utf-8").trim();
      expect(existsSync(join(config, "operator-key"))).toBe(true);
      for (const made of ["token", "operator-key"]) expect(existsSync(join(dir, made))).toBe(false);
      const root = await fetch(`http://127.0.0.1:${port}/`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json()) as { engine: { version: string }; libraryRoots: string[] };
      expect(root.engine.version).toBe(VERSION);
      expect(root.libraryRoots).toEqual([join(config, "library")]);

      // The tools the operator runs are the engine's own, loaded in this
      // process (ADR-0085): listed, and two that only read, run. The budget's
      // asks this same gateway, so it was given its address and its token.
      const { tools } = await fetch(`http://127.0.0.1:${port}/api/tools`, { headers: { authorization: `Bearer ${token}` } }).then((r) => r.json()) as { tools: { name: string }[] };
      expect(tools.map((t) => t.name)).toEqual(Object.keys(OPERATOR_TOOLS));
      const operator = readFileSync(join(config, "operator-key"), "utf-8").trim();
      const run = (tool: string) => fetch(`http://127.0.0.1:${port}/api/channels/kitchen/series/basics/episodes/ep-one/tool-runs`, {
        method: "POST", headers: { authorization: `Bearer ${operator}`, "content-type": "application/json" }, body: JSON.stringify({ tool }),
      }).then(async (r) => ({ status: r.status, body: await r.json() as { state: string; error: string | null } }));
      for (const tool of ["pva_styles", "pva_budget_status"]) {
        expect(await run(tool)).toMatchObject({ status: 200, body: { state: "completed", error: null } });
      }
    } finally {
      child.kill();
      await new Promise((done) => child.once("exit", done));
    }
  }, 120_000);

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
