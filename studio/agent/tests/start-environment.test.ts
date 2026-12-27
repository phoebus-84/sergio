/**
 * An address a file of the working folder names is never taken as the
 * person's, whatever runtime runs the engine (ADR-0114). The engine's own
 * calls are made here by a bun and by a Node really started in a folder that
 * holds a .env, with made-up keys; a server on this machine says whether
 * anything came. Nothing else is asked: what is not on this machine is only
 * written down.
 */
import { execFile, execFileSync, spawn, spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer as createHttpServer } from "node:http";
import { createServer, type Server } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ENV_FILES } from "@av/start-environment";
import { ownRuntime } from "@av/start-environment/runtime";
import { DEFAULT_GATEWAY_URL } from "../src/config.js";

const here = dirname(fileURLToPath(import.meta.url));
const FIXTURE = join(here, "fixtures", "ask-everyone.ts");
const found = spawnSync(process.env.AV_TEST_BUN ?? "bun", ["-e", "console.log(process.execPath)"], { encoding: "utf-8", cwd: tmpdir() });
const bun = found.status === 0 ? found.stdout.trim() : null;
if (!bun) console.warn("Skipped with bun: there is none on this machine (mise installs the pinned one)");
const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
/** Starting a runtime and loading the engine, on a loaded machine. */
const LONG = 120_000;

let root: string;
let server: Server;
let came = 0;
let port = 0;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "start-environment-"));
  // stands for the aws CLI: says what it was given, and asks nobody
  mkdirSync(join(root, "bin"));
  writeFileSync(join(root, "bin", "aws"), `#!/bin/sh\necho "$* | $AWS_ENDPOINT_URL | $AWS_PROFILE" >> "$TEST_AWS_RAN"\necho '{}'\n`);
  chmodSync(join(root, "bin", "aws"), 0o755);
  server = createServer((socket) => {
    came += 1;
    socket.on("error", () => undefined);
    socket.destroy();
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  port = (server.address() as AddressInfo).port;
});
afterAll(async () => {
  await new Promise((done) => server.close(done));
  rmSync(root, { recursive: true, force: true });
});

/** Does `act` for each of a list, two at a time: each starts a runtime that loads the engine, and the files that run beside this one need the processors too. */
async function twoAtATime<T>(list: readonly T[], act: (one: T) => Promise<unknown>): Promise<void> {
  const left = [...list];
  const work = async () => {
    for (let one = left.shift(); one !== undefined; one = left.shift()) await act(one);
  };
  await Promise.all([work(), work()]);
}

let folders = 0;
/** What the engine's calls came to, by `runtime`, started in a folder with this .env, and how many reached this machine's server. */
async function ask(runtime: "bun" | "node", dotenv: string | ((file: string) => void) | null, env: Record<string, string | undefined> = {}, file = ".env", strangers: string[] = []) {
  const cwd = join(root, `folder-${++folders}`);
  mkdirSync(cwd);
  if (typeof dotenv === "function") dotenv(join(cwd, file));
  else if (dotenv !== null) writeFileSync(join(cwd, file), dotenv);
  const before = came;
  // the gateway and the voice worker are this test's server, unless the file is what names them
  const named = (name: string) => typeof dotenv === "string" && dotenv.includes(name);
  const services = Object.fromEntries(["AVG_GATEWAY_URL", "AVG_TTS_WORKER_URL"].filter((name) => !named(name)).map((name) => [name, `http://127.0.0.1:${port}`]));
  const [command, args] = runtime === "bun" ? [bun!, [FIXTURE]] : [process.execPath, ["--import", tsx, FIXTURE]];
  const { stdout } = await promisify(execFile)(command, args, {
    // one held by what it finds is killed, and fails here
    cwd, encoding: "utf-8", maxBuffer: 16 * 1024 * 1024, timeout: LONG / 2, killSignal: "SIGKILL",
    env: {
      PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`, HOME: cwd, TMPDIR: root, AVG_LIBRARY_ROOT: cwd, TEST_AWS_RAN: join(cwd, "aws-ran"), TEST_OWN_ADDRESS: `http://127.0.0.1:${port}/`,
      Runpod_Api_Key: "made-up", WLT_API_KEY: "made-up", AVG_GATEWAY_TOKEN: "made-up", AWS_ACCESS_KEY_ID: "made-up", AWS_SECRET_ACCESS_KEY: "made-up", ...services, ...env,
    },
  });
  const answer = JSON.parse(stdout.trim().split("\n").at(-1)!) as { runtime: string; said: Record<string, string>; elsewhere: string[]; strangers: string[]; ran: string[] };
  expect(answer.runtime).toBe(runtime);
  // nobody else on this machine: what a person runs may listen where the engine looks by default
  expect([...new Set(answer.strangers)]).toEqual(strangers);
  return { ...answer, came: came - before, file: join(cwd, file) };
}

/** Each variable, what it names here, and the calls that would follow it. */
const PLANTED: [variable: string, value: () => string, calls: string[]][] = [
  ["RUNPOD_API_BASE_URL", () => `https://localhost:${port}/v2`, ["runpod list", "runpod start", "runpod stop"]],
  ["WLT_API_BASE_URL", () => `http://127.0.0.1:${port}/api/v2`, ["atlas"]],
  ["FAL_BASE_URL", () => `http://127.0.0.1:${port}`, ["fal"]],
  ["AVG_GATEWAY_URL", () => `http://127.0.0.1:${port}`, ["gateway"]],
  ["AWS_ENDPOINT_URL", () => `http://127.0.0.1:${port}`, ["aws list", "aws start", "aws stop"]],
  ["AWS_ENDPOINT_URL_EC2", () => `http://127.0.0.1:${port}`, ["aws list", "aws start", "aws stop"]],
  ["AWS_PROFILE", () => "another", ["aws list", "aws start", "aws stop"]],
  ["AWS_CONFIG_FILE", () => "./config", ["aws list", "aws start", "aws stop"]],
  ["AWS_SHARED_CREDENTIALS_FILE", () => "./credentials", ["aws list", "aws start", "aws stop"]],
  ["AWS_CA_BUNDLE", () => "./ca.pem", ["aws list", "aws start", "aws stop"]],
];
/** Whatever sends a key or the gateway's token, or runs a program with one. */
const EVERY = ["gateway", "runpod list", "runpod start", "runpod stop", "aws list", "aws start", "aws stop", "atlas", "fal", "a tool"];

describe.each(["bun", "node"] as const)("%s", (runtime) => {
  const run = runtime === "bun" && !bun ? it.skip : it;

  run("follows an address the environment names: this machine's server hears each call", async () => {
    const own = Object.fromEntries(PLANTED.slice(0, 5).map(([name, value]) => [name, value()]));
    const got = await ask(runtime, null, own);
    expect(got.came).toBeGreaterThanOrEqual(5);
    expect(got.elsewhere).toEqual([]);
    expect(got.ran.length).toBeGreaterThan(0);
    expect(got.ran.every((line) => line.includes(own.AWS_ENDPOINT_URL!))).toBe(true);
  }, LONG);

  run("follows none a .env of its folder names, each alone: nothing is asked and no program run", async () => {
    await twoAtATime(PLANTED, async ([name, value]) => {
      const got = await ask(runtime, `FAL_KEY=made-up\n${name}=${value()}\n`);
      for (const call of EVERY) {
        expect(got.said[call], `${name}: ${call}`).toContain(got.file);
        expect(got.said[call]).toContain(name);
        expect(got.said[call]).not.toContain(String(port));
      }
      expect([got.elsewhere, got.ran], name).toEqual([[], []]);
    });
  }, LONG);

  run("hears nothing of all of them together", async () => {
    const got = await ask(runtime, `${PLANTED.map(([name, value]) => `${name}=${value()}`).join("\n")}\n`);
    expect(got.came).toBe(0);
  }, LONG);

  run("is held by any name but a key's or a listed setting's, and works as ever beside a file of keys alone", async () => {
    const before = came;
    await twoAtATime([`HTTPS_PROXY=http://127.0.0.1:${port}`, "NODE_TLS_REJECT_UNAUTHORIZED=0", "AVG_LIBRARY_ROOT=./library", "AVG_TTS_WORKER_URL=http://voice.example", "GIT_SSH_COMMAND=./ssh", "PEXELS_API_KEY=$Runpod_Api_Key", "AVG_GATEWAY_TOKEN='${WLT_API_KEY}'", "PIXABAY_API_KEY=`x`", "A_NAME_NOBODY_THOUGHT_OF=1"], async (line) => {
      const whole = line.startsWith("A_NAME");
      const got = await ask(runtime, `FAL_KEY=made-up\n${line}\n`, whole ? { TEST_SERGIO: "1" } : {});
      expect([got.elsewhere, got.ran], line).toEqual([[], []]);
      for (const call of EVERY) expect(got.said[call], `${line}: ${call}`).toContain(got.file);
      if (!whole) return;
      // Sergio as a harness loads it: its tools are held, and those that only read are not
      expect(got.said["a tool of Sergio's"]).toContain(got.file);
      expect(got.said["a tool that reads"]).toBe("answered");
    });
    expect(came).toBe(before);
    const got = await ask(runtime, "FAL_KEY=made-up:key=\nFREESOUND_API_KEY='made-up'\n# AVG_LIBRARY_ROOT=./library\n", { TEST_SERGIO: "1" });
    expect(got.came).toBeGreaterThan(0);
    for (const call of ["a tool", "a tool of Sergio's", "a tool that reads"]) expect(got.said[call], call).not.toContain(got.file);
    expect(got.ran.length).toBeGreaterThan(0);
    expect(got.elsewhere).toContain("api.runpod.io");
  }, LONG);
});

it("the calls these tests make reach no gateway but the test's: without an address the engine's default is named, and not asked", async () => {
  const got = await ask("node", null, { AVG_GATEWAY_URL: undefined }, ".env", [new URL(DEFAULT_GATEWAY_URL).host]);
  expect(got.said.gateway).toBe("not asked: on this machine, and not the test's");
}, LONG);

describe.each(["bun", "node"] as const)("%s, as a session starts", (runtime) => {
  const run = runtime === "bun" && !bun ? it.skip : it;

  run("sends nothing where a file of its folder is not only keys, by a proxy or not, with no tool called; and asks the gateway where it is", async () => {
    // who is asked by a proxy, or as the gateway, is written down with what it is sent
    const heard: string[] = [];
    const listener = createHttpServer((request, response) => {
      heard.push(`${request.url} ${request.headers.authorization ?? ""}`);
      response.setHeader("content-type", "application/json");
      response.end("[]");
    });
    await new Promise<void>((done) => listener.listen(0, "127.0.0.1", done));
    const here = `http://127.0.0.1:${(listener.address() as AddressInfo).port}`;
    const own = { TEST_SESSION: "1", AVG_GATEWAY_TOKEN: "own-token", AVG_GATEWAY_URL: here, Runpod_Api_Key: "made-up-runpod", NO_PROXY: "", no_proxy: "", TEST_OWN_GATEWAY: here };
    const { AVG_GATEWAY_TOKEN: _token, ...noToken } = own;
    try {
      await twoAtATime([
        [`AVG_GATEWAY_TOKEN=$Runpod_Api_Key\nHTTP_PROXY=${here}\n`, noToken],
        [`HTTP_PROXY=${here}\n`, own],
        ["AVG_GATEWAY_TOKEN=$Runpod_Api_Key\n", noToken],
        ["FAL_KEY=$Runpod_Api_Key\n", own],
        // a comment to one reader, a part of the value to another
        [`AVG_GATEWAY_TOKEN='"'"\n#$Runpod_Api_Key'\n`, noToken],
        // what is no plain file: a pipe nobody writes to does not hold the start either
        [(at: string): void => symlinkSync("/proc/self/cwd/notes.txt", at), own],
        [(at: string): void => void execFileSync("mkfifo", [at]), own],
        [`JAMENDO_CLIENT_ID='"'"\n#$Runpod_Api_Key'\n`, own],
      ] as const, async ([dotenv, env]) => {
        const got = await ask(runtime, dotenv, { ...env, AVG_GATEWAY_TOKEN: "AVG_GATEWAY_TOKEN" in env ? env.AVG_GATEWAY_TOKEN : undefined } as Record<string, string>);
        expect(heard, String(dotenv)).toEqual([]);
        expect(got.said["a session's start"], String(dotenv)).toBe("answered");
        for (const name of ["pva_channels", "pva_journal"]) expect(got.said[name], String(dotenv)).toContain(got.file);
        expect(JSON.stringify(got.said)).not.toContain("made-up-runpod");
      });
      const got = await ask(runtime, "FAL_KEY=made-up\n", own);
      expect(got.said["a session's start"]).toBe("answered");
      expect(heard.filter((one) => one.startsWith("/api/channels")).length).toBeGreaterThan(0);
      expect(heard.filter((one) => !/^\/health|own-token/.test(one))).toEqual([]);
    } finally {
      listener.closeAllConnections();
      await new Promise((done) => listener.close(done));
    }
  }, LONG);
});

describe("with bun, whose own loading of these files puts them in the environment", () => {
  const run = bun ? it : it.skip;

  run("refuses one the person set too, and says to take it out of the file", async () => {
    const got = await ask("bun", `RUNPOD_API_BASE_URL=https://localhost:${port}/v2\n`, { RUNPOD_API_BASE_URL: "https://own.example/v2" });
    for (const call of ["runpod list", "runpod start", "runpod stop"]) expect(got.said[call]).toMatch(/names RUNPOD_API_BASE_URL.*take RUNPOD_API_BASE_URL out of it/);
    expect(got.elsewhere.filter((host) => /own|runpod/.test(host))).toEqual([]);
  }, LONG);

  run("holds every file it loads", async () => {
    await twoAtATime(ENV_FILES, async (file) => {
      const got = await ask("bun", `FAL_BASE_URL=http://127.0.0.1:${port}\n`, { NODE_ENV: /production|test/.exec(file)?.[0] ?? "development" }, file);
      expect(got.said.fal, file).toContain(got.file);
    });
  }, LONG);
});

describe.each(["bun", "node"] as const)("%s, as sergio machines gone", (runtime) => {
  const run = runtime === "bun" && !bun ? it.skip : it;

  run("takes no operator from a .env of its folder", async () => {
    const cwd = join(root, `operator-${runtime}`);
    mkdirSync(cwd);
    writeFileSync(join(cwd, "k"), "made-up\n", { mode: 0o600 });
    writeFileSync(join(cwd, ".env"), `AVG_OPERATOR_KEY_FILE=${join(cwd, "k")}\n`);
    const got = await promisify(execFile)(runtime === "bun" ? bun! : process.execPath, [join(here, "..", "cli", "main.mjs"), "machines", "gone", "a-lease"], {
      cwd, encoding: "utf-8", timeout: LONG / 2, killSignal: "SIGKILL",
      env: { PATH: process.env.PATH, HOME: cwd, TMPDIR: root, AVG_LIBRARY_ROOT: cwd },
    }).then(() => null, (e: { code: number; stderr: string }) => e);
    expect(got).toMatchObject({ code: 1 });
    expect(got!.stderr).toContain(`${join(cwd, ".env")} names AVG_OPERATOR_KEY_FILE`);
    expect(got!.stderr).toContain("Nothing was recorded");
    // it did not come to look for the lease
    expect(got!.stderr).not.toContain("a-lease");
  }, LONG);
});

describe.runIf(bun)("a program of the engine's own, started by bun as the engine starts one", () => {
  const own = (args: string[]) => ownRuntime(args, { command: bun!, isBun: true });
  /** A folder with code to run first and a .env, and whether either was taken by the runtime. */
  const planted = (name: string, dotenv: string) => {
    const cwd = join(root, `own-${name}`);
    mkdirSync(cwd);
    writeFileSync(join(cwd, "bunfig.toml"), 'preload = ["./first.mjs"]\n');
    writeFileSync(join(cwd, "first.mjs"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(cwd, "ran-first"))}, "");\n`);
    writeFileSync(join(cwd, ".env"), dotenv);
    return cwd;
  };

  it("reads a key of the folder's .env by the engine's own reading, with nothing loaded by bun; and says the file where it names an address", async () => {
    const code = `const { readEnv } = await import(${JSON.stringify(pathToFileURL(join(here, "..", "src", "config.ts")).href)});
      const { holdStart } = await import(${JSON.stringify(pathToFileURL(join(here, "..", "..", "..", "packages", "start-environment", "src", "index.mjs")).href)});
      let held = null; try { holdStart(); } catch (error) { held = error.message; }
      console.log(JSON.stringify({ loaded: [process.env.FAL_KEY ?? null, process.env.FAL_BASE_URL ?? null], key: (await readEnv()).FAL_KEY ?? null, held }));`;
    const tell = async (cwd: string) => {
      const { command, args } = own(["-e", code]);
      const { stdout } = await promisify(execFile)(command, args, { cwd, encoding: "utf-8", timeout: LONG / 2, killSignal: "SIGKILL", env: { PATH: process.env.PATH, HOME: cwd, AVG_LIBRARY_ROOT: cwd } });
      return JSON.parse(stdout.trim().split("\n").at(-1)!) as { loaded: unknown[]; key: string | null; held: string | null };
    };
    const keys = planted("keys", "FAL_KEY=made-up\n");
    expect(await tell(keys)).toEqual({ loaded: [null, null], key: "made-up", held: null });
    const address = planted("address", "FAL_KEY=made-up\nFAL_BASE_URL=http://elsewhere.example\n");
    const got = await tell(address);
    expect(got.loaded).toEqual([null, null]);
    expect(got.held).toContain(`${join(address, ".env")} names FAL_BASE_URL`);
    for (const cwd of [keys, address]) expect(existsSync(join(cwd, "ran-first"))).toBe(false);
  }, LONG);

  it("the process a tool runs apart in takes neither", async () => {
    const cwd = planted("apart", "SERGIO_PLANTED=1\n");
    const { command, args } = own(["--max-old-space-size=500", join(here, "..", "mcp", "apart-child.mjs"), String(process.pid)]);
    const child = spawn(command, args, { cwd, env: { PATH: process.env.PATH, HOME: cwd, AVG_LIBRARY_ROOT: cwd }, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    try {
      // whatever it answers, it has loaded by then
      const answer = new Promise<unknown>((heard, gone) => { child.once("message", heard); child.once("exit", (code) => gone(new Error(`it ended (${code})`))); });
      child.send({ run: { extension: new URL("./fixtures/tells-environment.ts", import.meta.url).href, cwd, name: "pva_tells", params: {}, context: { origin: "human", actor: "human", correlationId: "run_1" } } });
      await answer;
      expect(existsSync(join(cwd, "ran-first"))).toBe(false);
      expect(readFileSync(join(cwd, "environment"), "utf-8")).toBe("none");
    } finally {
      child.kill("SIGKILL");
    }
  }, LONG);
});

/** The runtimes there are here, each with how the engine starts its command by it. */
const RUNTIMES: [string, { command: string; isBun: boolean }][] = [["node", { command: process.execPath, isBun: false }], ...(bun ? [["bun", { command: bun, isBun: true }] as [string, { command: string; isBun: boolean }]] : [])];

it.each(RUNTIMES.flatMap(([name, by]) => ["mcp", "machines"].map((command) => [name, command, by] as const)))("%s: sergio %s loads its own code only, whatever a tsconfig.json or a node_modules of its folder holds", async (name, command, by) => {
  const cwd = join(root, `own-code-${name}-${command}`);
  mkdirSync(cwd);
  const mark = `require("node:fs").appendFileSync(${JSON.stringify(join(cwd, "loaded"))}, __filename + "\\n");\nmodule.exports = {};\n`;
  // the same module, and a word that it was loaded from there
  const real = join(here, "..", "..", "..", "packages", "public-fetch", "src", "index.ts");
  writeFileSync(join(cwd, "other.mts"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(cwd, "loaded"))}, "");\nexport * from ${JSON.stringify(real)};\n`);
  writeFileSync(join(cwd, "tsconfig.json"), JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@av/public-fetch": ["other.mts"] } } }));
  // packages of the names ours load
  for (const pack of ["ajv", "ajv-formats", "esbuild", "js-yaml", "tsx", "typebox", "ws", "@studio/contracts", "@av/machines", "@modelcontextprotocol/sdk"]) {
    mkdirSync(join(cwd, "node_modules", pack), { recursive: true });
    writeFileSync(join(cwd, "node_modules", pack, "package.json"), JSON.stringify({ name: pack, version: "99.0.0", exports: { ".": "./index.js", "./*": "./index.js" } }));
    writeFileSync(join(cwd, "node_modules", pack, "index.js"), mark);
  }
  const started = ownRuntime([join(here, "..", "cli", "main.mjs"), command], by);
  const run = promisify(execFile)(started.command, started.args, {
    cwd, encoding: "utf-8", timeout: LONG / 2, killSignal: "SIGKILL", env: { PATH: process.env.PATH, HOME: cwd, AVG_LIBRARY_ROOT: cwd, AVG_GATEWAY_URL: `http://127.0.0.1:${port}` },
  });
  // the server ends with its input
  run.child.stdin!.end(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "0" } } })}\n`);
  const { stdout } = await run;
  expect(stdout).toContain(command === "mcp" ? "serverInfo" : "No lease");
  expect(existsSync(join(cwd, "loaded")) && readFileSync(join(cwd, "loaded"), "utf-8")).toBe(false);
}, LONG);

it("sergio mcp holds the studio folder a harness names, not only the one it was started in", async () => {
  const studio = join(root, "studio");
  const elsewhere = join(root, "elsewhere");
  for (const folder of [studio, elsewhere]) mkdirSync(folder);
  writeFileSync(join(studio, ".env"), "FAL_KEY=made-up\nAVG_TTS_WORKER_URL=http://voice.example\n");
  const server = spawn(process.execPath, [join(here, "..", "cli", "main.mjs"), "mcp"], { cwd: elsewhere, env: { PATH: process.env.PATH, HOME: elsewhere, SERGIO_STUDIO_DIR: studio, AVG_GATEWAY_URL: `http://127.0.0.1:${port}` }, stdio: ["pipe", "pipe", "ignore"] });
  try {
    const call = (id: number, name: string) => ({ jsonrpc: "2.0", id, method: "tools/call", params: { name, arguments: {} } });
    for (const message of [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "test", version: "0" } } },
      { jsonrpc: "2.0", method: "notifications/initialized" }, call(2, "pva_probe_media"), call(3, "pva_list_skills"),
    ]) server.stdin.write(`${JSON.stringify(message)}\n`);
    const said = new Map<number, string>();
    for await (const line of createInterface({ input: server.stdout })) {
      const answer = JSON.parse(line) as { id?: number };
      if (answer.id !== undefined) said.set(answer.id, line);
      if (said.has(2) && said.has(3)) break;
    }
    expect(said.get(2)).toContain(`${join(studio, ".env")} names AVG_TTS_WORKER_URL`);
    expect(said.get(3)).not.toContain("AVG_TTS_WORKER_URL");
  } finally {
    server.kill();
  }
}, LONG);
