// ---------------------------------------------------------------------------
// The gateway names, once at its start, the pipelines no unit reads (#253)
// ---------------------------------------------------------------------------
// Since #253 a library's pipelines are read from its pipelines/ folders only.
// A library made before may keep one elsewhere, and its unit would read
// "pipeline not found", or a built-in of the same id, with nothing saying why.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const made: string[] = [];
const gateways: GatewayInstance[] = [];
afterEach(async () => {
  await Promise.all(gateways.splice(0).map((g) => g.stop()));
  for (const dir of made.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const manifest = (id: string) => JSON.stringify({
  pipeline: {
    id, version: "1.0.0", description: "a library's own",
    stages: [{ id: "brief", name: "Brief", type: "editorial", description: "Brief", inputs: [], outputs: [],
      gates: { autopilot: true, review: "none", retry_on_failure: 0 }, depends_on: [] }],
  },
});

describe("the gateway's start (#253)", () => {
  it("warns of each pipeline manifest no unit reads, with the folder to move it to, and of none that is read", async () => {
    const root = mkdtempSync(join(tmpdir(), "gw-misplaced-"));
    const keys = mkdtempSync(join(tmpdir(), "gw-misplaced-keys-"));
    made.push(root, keys);
    const episode = join(root, "chan", "series", "show", "episodes", "ep");
    mkdirSync(episode, { recursive: true });
    writeFileSync(join(episode, "own.yaml"), manifest("own"));
    mkdirSync(join(root, "chan", "pipelines"), { recursive: true });
    writeFileSync(join(root, "chan", "pipelines", "kept.yaml"), manifest("kept"));
    // A series set aside, as pva_create_series made it, is passed over.
    for (const name of ["_old", "_"]) {
      mkdirSync(join(root, "chan", "series", name), { recursive: true });
      writeFileSync(join(root, "chan", "series", name, "settings.yaml"), "# Series settings\n");
    }

    const config = loadConfig();
    config.port = 0;
    config.host = "127.0.0.1";
    config.token.file = join(keys, "token");
    config.operatorKey.file = join(keys, "operator-key");
    config.libraryRoots = [root];
    config.logging.level = "silent";
    const gateway = await createGateway(config, resolveToken(config.token));
    gateways.push(gateway);

    expect(await gateway.misplacedPipelines).toEqual([
      `pipeline "own" in ${join("chan", "series", "show", "episodes", "ep", "own.yaml")} is not read: ` +
      `a library's pipelines are read from pipelines/ folders only (ADR-0066); move it to ${join("chan", "series", "show", "pipelines")}/`,
    ]);
  });
});
