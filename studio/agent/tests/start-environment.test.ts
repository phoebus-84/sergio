/**
 * An address a file of the working folder names is never taken as the
 * person's, whatever runtime runs the engine (ADR-0114). The engine's own
 * calls are made here by a bun and by a Node really started in a folder that
 * holds a .env, with made-up keys; a server on this machine says whether
 * anything came. Nothing else is asked: what is not on this machine is only
 * written down.
 */
import { execFile, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer, type Server } from "node:net";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ENV_FILES } from "@av/start-environment";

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

let folders = 0;
/** What the engine's calls came to, by `runtime`, started in a folder with this .env, and how many reached this machine's server. */
async function ask(runtime: "bun" | "node", dotenv: string | null, env: Record<string, string> = {}, file = ".env") {
  const cwd = join(root, `folder-${++folders}`);
  mkdirSync(cwd);
  if (dotenv !== null) writeFileSync(join(cwd, file), dotenv);
  const before = came;
  const [command, args] = runtime === "bun" ? [bun!, [FIXTURE]] : [process.execPath, ["--import", tsx, FIXTURE]];
  const { stdout } = await promisify(execFile)(command, args, {
    cwd, encoding: "utf-8", maxBuffer: 16 * 1024 * 1024,
    env: {
      PATH: `${join(root, "bin")}:${process.env.PATH ?? ""}`, HOME: cwd, TMPDIR: root, AVG_LIBRARY_ROOT: cwd, TEST_AWS_RAN: join(cwd, "aws-ran"), TEST_OWN_ADDRESS: `http://127.0.0.1:${port}/`,
      Runpod_Api_Key: "made-up", WLT_API_KEY: "made-up", AVG_GATEWAY_TOKEN: "made-up", AWS_ACCESS_KEY_ID: "made-up", AWS_SECRET_ACCESS_KEY: "made-up", ...env,
    },
  });
  const answer = JSON.parse(stdout.trim().split("\n").at(-1)!) as { runtime: string; said: Record<string, string>; elsewhere: string[]; ran: string[] };
  expect(answer.runtime).toBe(runtime);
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
const EVERY = ["runpod list", "runpod start", "runpod stop", "aws list", "aws start", "aws stop", "atlas", "fal", "gateway", "a tool", "a tool of Sergio's"];
/** The tool's address is this machine's own: it is asked when nothing holds it. */
const OF_THE_TOOL = 1;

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

  run("follows none a .env of its folder names, each alone: nothing is heard, and the CLI is run without it", async () => {
    await Promise.all(PLANTED.map(async ([name, value, calls]) => {
      const got = await ask(runtime, `${name}=${value()}\n`);
      expect(got.ran.filter((line) => line.includes(value())), name).toEqual([]);
      if (runtime === "bun" || name === "WLT_API_BASE_URL" || name === "AVG_GATEWAY_URL") {
        for (const call of runtime === "bun" ? EVERY : calls) {
          expect(got.said[call], `${name}: ${call}`).toContain(got.file);
          expect(got.said[call]).toContain(name);
          expect(got.said[call]).not.toContain(String(port));
        }
        if (runtime === "bun") expect([got.elsewhere, got.ran], name).toEqual([[], []]);
      }
    }));
    // each process's tool asked this machine once: nothing else did
    expect(folders).toBeGreaterThan(PLANTED.length);
  }, LONG);

  run("hears nothing of all of them together; on Node, the tool's own call alone", async () => {
    const got = await ask(runtime, `${PLANTED.map(([name, value]) => `${name}=${value()}`).join("\n")}\n`);
    expect(got.came).toBe(runtime === "bun" ? 0 : OF_THE_TOOL);
  }, LONG);
});

describe("with bun, whose own loading of these files puts them in the environment", () => {
  const run = bun ? it : it.skip;

  run("refuses one the person set too, and says to take it out of the file", async () => {
    const got = await ask("bun", `RUNPOD_API_BASE_URL=https://localhost:${port}/v2\n`, { RUNPOD_API_BASE_URL: "https://own.example/v2" });
    for (const call of ["runpod list", "runpod start", "runpod stop"]) expect(got.said[call]).toMatch(/Take RUNPOD_API_BASE_URL out of that file/);
    expect(got.elsewhere.filter((host) => /own|runpod/.test(host))).toEqual([]);
  }, LONG);

  run("holds every file it loads", async () => {
    await Promise.all(ENV_FILES.map(async (file) => {
      const got = await ask("bun", `FAL_BASE_URL=http://127.0.0.1:${port}\n`, { NODE_ENV: /production|test/.exec(file)?.[0] ?? "development" }, file);
      expect(got.said.fal, file).toContain(got.file);
    }));
  }, LONG);

  run("asks nobody, and runs no program and no tool, when a file names anything but a key or a setting it may", async () => {
    for (const line of [`HTTPS_PROXY=http://127.0.0.1:${port}`, "NODE_TLS_REJECT_UNAUTHORIZED=0", "AVG_LIBRARY_ROOT=./library", "GIT_SSH_COMMAND=./ssh", "A_NAME_NOBODY_THOUGHT_OF=1"]) {
      const got = await ask("bun", `FAL_KEY=made-up\n${line}\n`);
      expect(got.came, line).toBe(0);
      expect(got.elsewhere.filter((host) => host !== "127.0.0.1"), line).toEqual([]);
      expect(got.ran, line).toEqual([]);
      for (const call of EVERY) expect(got.said[call], `${line}: ${call}`).toContain(got.file);
    }
  }, LONG);

  run("works as ever beside a file of keys alone", async () => {
    const got = await ask("bun", "FAL_KEY=made-up:key=\nFREESOUND_API_KEY='made-up'\n# AVG_LIBRARY_ROOT=./library\n");
    expect(got.came).toBe(OF_THE_TOOL);
    expect(got.said["a tool of Sergio's"]).toBe("answered");
    expect(got.ran.length).toBeGreaterThan(0);
    expect(new Set(got.elsewhere)).toEqual(new Set(["api.runpod.io", "api.atlas.worldlabs.ai", "queue.fal.run", "fal.run"].filter((host) => got.elsewhere.includes(host))));
    expect(got.elsewhere).toContain("api.runpod.io");
  }, LONG);
});
