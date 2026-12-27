import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer, type Server } from "node:http";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { specEpisode } from "@studio/episode/testing";

// Loaded here, not in the first test, whose time it would take.
beforeAll(async () => { await import("../src/capability-tools.js"); }, 60_000);

/**
 * pva_align_take (avg-8hs.2): Pi measures a take's word timing. The voice
 * worker is a local fake answering POST /align; @studio/episode tests the
 * alignment itself, ElevenLabs and the spend ledger.
 */

const REF = { channel: "sample", series: "poetry", episode: "morning" };
let root: string;
let worker: Server;
const saved: Record<string, string | undefined> = {};
const dir = () => join(root, REF.channel, "series", REF.series, "episodes", REF.episode);

function audio(path: string, _take: string, seconds: number): void {
  execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", `sine=frequency=300:duration=${seconds}`, "-ac", "1", path]);
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), "pva-align-"));
  specEpisode(dir(), REF, { audio });
  worker = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      const tokens = String(JSON.parse(raw).text).split(/\s+/);
      const step = 2.6 / tokens.length;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ words: tokens.map((text, i) => ({ text, start: i * step, end: (i + 1) * step })), model: "mlx-community/Qwen3-ForcedAligner-0.6B-8bit", language: "English" }));
    });
  });
  await new Promise<void>((resolve) => worker.listen(0, "127.0.0.1", resolve));
  for (const name of ["AVG_LIBRARY_ROOT", "AVG_TTS_WORKER_URL", "ELEVENLABS_API_KEY"]) saved[name] = process.env[name];
  process.env.AVG_LIBRARY_ROOT = root;
  process.env.AVG_TTS_WORKER_URL = `http://127.0.0.1:${(worker.address() as { port: number }).port}`;
  delete process.env.ELEVENLABS_API_KEY;
});

afterEach(async () => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  worker.closeAllConnections();
  await new Promise<void>((resolve) => worker.close(() => resolve()));
  rmSync(root, { recursive: true, force: true });
});

async function tool(params: Record<string, unknown>) {
  const { registerCapabilityTools } = await import("../src/capability-tools.js");
  const tools = new Map<string, { execute: (...a: unknown[]) => Promise<any> }>();
  registerCapabilityTools({ registerTool: (t: { name: string }) => tools.set(t.name, t as never) } as never);
  return tools.get("pva_align_take")!.execute("call-1", { ...REF, ...params }, undefined, undefined, undefined);
}

describe("pva_align_take", () => {
  it("aligns a take with the local aligner and says where the timing went", async () => {
    const result = await tool({ take: "light", language: "en" });
    expect(result.isError).toBeFalsy();
    expect(result.content[0].text).toMatch(/^✅ light: 6 words, qwen-local \(mlx-community\/Qwen3-ForcedAligner-0\.6B-8bit\) → artifacts\/timing\/light\.json/);
    const timing = JSON.parse(readFileSync(join(dir(), "artifacts/timing/light.json"), "utf-8"));
    expect(timing.alignment.provider).toBe("qwen-local");
  });

  it("replies with the error's code", async () => {
    const result = await tool({ take: "light" });
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/^❌ no-language: take "light" has no language/);
    expect(result.details.code).toBe("no-language");
  });

  it("never reaches ElevenLabs without its key", async () => {
    const result = await tool({ take: "light", language: "en", provider: "elevenlabs" });
    expect(result.content[0].text).toMatch(/^❌ no-key: ElevenLabs needs its API key \(ELEVENLABS_API_KEY\)/);
  });

  it("says when only what the file's header declares of its sound was sent and paid", async () => {
    const list = join(dir(), "artifacts/narration/takes.json");
    const doc = JSON.parse(readFileSync(list, "utf-8"));
    const take = doc.takes.find((t: { id: string }) => t.id === "light");
    mkdirSync(join(dir(), "artifacts/narration"), { recursive: true });
    const file = join(dir(), "artifacts/narration/half.wav");
    audio(file, "light", 6);
    const bytes = readFileSync(file);
    bytes.writeUInt32LE(bytes.readUInt32LE(28) * 3, bytes.indexOf("data") + 4);
    writeFileSync(file, bytes);
    take.audio = { ...take.audio, path: "artifacts/narration/half.wav", hash: `sha256:${createHash("sha256").update(bytes).digest("hex")}`, durationSeconds: 3 };
    writeFileSync(list, JSON.stringify(doc));
    process.env.ELEVENLABS_API_KEY = "sk_test";
    const words = String(take.text).split(/\s+/).map((text, i) => ({ text, start: i * 0.4, end: (i + 1) * 0.4 }));
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ words }), { status: 200, headers: { "content-type": "application/json" } }));
    try {
      const result = await tool({ take: "light", language: "en", provider: "elevenlabs" });
      expect(result.isError, result.content[0].text).toBeFalsy();
      expect(result.content[0].text).toMatch(/⚠️ the sound was cut to what it declares: the file's header says 3\.0 s/);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
