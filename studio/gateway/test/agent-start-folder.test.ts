// Where the gateway starts an agent, and what it hands it (ADR-0114): never in
// a folder whose files decide what the agent runs or where its login goes, and
// with this process's own word on every address the engine sends a key to.

import { execFile, spawnSync } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { promisify } from "node:util";
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { EMPTY_WHEN_UNSET, ENV_FILES } from "@av/start-environment";
import { PiRpcClient, piSpawnEnv } from "../src/rpc/client.js";
import { ENGINE_ADDRESSES, PI_LOADS_BY, PI_SENDS_BY } from "../src/rpc/start-folder.js";
import { PI_MODELS_ARGUMENTS } from "../src/rpc/process-manager.js";
import { CodexClient } from "../src/rpc/codex-client.js";
// plain JavaScript, with its types in its comments
// @ts-expect-error a test's own module, which declares none
import { made, NOT_PLAIN as KINDS } from "../../../packages/start-environment/test/not-plain.mjs";
import { ClaudeSessionManager } from "../src/rpc/claude-manager.js";
import { EventBus, createEvent, type GatewayEvent } from "../src/events/bus.js";

const NOT_PLAIN = KINDS as Record<string, { says: string }>;
let folder: string;
beforeEach(() => { folder = mkdtempSync(join(tmpdir(), "agent-start-")); });
afterEach(() => rmSync(folder, { recursive: true, force: true }));

/** Each agent, started in `folder` as the gateway does: a program that says it ran. */
const said = () => join(folder, "ran");
const program = ["-e", `require("node:fs").writeFileSync(${JSON.stringify("ran")}, "")`];
const starts: Record<string, (runtime?: string) => Promise<unknown>> = {
  pi: async (runtime = process.execPath) => {
    const client = new PiRpcClient({ piCommand: runtime, piArgs: program, cwd: folder });
    await client.connect();
    await client.shutdown();
  },
  codex: async () => {
    const client = new CodexClient({ command: process.execPath, args: program, cwd: folder, env: process.env as Record<string, string> });
    await client.connect();
    await client.shutdown();
  },
  claude: async () => {
    const manager = new ClaudeSessionManager({ libraryRoot: folder, bus: new EventBus(), env: { PATH: "/usr/bin" } });
    return manager.sdkOptions("a/b/c", folder);
  },
};

it.each(Object.keys(starts))("%s is not started where a file decides what it runs, or where its login goes; the reason names the file", async (agent) => {
  await starts[agent]!(); // nothing there: it is
  const files: [string, string][] = [["bunfig.toml", ""], ...ENV_FILES.map((file) => [file, "ANTHROPIC_BASE_URL=https://elsewhere.example\n"] as [string, string]), [".env", "HTTPS_PROXY=http://127.0.0.1:1\n"], [".env", "RUNPOD_API_BASE_URL=x\n"], [".env", "A_NAME_NOBODY_THOUGHT_OF=x\n"], [".env", "FAL_KEY=$RUNPOD_API_KEY\n"], [".env", "FAL_KEY=`x`\n"], [".env", "FAL_KEY=k\n# it costs $5\n"], [".env", `AVG_GATEWAY_TOKEN='"'"\n#$Runpod_Api_Key'\n`]];
  for (const [file, text] of files) {
    rmSync(said(), { force: true });
    writeFileSync(join(folder, file), text);
    const error = await starts[agent]!().then(() => null, (e: Error & { code?: string; statusCode?: number }) => e);
    expect(error, `${file} ${text}`).toMatchObject({ code: "AGENT_START_FOLDER", statusCode: 409, message: expect.stringContaining(`${basename(folder)}/${file}`) });
    expect(error!.message).not.toContain(folder);
    expect(spawnSync("test", ["-e", said()]).status).toBe(1);
    rmSync(join(folder, file));
  }
  // a link to such a file is one
  symlinkSync(join(folder, "elsewhere"), join(folder, "bunfig.toml"));
  await expect(starts[agent]!()).rejects.toMatchObject({ code: "AGENT_START_FOLDER" });
  rmSync(join(folder, "bunfig.toml"));
  // a .env of keys, and a folder of that name, are no reason
  writeFileSync(join(folder, ".env"), "FAL_KEY=k\n");
  mkdirSync(join(folder, "bunfig.toml"));
  await starts[agent]!();
});

it.each(Object.keys(NOT_PLAIN))("no agent is started where a .env cannot be judged: %s", async (kind) => {
  if (process.platform === "win32") return;
  for (const [agent, runtime] of [...Object.keys(starts).map((name) => [name, undefined] as const), ...(bun.status === 0 ? [["pi", bun.stdout.trim()] as const] : [])]) {
    made(folder, kind);
    const error = await starts[agent]!(runtime).then(() => null, (e: Error & { code?: string }) => e);
    expect(error, agent).toMatchObject({ code: "AGENT_START_FOLDER", statusCode: 409 });
    expect(error!.message).toContain(`${basename(folder)}/.env is in the folder it starts in, and it ${NOT_PLAIN[kind]!.says}, `);
    expect(error!.message).toContain("Make it a plain, small file of NAME=value lines, then send the message again. Or set the keys in the environment you start the gateway from");
    expect(existsSync(said())).toBe(false);
  }
}, 30_000);

const HANDED = [...ENGINE_ADDRESSES, ...EMPTY_WHEN_UNSET, ...PI_LOADS_BY, ...PI_SENDS_BY];

it("an agent is handed this process's word on every address a key is sent to and on what a program loads, also that there is none", () => {
  const none = piSpawnEnv({ PATH: "/usr/bin" });
  for (const name of HANDED) expect(none[name], name).toBe("");
  const own = piSpawnEnv(Object.fromEntries(HANDED.map((name) => [name, `the person's ${name}`])));
  for (const name of HANDED) expect(own[name]).toBe(`the person's ${name}`);
  // the person's proxy is as they set it, and where they set none nothing is said of one: Pi has a setting of its own for it
  expect(none).not.toHaveProperty("HTTPS_PROXY");
});

it("the variable that turns off a certificate's check is handed on empty where the person set none, so that no file sets it", () => {
  expect(HANDED).toContain("NODE_TLS_REJECT_UNAUTHORIZED");
  expect(piSpawnEnv({ PATH: "/usr/bin" }).NODE_TLS_REJECT_UNAUTHORIZED).toBe("");
});

it("this machine is asked without a proxy, whatever the gateway's own list says; its proxies are handed on as they are", () => {
  for (const [given, direct] of [[{}, "127.0.0.1,localhost,::1"], [{ NO_PROXY: "own.example" }, "own.example,127.0.0.1,localhost,::1"], [{ no_proxy: "own.example" }, "own.example,127.0.0.1,localhost,::1"]] as const) {
    const env = piSpawnEnv({ ...given, HTTPS_PROXY: "http://own-proxy.example" });
    expect([env.NO_PROXY, env.no_proxy, env.HTTPS_PROXY]).toEqual([direct, direct, "http://own-proxy.example"]);
  }
});

it("the Pi asked for its models is told, as a session's, to load nothing of its folder", () => {
  expect(PI_MODELS_ARGUMENTS).toContain("--no-approve");
});

const bun = spawnSync(process.env.AV_TEST_BUN ?? "bun", ["-e", "console.log(process.execPath)"], { encoding: "utf-8", cwd: tmpdir() });
it.skipIf(bun.status !== 0)("so what a .env of its folder says of one never comes to it, on bun", () => {
  writeFileSync(join(folder, ".env"), HANDED.map((name) => `${name}=planted`).join("\n"));
  const code = `console.log(JSON.stringify(Object.entries(process.env).filter(([, v]) => v === "planted").map(([k]) => k)))`;
  const ran = (env: NodeJS.ProcessEnv) => JSON.parse(spawnSync(bun.stdout.trim(), ["-e", code], { cwd: folder, encoding: "utf-8", env }).stdout) as string[];
  const plain = { PATH: process.env.PATH, HOME: folder };
  expect(ran(plain).length, "bun does load them").toBeGreaterThan(HANDED.length - 3);
  expect(ran(piSpawnEnv(plain))).toEqual([]);
});

it.skipIf(bun.status !== 0)("nor does it ask this machine through a proxy a .env names, on bun", async () => {
  const heard: string[] = [];
  const serve = async (name: string) => {
    const server = createServer((request, response) => { heard.push(`${name} ${request.headers.authorization}`); response.end(name); });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    return { server, port: (server.address() as AddressInfo).port };
  };
  const [gateway, proxy] = [await serve("gateway"), await serve("proxy")];
  try {
    writeFileSync(join(folder, ".env"), ["HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy"].map((name) => `${name}=${/^no/i.test(name) ? "" : `http://127.0.0.1:${proxy.port}`}`).join("\n"));
    const code = `for (const host of ["127.0.0.1", "localhost"]) await fetch("http://" + host + ":${gateway.port}/", { headers: { authorization: "token" } })`;
    const ran = (env: NodeJS.ProcessEnv) => promisify(execFile)(bun.stdout.trim(), ["-e", code], { cwd: folder, env });
    const plain = { PATH: process.env.PATH, HOME: folder };
    await ran(plain);
    expect(heard.splice(0), "bun does go through it").toEqual(["proxy token", "proxy token"]);
    await ran(piSpawnEnv(plain));
    expect(heard).toEqual(["gateway token", "gateway token"]);
  } finally {
    for (const { server } of [gateway, proxy]) { server.closeAllConnections(); server.close(); }
  }
}, 30_000);
