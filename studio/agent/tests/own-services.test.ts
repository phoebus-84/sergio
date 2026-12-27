/**
 * No test asks a developer's own gateway or voice worker (#413): what it says
 * is the same whatever runs on the machine, and nothing of a real studio is
 * asked. Those are where the engine looks by default, so a test names an
 * address of its own (fixtures/nobody.ts is one).
 */
import { readdirSync, readFileSync } from "node:fs";
import { connect, createServer, type AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { expect, it } from "vitest";
import { DEFAULT_GATEWAY_URL, DEFAULT_TTS_WORKER_URL } from "../src/config.js";
import { askedOfDefaults, DEFAULT_PORTS } from "./setup/own-services.js";

const here = fileURLToPath(new URL(".", import.meta.url));
const ports = [DEFAULT_TTS_WORKER_URL, DEFAULT_GATEWAY_URL].map((address) => Number(new URL(address).port));

it("the ports held are the engine's defaults", () => {
  expect([...DEFAULT_PORTS]).toEqual(ports);
});

it("no test file names a default port: one that means the default imports it from src/config.ts", () => {
  const named = new RegExp(`(?<!\\d)(?:${ports.join("|")})(?!\\d)`);
  const files = (readdirSync(here, { recursive: true }) as string[]).filter((file) => /\.(ts|mjs|js|json)$/.test(file)).map((file) => file.split("\\").join("/"));
  expect(files.length).toBeGreaterThan(100);
  // The hold itself is the one place.
  expect(files.filter((file) => named.test(readFileSync(join(here, file), "utf-8")))).toEqual(["setup/own-services.ts"]);
});

it("a test that asks a default port is not connected, whatever is there, and is told of; one that asks its own is", async () => {
  for (const address of [DEFAULT_GATEWAY_URL, DEFAULT_TTS_WORKER_URL]) {
    await expect(fetch(`${address}/health`)).rejects.toMatchObject({ cause: { message: expect.stringMatching(/^a test asked port \d+, where a developer's own service may be$/) } });
    const socket = connect(Number(new URL(address).port), "127.0.0.1");
    expect((await new Promise<Error>((done) => socket.once("error", done))).message).toMatch(/^a test asked port/);
  }
  // Taken here, or this test itself would fail for them.
  expect([...new Set(askedOfDefaults())].sort()).toEqual([...ports].sort());

  const server = createServer((socket) => socket.end("own"));
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  try {
    const socket = connect((server.address() as AddressInfo).port, "127.0.0.1");
    expect(String(await new Promise((done) => socket.once("data", done)))).toBe("own");
    expect(askedOfDefaults()).toEqual([]);
  } finally {
    server.close();
  }
});

// Passes only when the test fails, and nothing in it does: what fails it is the hold, once it is over.
it.fails("a test that asked a default port fails, though it took the refusal without a word", async () => {
  await fetch(`${DEFAULT_GATEWAY_URL}/health`).catch(() => undefined);
});
