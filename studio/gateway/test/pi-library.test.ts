// The tools of a Pi the gateway starts work on the library the gateway serves,
// wherever the gateway was told of it. Named in its configuration alone, it was
// not handed on, and Pi's tools looked for a `library` in the unit's own folder.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config/index.js";
import { PiProcessManager } from "../src/rpc/process-manager.js";
import { createGateway } from "../src/server.js";
import { eventsPi, heardFile } from "./support/heard-file.js";

let top: string;
beforeEach(() => { top = mkdtempSync(join(tmpdir(), "pi-library-")); });
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(top, { recursive: true, force: true });
});

it.each([
  ["its configuration alone", undefined, "configured"],
  ["the environment too, which wins", "of-the-environment", "of-the-environment"],
])("named in %s", async (_where, environment, served) => {
  const folder = (library: string) => join(top, library, "harbour", "series", "tides", "episodes", "first");
  for (const library of ["configured", "of-the-environment"]) mkdirSync(folder(library), { recursive: true });
  vi.stubEnv("AVG_LIBRARY_ROOT", environment && join(top, environment));
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [join(top, "configured")] });
  config.token.file = join(top, "token");
  config.operatorKey.file = join(top, "operator-key");
  config.logging.level = "error";
  let manager!: PiProcessManager;
  const gateway = await createGateway(config, "made-up-agent-token", undefined, {
    agent: (context) => (manager = new PiProcessManager({ ...context, piCommand: eventsPi(top), agentExtension: "" })),
  });
  try {
    await gateway.start();
    await manager.session("harbour/tides/first");
    const [said] = readFileSync(heardFile(top, folder(served)), "utf-8").split("\n");
    expect(JSON.parse(said!)).toEqual({ library: join(top, served) });
  } finally {
    await gateway.stop();
  }
}, 120_000);
