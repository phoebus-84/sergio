// A gateway that chooses its own port says where it listens (#203).
//
// The configuration's default port is 0, and nothing said which port the
// system gave: a desktop client that started the gateway had to read it from
// the banner, the agents the gateway starts were told port 0
// (AVG_GATEWAY_URL=http://127.0.0.1:0), and the banner doubled its scheme
// (`http://http://127.0.0.1:…`). Now the configuration can name an address
// file, which the gateway writes once it listens and removes when it stops,
// and the agents are given the address it is bound to.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, resolveConfigPaths, type Config } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { piSpawnEnv, type AgentGateway } from "../src/rpc/client.js";
import { startBanner } from "../src/main.js";
import { PiProcessManager } from "../src/rpc/process-manager.js";

let dir: string;
let running: GatewayInstance | null = null;

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "gw-address-file-"));
  await mkdir(join(dir, "keys"), { recursive: true });
  await mkdir(join(dir, "library"), { recursive: true });
  await mkdir(join(dir, "run"), { recursive: true });
  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
});

afterEach(async () => {
  await running?.stop();
  running = null;
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

function configWith(port: number, addressFile?: string): Config {
  const config = loadConfig();
  config.port = port;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.libraryRoots = [join(dir, "library")];
  if (addressFile) config.addressFile = addressFile;
  return config;
}

/** Starts a gateway, keeping what its agents would be given (a Pi manager starts no agent until asked). */
async function start(config: Config): Promise<{ gateway: GatewayInstance; agents: AgentGateway }> {
  let agents: AgentGateway | undefined;
  const gateway = await createGateway(config, resolveToken(config.token), undefined, {
    agent: (context) => {
      agents = context.gateway;
      return new PiProcessManager(context);
    },
  });
  running = gateway;
  await gateway.start();
  return { gateway, agents: agents! };
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

describe("the address file (#203)", () => {
  it("with port 0, holds the address the gateway listens on, which answers /health, and which an agent is given", async () => {
    const file = join(dir, "run", "gateway.address");
    const { agents } = await start(configWith(0, file));
    const address = await readFile(file, "utf-8");
    expect(address).toMatch(/^http:\/\/127\.0\.0\.1:[1-9][0-9]*$/);
    expect(address).not.toMatch(/:0$/);
    const res = await fetch(`${address}/health`);
    expect(res.status).toBe(200);
    expect(piSpawnEnv({}, agents).AVG_GATEWAY_URL).toBe(address);
  });

  it("is the owner's alone, and written whole: no temporary file is left beside it", async () => {
    const file = join(dir, "run", "gateway.address");
    await writeFile(file, "http://127.0.0.1:1\n", { mode: 0o644 });
    await start(configWith(0, file));
    if (process.platform !== "win32") expect((await stat(file)).mode & 0o777).toBe(0o600);
    expect(await readFile(file, "utf-8")).not.toBe("http://127.0.0.1:1\n");
    expect(await readdir(join(dir, "run"))).toEqual(["gateway.address"]);
  });

  it("a configured port is written as it is", async () => {
    const port = await freePort();
    const file = join(dir, "run", "gateway.address");
    const { agents } = await start(configWith(port, file));
    expect(await readFile(file, "utf-8")).toBe(`http://127.0.0.1:${port}`);
    expect(agents.url).toBe(`http://127.0.0.1:${port}`);
  });

  it("is removed when the gateway stops", async () => {
    const file = join(dir, "run", "gateway.address");
    const { gateway } = await start(configWith(0, file));
    await gateway.stop();
    running = null;
    await expect(stat(file)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("is not removed when another gateway has written its own address there since", async () => {
    const file = join(dir, "run", "gateway.address");
    const { gateway } = await start(configWith(0, file));
    await writeFile(file, "http://127.0.0.1:1");
    await gateway.stop();
    running = null;
    expect(await readFile(file, "utf-8")).toBe("http://127.0.0.1:1");
  });

  it("a gateway that cannot write it does not start, and leaves nothing listening", async () => {
    // Its folder is a file: the address cannot be written there.
    await writeFile(join(dir, "run", "blocked"), "");
    const config = configWith(0, join(dir, "run", "blocked", "gateway.address"));
    const gateway = await createGateway(config, resolveToken(config.token));
    await expect(gateway.start()).rejects.toThrow();
    expect(gateway.app.server.listening).toBe(false);
  });

  it("is resolved against the configuration's folder, as the other paths are", () => {
    const config = resolveConfigPaths({ ...configWith(0), addressFile: "run/gateway.address" }, dir);
    expect(config.addressFile).toBe(join(dir, "run", "gateway.address"));
  });

  it("without one, an agent is still given the bound port, never 0", async () => {
    const { agents } = await start(configWith(0));
    expect(agents.url).toMatch(/^http:\/\/127\.0\.0\.1:[1-9][0-9]*$/);
  });
});

describe("the banner (#203)", () => {
  it("names each address once, with one scheme", () => {
    expect(startBanner("http://127.0.0.1:5198")).toEqual([
      "[gateway] Listening on http://127.0.0.1:5198",
      "[gateway] Health: http://127.0.0.1:5198/health",
      "[gateway] Docs:   http://127.0.0.1:5198/docs",
    ]);
  });
});
