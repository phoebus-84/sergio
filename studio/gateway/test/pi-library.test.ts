// What a Pi the gateway starts is given: the gateway's own environment, and in it
// the unit and the library. The tools of a Pi the gateway starts work on the library the gateway serves,
// wherever the gateway was told of it. Named in its configuration alone, it was
// not handed on, and Pi's tools looked for a `library` in the unit's own folder.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config/index.js";
import { PiProcessManager } from "../src/rpc/process-manager.js";
import { ownWord } from "../src/rpc/start-folder.js";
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
  vi.stubEnv("MADE_UP_PROVIDER_API_KEY", "made-up");
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", join(top, "operator-key"));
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
    const url = await gateway.start();
    await manager.session("harbour/tides/first");
    const [said] = readFileSync(heardFile(top, folder(served)), "utf-8").split("\n");
    const { library, environment: given } = JSON.parse(said!) as { library: string; environment: Record<string, string> };
    expect(library).toBe(join(top, served));

    // All of the gateway's own, a provider's key among it, but where the operator's key is; and what the gateway says.
    const { AVG_OPERATOR_KEY_FILE: _kept, ...own } = process.env;
    const due = {
      ...own, ...ownWord(process.env), AVG_HEADLESS: "1", AVG_GATEWAY_URL: url, AVG_GATEWAY_TOKEN: "made-up-agent-token",
      AVG_AGENT_UNIT: "harbour/tides/first", AVG_LIBRARY_ROOT: join(top, served),
    };
    const hashed = Object.fromEntries(Object.entries(due).map(([name, value]) => [name, createHash("sha256").update(value!).digest("hex")]));
    // The shell that starts it adds its own.
    for (const env of [given, hashed]) for (const name of ["PWD", "OLDPWD", "SHLVL", "_"]) delete env[name];
    expect(given).toEqual(hashed);
    expect(given).toHaveProperty("MADE_UP_PROVIDER_API_KEY");
  } finally {
    await gateway.stop();
  }
}, 120_000);
