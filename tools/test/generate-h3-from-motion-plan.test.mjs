// The clip a provider made is downloaded only from where it may be (ADR-0101).
// fal is answered for in the script's own process; nothing is asked of it.

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

const SCRIPT = resolve(import.meta.dirname, "../generate-h3-from-motion-plan.mjs");

test("a clip at an address that is not public is not downloaded, and nothing is written for it", async () => {
  const dir = mkdtempSync(join(tmpdir(), "motion-plan-"));
  let asked = 0;
  const server = createServer((_, res) => { asked++; res.end("a clip"); });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  try {
    mkdirSync(join(dir, "artifacts"));
    for (const name of ["first.png", "last.png"]) writeFileSync(join(dir, name), name);
    writeFileSync(join(dir, "artifacts", "motion-plan.json"), JSON.stringify({
      shots: [{ id: "s1", firstFramePath: "first.png", lastFramePath: "last.png", prompt: "a street", durationSeconds: 5, resolution: "768P", seed: 1 }],
    }));
    const clip = `http://127.0.0.1:${server.address().port}/clip.mp4`;
    writeFileSync(join(dir, "fal.mjs"), `
      const real = globalThis.fetch;
      globalThis.fetch = async (url, init) => !String(url).startsWith("https://queue.fal.run/") ? real(url, init)
        : Response.json(init.method === "POST" ? { request_id: "req-1" } : { status: "COMPLETED", result: { video: { url: ${JSON.stringify(clip)}, content_type: "video/mp4" } } });
    `);
    const child = spawn(process.execPath, ["--import", pathToFileURL(join(dir, "fal.mjs")).href, SCRIPT, dir], { env: { ...process.env, FAL_KEY: "a-key-for-tests" } });
    let said = "";
    child.stderr.on("data", (chunk) => { said += chunk; });
    child.stdout.resume();
    assert.notEqual(await new Promise((done) => child.on("close", done)), 0);
    assert.match(said, /127\.0\.0\.1 is not asked over https/);
    assert.equal(asked, 0);
    assert.equal(existsSync(join(dir, "assets", "video", "s1.mp4")), false);
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
