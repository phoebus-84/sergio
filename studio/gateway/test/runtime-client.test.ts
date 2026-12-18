import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RuntimeClient, runtimeRefusal } from "../src/runtime/client.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe("RuntimeClient", () => {
  it("passes an explicitly resolved pipeline to snapshot resolution", async () => {
    const root = await mkdtemp(join(tmpdir(), "gateway-runtime-client-"));
    roots.push(root);
    const cliPath = join(root, "fake-vpr.mjs");
    await writeFile(cliPath, "process.stdout.write(JSON.stringify({args: process.argv.slice(2)}));\n", "utf-8");
    const client = new RuntimeClient({ cliPath, libraryRoot: root });

    const result = await client.resolve({ channel: "wordless-comedy", series: "give-me-time", episode: "the-run-up" }, "wordless-rigged-short");

    expect(result.ok).toBe(true);
    // --library is passed explicitly: the CLI requires it and does not read
    // AVG_LIBRARY_ROOT.
    expect(result.data?.args).toEqual([
      "resolve",
      "wordless-comedy/give-me-time/the-run-up",
      "--pipeline",
      "wordless-rigged-short",
      "--library",
      root,
      "--json",
    ]);
  });
  it("is reachable when the doctor answered, even with findings about the library", async () => {
    // The doctor exits 1 when the library has an error. That is the library's
    // state: the runtime ran and answered, and health must not call it down.
    const root = await mkdtemp(join(tmpdir(), "gateway-runtime-client-"));
    roots.push(root);
    const cliPath = join(root, "fake-vpr.mjs");
    const report = { ok: false, findings: [{ code: "E_MISSING_REQUIRED" }, { code: "E_MISSING_REQUIRED" }, { code: "W_MISSING_CONTRACT" }] };
    await writeFile(cliPath, `process.stdout.write(${JSON.stringify(JSON.stringify(report))}); process.exitCode = 1;\n`, "utf-8");

    expect(await new RuntimeClient({ cliPath, libraryRoot: root }).health()).toEqual({ reachable: true, library: { errors: 2, warnings: 1 } });
  });

  it("is not reachable when the command fails without a report", async () => {
    const root = await mkdtemp(join(tmpdir(), "gateway-runtime-client-"));
    roots.push(root);
    const cliPath = join(root, "fake-vpr.mjs");
    await writeFile(cliPath, "process.stderr.write('cannot start'); process.exitCode = 1;\n", "utf-8");

    const health = await new RuntimeClient({ cliPath, libraryRoot: root }).health();
    expect(health.reachable).toBe(false);
    expect(health.error).toBe("cannot start");
  });

  // A failure of the runtime was answered 503 RUNTIME_UNREACHABLE, said
  // retryable, whatever it was: a pipeline that does not exist was "try
  // again". The runtime that ran and refused is told apart from one that
  // could not be reached.
  describe("a failure, as the gateway answers it", () => {
    async function failing(script: string, timeoutMs?: number) {
      const root = await mkdtemp(join(tmpdir(), "gateway-runtime-client-"));
      roots.push(root);
      const cliPath = join(root, "fake-vpr.mjs");
      await writeFile(cliPath, script.replaceAll("ROOT", root), "utf-8");
      const client = new RuntimeClient({ cliPath, libraryRoot: root, ...(timeoutMs ? { defaultTimeoutMs: timeoutMs } : {}) });
      return { root, result: await client.resolve({ channel: "c", series: "s", episode: "e" }) };
    }

    it("a runtime that ran and refused is 422 RUNTIME_REFUSED, not retryable, in its own words without the library's place", async () => {
      const { root, result } = await failing(
        `process.stdout.write(JSON.stringify({ error: "Resolve failed: Pipeline not found: no-such (looked in ROOT/c/pipelines)" })); process.exitCode = 2;\n`,
      );
      const refusal = runtimeRefusal(result, root);
      expect(refusal.statusCode).toBe(422);
      const body = refusal.toJSON();
      expect(body).toMatchObject({ error: "RUNTIME_REFUSED", message: "Resolve failed: Pipeline not found: no-such (looked in c/pipelines)", details: { exitCode: 2 } });
      expect(body).not.toHaveProperty("retryable");
      expect(JSON.stringify(body)).not.toContain(root);
    });

    it("a runtime that ran and said nothing it was asked is refused with its exit code", async () => {
      const { root, result } = await failing("process.exitCode = 3;\n");
      const body = runtimeRefusal(result, root).toJSON();
      expect(body).toMatchObject({ error: "RUNTIME_REFUSED", message: "The runtime refused (exit code 3).", details: { exitCode: 3 } });
    });

    it("a runtime that did not answer in time is 503 RUNTIME_TIMEOUT, retryable", async () => {
      const { root, result } = await failing("setTimeout(() => {}, 10_000);\n", 300);
      const refusal = runtimeRefusal(result, root);
      expect([refusal.statusCode, refusal.toJSON().error, refusal.toJSON().retryable]).toEqual([503, "RUNTIME_TIMEOUT", true]);
    });

    it("a runtime that died before it answered is 503 RUNTIME_UNREACHABLE, retryable", async () => {
      const { root, result } = await failing("process.kill(process.pid, 'SIGKILL');\n");
      const refusal = runtimeRefusal(result, root);
      expect([refusal.statusCode, refusal.toJSON().error, refusal.toJSON().retryable]).toEqual([503, "RUNTIME_UNREACHABLE", true]);
    });
  });
});
