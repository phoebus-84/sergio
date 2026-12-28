// ---------------------------------------------------------------------------
// pva_synthesize_speech provider "qwen" on a rented GPU (ADR-0060 phase 2b)
// ---------------------------------------------------------------------------
// Against @av/machines' fake RunPod, and a fake SSH that plays the machine:
// the install script is captured, the speech runner's request read from its
// stdin and answered with made-up WAVs, each fetched back with `cat`. Many
// lines on one machine, takes and receipts as today's, the budget entry, the
// machine deleted on failure, consent for a clone, and which provider runs
// where. No real cloud, no GPU. Machine names are made up.
// ---------------------------------------------------------------------------

import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TunnelPool, type Exec, type SignalSource } from "@av/machines";
import { fakeRunPod, noSleep, RUNPOD_KEY } from "@av/machines/testing/cloud-fakes";
import { readBudget } from "@studio/contracts/src/budget.mjs";
import { episodePath, seriesPath } from "@studio/contracts/src/layout.mjs";
import { setMachineDeps } from "../src/machines.js";

// Loaded here, not in the first test, whose time it would take.
beforeAll(async () => { await import("../src/capability-tools.js"); }, 60_000);

const REF = { channel: "chan", series: "ser", episode: "ep1" };
const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

let root: string;
let dir: string;
let clock: number;
let rp: ReturnType<typeof fakeRunPod>;
let scripts: string[];
let requests: { out: string; repos: Record<string, string>; jobs: Record<string, any>[] }[];
let runnerFails: boolean;
let installFails: boolean;
const files = new Map<string, Buffer>();
const saved: Record<string, string | undefined> = {};

const MACHINES = {
  machines: {
    "cloud-gpu": { provision: { provider: "runpod", gpuTypes: ["GPU-A"], image: "runpod/pytorch:1.0.2", diskGb: 40, maxPerHour: 1 }, roles: { "heavy-gpu": {} } },
    "cloud-cpu": { provision: { provider: "runpod", gpuTypes: ["GPU-A"], image: "runpod/pytorch:1.0.2", diskGb: 40, maxPerHour: 1 }, roles: {} },
    "gpu-box": { ssh: "gpu-box", roles: { comfyui: { url: "http://comfy.test:8188" } } },
  },
};

const narration = (f: string) => join(dir, "artifacts", "narration", f);
const posts = () => rp.requests.filter((r) => r.method === "POST" && r.path === "/pods");
const deletes = () => rp.requests.filter((r) => r.method === "DELETE");
const leaseFiles = () => {
  const d = join(root, ".render", "leases");
  return existsSync(d) ? readdirSync(d).filter((f) => f.endsWith(".json")) : [];
};

async function speak(params: Record<string, unknown>): Promise<{ text: string; details: any; error: boolean }> {
  const { registerCapabilityTools } = await import("../src/capability-tools.js");
  const map = new Map<string, { execute: (...a: unknown[]) => Promise<any> }>();
  registerCapabilityTools({ registerTool: (t: { name: string }) => map.set(t.name, t as never) } as never);
  const r = await map.get("pva_synthesize_speech")!.execute("call-1", { ...REF, ...params }, undefined, undefined, undefined);
  return { text: r.content[0].text, details: r.details, error: Boolean(r.isError) };
}

let failFetch = "";

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pva-qwen-rented-"));
  dir = episodePath(root, REF.channel, REF.series, REF.episode);
  mkdirSync(join(dir, "assets", "audio"), { recursive: true });
  for (const name of ["AVG_LIBRARY_ROOT", "AVG_MACHINES"]) saved[name] = process.env[name];
  process.env.AVG_LIBRARY_ROOT = root;
  delete process.env.AVG_MACHINES;
  mkdirSync(join(root, ".render"), { recursive: true });
  writeFileSync(join(root, ".render", "machines.json"), JSON.stringify(MACHINES));
  clock = Date.parse("2026-11-30T10:00:00Z");
  rp = fakeRunPod();
  rp.stock.set("GPU-A", { cost: 0.24, dc: "EU-RO-1" });
  scripts = [];
  requests = [];
  runnerFails = false;
  installFails = false;
  failFetch = "";
  files.clear();

  const read = async (stdin: unknown) => {
    let text = "";
    for await (const chunk of (typeof stdin === "string" ? [Buffer.from(stdin)] : (stdin ?? [])) as AsyncIterable<Buffer>) text += chunk.toString("utf-8");
    return text;
  };
  // The machine over SSH: install (2 min), speak (1 s of GPU per line), hand each WAV back.
  const exec: Exec = async (_destination, command, input = {}) => {
    if (command === "bash -s") {
      scripts.push(await read(input.stdin));
      clock += 120_000;
      if (installFails) return { code: 1, stdout: "", stderr: "[qwen-tts +80s] WEIGHTS FAILED: Qwen/Qwen3-TTS-12Hz-1.7B-Base@x" };
      return { code: 0, stdout: "", stderr: "" };
    }
    if (command.endsWith("qwen_tts_batch.py")) {
      const request = JSON.parse(await read(input.stdin));
      requests.push(request);
      if (runnerFails) return { code: 1, stdout: "", stderr: "SystemExit: speaker 'nobody' is not supported" };
      const made = request.jobs.map((j: Record<string, any>) => {
        const wav = Buffer.from(`RIFF ${j.mode} ${j.speaker ?? "clone"} ${j.text}`);
        files.set(`${request.out}/${j.name}.wav`, wav);
        clock += 1000;
        return { name: j.name, mode: j.mode, seed: j.seed ?? 7, sha256: sha(wav), seconds: 2.5, sampleRate: 24000, batch: request.jobs.length, batchSeconds: 4.2, rtf: 0.7 };
      });
      const models = Object.fromEntries(Object.entries(request.repos).map(([m, r]) => [m, { repo: (r as string).split("@")[0], revision: (r as string).split("@")[1] }]));
      return { code: 0, stdout: `noise\nRESULTS ${JSON.stringify({ gpu: "Rented GPU", torch: "2.8.0", models, files: made })}\n`, stderr: "" };
    }
    const cat = /^cat (\S+)$/.exec(command);
    if (cat) {
      if (failFetch && cat[1]!.endsWith(`/${failFetch}.wav`)) { input.stdout!.end(); return { code: 1, stdout: "", stderr: "connection lost" }; }
      const bytes = files.get(cat[1]!);
      if (!bytes) return { code: 1, stdout: "", stderr: "no such file" };
      input.stdout!.end(bytes);
      return { code: 0, stdout: "", stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  setMachineDeps({
    exec,
    pool: new TunnelPool(),
    rent: {
      deps: { fetch: rp.fetch, env: { Runpod_Api_Key: RUNPOD_KEY }, sleep: noSleep },
      publicKey: "ssh-ed25519 AAAA test", ssh: () => exec, sshIntervalMs: 0, now: () => clock,
      signals: new EventEmitter() as EventEmitter & SignalSource,
    },
  });
});

afterEach(() => {
  setMachineDeps();
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

/** A WAV of silence, `seconds` long: 8 kHz, 16 bit, mono. */
const wavOf = (seconds: number) => {
  const data = Buffer.alloc(Math.round(seconds * 8000) * 2);
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + data.length, 4); head.write("WAVEfmt ", 8); head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(8000, 24); head.writeUInt32LE(16000, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write("data", 36); head.writeUInt32LE(data.length, 40);
  return Buffer.concat([head, data]);
};

/** A clone's line, with its recording and the consent to it in the episode. */
const cloneOf = (sceneId: string, recording: Buffer) => {
  const path = `assets/audio/${sceneId}`;
  writeFileSync(join(dir, `${path}.wav`), recording);
  writeFileSync(join(dir, `${path}.consent.json`), JSON.stringify({
    confirmed: true, source: "self_recorded", statement: "I agree that my voice is cloned for this film.", license_or_terms: "family",
    recorded_at: "2026-11-01T10:00:00Z", reference_audio_sha256: sha(recording),
  }));
  return { sceneId, text: "Vieni, che è pronto.", referenceAudioPath: `${path}.wav`, referenceText: "Ciao, sono la nonna.", voiceConsentPath: `${path}.consent.json`, language: "italian" };
};

const LINES = [
  { sceneId: "n1", text: "C'era una volta un faro sulla scogliera.", voice: "serena", language: "italian" },
  { sceneId: "n2", text: "Il guardiano accendeva la lampada ogni sera.", voice: "Ryan", language: "italian", instruct: "calmo" },
  { sceneId: "n3", text: "E il mare, sotto, ascoltava.", voice: "serena", language: "italian", seed: 11 },
];

describe("what a rented machine said is paid for", () => {
  const asARun = async (lines: unknown[]) => {
    const { registerCapabilityTools } = await import("../src/capability-tools.js");
    const { stepPerCall } = await import("../src/run-context.js");
    const map = new Map<string, { execute: (...a: unknown[]) => Promise<any> }>();
    registerCapabilityTools(stepPerCall({ registerTool: (t: { name: string }) => map.set(t.name, t as never) }) as never);
    return map.get("pva_synthesize_speech")!.execute("call-1", { ...REF, provider: "qwen", machine: "cloud-gpu", approvedUsd: 5, lines }, undefined, undefined, undefined)
      .then((r: any) => ({ failed: Boolean(r.isError), said: r.content.map((part: { text: string }) => part.text).join("\n") as string }), (error: Error) => ({ failed: true, said: error.message }));
  };

  it("no machine starts where the unit cannot be worked in", async () => {
    mkdirSync(join(root, "outside"));
    symlinkSync(join(root, "outside"), join(dir, ".making"));
    expect(await asARun(LINES)).toMatchObject({ failed: true, said: expect.stringMatching(/not a folder of its own/) });
    expect(posts()).toHaveLength(0);
    expect((await readBudget(dir)).rentedMachines).toEqual([]);
  });

  it("the lines that came are kept when the next does not: the machine that said them is gone", async () => {
    failFetch = "n3";
    const failed = await asARun(LINES);
    expect(failed.failed).toBe(true);
    for (const name of ["n1", "n2"]) {
      const at = new RegExp(`${name}\\.wav, made for speech ${name}, is kept at (\\S+?)(;|$)`).exec(failed.said)?.[1];
      expect(at, failed.said).toBeTruthy();
      expect(readFileSync(at!, "utf-8")).toMatch(/^RIFF/);
    }
    expect(existsSync(narration("n1.wav"))).toBe(false);
    expect(deletes()).toHaveLength(1);
  });
});

describe("many lines of Qwen speech on one rented machine", () => {
  it("speaks every line in one machine run, writes takes and receipts as today's, records the cost and deletes the machine", async () => {
    const r = await speak({ provider: "qwen", machine: "cloud-gpu", approvedUsd: 5, lines: LINES });
    expect(r.error, r.text).toBe(false);
    expect(r.text).toMatch(/^✅ 3 take\(s\), 7\.5 s of speech, Qwen3-TTS on the rented cloud-gpu \(runpod GPU-A, Rented GPU, \$0\.24\/h\)/);
    expect(posts()).toHaveLength(1);
    expect(deletes()).toHaveLength(1);
    expect(leaseFiles()).toEqual([]);
    // Installed once: qwen-tts at packages/voice's pin, only the CustomVoice checkpoint (no clone in the batch), the runner beside.
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toContain("'qwen-tts==0.1.1'");
    expect(scripts[0]).toContain("Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice@0c0e3051f131929182e2c023b9537f8b1c68adfe");
    expect(scripts[0]).not.toContain("1.7B-Base");
    expect(scripts[0]).toContain("generate_custom_voice");
    // One request with every line, speakers lowercased.
    expect(requests).toHaveLength(1);
    expect(requests[0]!.jobs.map((j) => [j.name, j.speaker, j.language])).toEqual([["n1", "serena", "italian"], ["n2", "ryan", "italian"], ["n3", "serena", "italian"]]);
    expect(requests[0]!.jobs[1]).toMatchObject({ instruct: "calmo" });
    // Takes where the local worker puts them, each with its receipt.
    for (const l of LINES) {
      const wav = readFileSync(narration(`${l.sceneId}.wav`));
      const receipt = JSON.parse(readFileSync(narration(`${l.sceneId}.synthesis.json`), "utf-8"));
      expect(receipt.binding).toEqual({
        role: "speech-from-text", rule: "call", from: "provider", provider: "local", model: `local:${receipt.model.repository}`, revision: receipt.model.revision, declared: true, where: ["rented"],
      });
      expect(receipt).toMatchObject({
        provider: "qwen", method: "custom-voice", text: l.text, wav: `artifacts/narration/${l.sceneId}.wav`, wavSha256: sha(wav), durationSeconds: 2.5,
        model: { repository: "Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice", revision: "0c0e3051f131929182e2c023b9537f8b1c68adfe", size: "1.7B" },
        rented: { machine: "cloud-gpu", provider: "runpod", type: "GPU-A", lease: "pod1", pricePerHour: 0.24, ledger: "chan/ser/ep1" },
        cost: { amount: null, currency: "USD" },
      });
    }
    expect(existsSync(narration("n1.wav.part"))).toBe(false);
    // The cost in the unit's ledger, under the TTS job type; the estimate came from the shipped executor estimates.
    const budget = await readBudget(dir);
    expect(budget.rentedMachines).toHaveLength(1);
    expect(budget.rentedMachines[0]).toMatchObject({ status: "settled", detail: { kind: "rented-machine", machine: "cloud-gpu", job: "qwen-tts-audio-second", unit: "chan/ser/ep1", ok: true } });
    expect(budget.spentMicros).toBeGreaterThan(0);
    expect(r.details.estimate).toMatchObject({ job: "qwen-tts-audio-second", startSeconds: 180, basis: "assumed" });
  });

  it("clones a voice only with its reference, its words and the operator's consent bound to the reference", async () => {
    const ref = wavOf(5);
    writeFileSync(join(dir, "assets", "audio", "nonna.wav"), ref);
    const clone = { sceneId: "c1", text: "Vieni, che è pronto.", referenceAudioPath: "assets/audio/nonna.wav", referenceText: "Ciao, sono la nonna.", language: "italian" };
    const noConsent = await speak({ provider: "qwen", machine: "cloud-gpu", approvedUsd: 5, lines: [clone] });
    expect(noConsent.error).toBe(true);
    expect(noConsent.text).toMatch(/line 1 \(c1\): a clone needs voiceConsentPath/);
    expect(posts()).toHaveLength(0);

    writeFileSync(join(dir, "assets", "audio", "nonna.consent.json"), JSON.stringify({
      confirmed: true, source: "self_recorded", statement: "I agree that my voice is cloned for this film.", license_or_terms: "family",
      recorded_at: "2026-11-01T10:00:00Z", reference_audio_sha256: sha(ref),
    }));
    const r = await speak({ provider: "qwen", machine: "cloud-gpu", approvedUsd: 5, lines: [{ ...clone, voiceConsentPath: "assets/audio/nonna.consent.json" }, LINES[0]] });
    expect(r.error, r.text).toBe(false);
    expect(scripts[0]).toContain("1.7B-Base@");
    expect(scripts[0]).toContain("1.7B-CustomVoice@");
    expect(requests[0]!.jobs[0]).toMatchObject({ mode: "clone", ref_text: "Ciao, sono la nonna.", ref_audio_b64: ref.toString("base64") });
    const receipt = JSON.parse(readFileSync(narration("c1.synthesis.json"), "utf-8"));
    expect(receipt.binding).toMatchObject({ role: "speech-like-a-transcribed-sample", model: `local:${receipt.model.repository}`, declared: true, where: ["rented"] });
    expect(receipt).toMatchObject({ method: "voice-clone", reference: { path: "assets/audio/nonna.wav", sha256: sha(ref) }, consent: { source: "self_recorded", referenceAudioSha256: sha(ref) } });
  });

  it("refuses before anything is rented a recording too short, too long or that is none, and a text too long, as the worker on this machine does (#326)", async () => {
    const lines = [
      cloneOf("short", wavOf(2)), cloneOf("long", wavOf(240)), cloneOf("none", Buffer.from("RIFF a reference")),
      { ...cloneOf("words", wavOf(5)), referenceText: "a".repeat(2001) }, { ...cloneOf("said", wavOf(5)), text: "a".repeat(5001) },
      { sceneId: "own", text: "a".repeat(5001), voice: "serena" },
    ];
    const refused = await speak({ provider: "qwen", machine: "cloud-gpu", approvedUsd: 5, lines });
    expect(refused.error).toBe(true);
    expect(refused.text).toMatch(/the batch was not started: line 1 \(short\): assets\/audio\/short\.wav lasts 2\.0 s: a voice is cloned from a recording of 3 to 30 s; line 2 \(long\): assets\/audio\/long\.wav lasts 240\.0 s: a voice/);
    expect(refused.text).toMatch(/line 3 \(none\): assets\/audio\/none\.wav cannot be measured, so nothing is rented for it: /);
    expect(refused.text).toMatch(/line 4 \(words\): referenceText is 2001 characters long; at most 2000; line 5 \(said\): text is 5001 characters long; at most 5000; line 6 \(own\): text is 5001 characters long; at most 5000/);
    expect(refused.text).not.toContain(root);
    // Nobody was asked for a machine, and nothing is held or owed.
    expect(rp.requests).toEqual([]);
    expect(scripts).toEqual([]);
    expect(leaseFiles()).toEqual([]);
    expect((await readBudget(dir)).rentedMachines).toEqual([]);
    // At the edges, and by the character and not by its bytes: spoken.
    const edges = await speak({ provider: "qwen", machine: "cloud-gpu", approvedUsd: 5, lines: [cloneOf("three", wavOf(3)), cloneOf("thirty", wavOf(30)), { sceneId: "full", text: "🌊".repeat(5000), voice: "serena" }] });
    expect(edges.error, edges.text).toBe(false);
  });

  it("refuses before anything is rented: a bad line, a machine without a GPU role, the budget", async () => {
    const bad = await speak({ provider: "qwen", machine: "cloud-gpu", approvedUsd: 5, lines: [...LINES, { sceneId: "n1", text: "again", voice: "serena" }, { sceneId: "n9", text: "x", voice: "nobody" }] });
    expect(bad.error).toBe(true);
    expect(bad.text).toMatch(/the batch was not started: line 4 \(n1\): n1 is twice in the batch; line 5 \(n9\): voice must be a Qwen speaker/);
    const noRole = await speak({ provider: "qwen", machine: "cloud-cpu", lines: LINES });
    expect(noRole.text).toMatch(/cloud-cpu has neither the heavy-gpu nor the comfyui role/);
    mkdirSync(seriesPath(root, "chan", "ser"), { recursive: true });
    writeFileSync(join(seriesPath(root, "chan", "ser"), "settings.yaml"), "budget:\n  currency: USD\n  limitMicros: 1000\n");
    const poor = await speak({ provider: "qwen", machine: "cloud-gpu", approvedUsd: 5, lines: LINES });
    expect(poor.text).toMatch(/past its \$0\.001 budget/);
    expect(posts()).toHaveLength(0);
  });

  it("never overwrites narration: refuses before renting when a take exists, and a failed fetch changes nothing", async () => {
    mkdirSync(narration(""), { recursive: true });
    writeFileSync(narration("n2.wav"), "APPROVED");
    const refused = await speak({ provider: "qwen", machine: "cloud-gpu", approvedUsd: 5, lines: LINES });
    expect(refused.error).toBe(true);
    expect(refused.text).toMatch(/artifacts\/narration already has n2\.wav; narration is never overwritten/);
    expect(posts()).toHaveLength(0);
    expect(readFileSync(narration("n2.wav"), "utf-8")).toBe("APPROVED");
    // Replacing is explicit; the last line fails to fetch: the first lines are not moved into place, the approved one stays.
    failFetch = "n3";
    const failed = await speak({ provider: "qwen", machine: "cloud-gpu", approvedUsd: 5, lines: LINES, replace: true });
    expect(failed.error).toBe(true);
    expect(failed.text).toMatch(/n3\.wav could not be fetched/);
    expect(readFileSync(narration("n2.wav"), "utf-8")).toBe("APPROVED");
    expect(existsSync(narration("n1.wav"))).toBe(false);
    expect(readdirSync(narration("")).filter((f) => f.includes(".part"))).toEqual([]);
    failFetch = "";
    const ok = await speak({ provider: "qwen", machine: "cloud-gpu", approvedUsd: 5, lines: LINES, replace: true });
    expect(ok.error, ok.text).toBe(false);
    expect(readFileSync(narration("n2.wav"), "utf-8")).toContain("RIFF");
  });

  it("refuses before renting when a take's name or the narration folder leads out of the episode through a link (#280)", async () => {
    const outside = mkdtempSync(join(tmpdir(), "pva-qwen-out-"));
    try {
      mkdirSync(narration(""), { recursive: true });
      symlinkSync(join(outside, "n2.wav"), narration("n2.wav"));
      const refused = await speak({ provider: "qwen", machine: "cloud-gpu", approvedUsd: 5, lines: LINES, replace: true });
      expect(refused.error).toBe(true);
      expect(refused.text).toMatch(/outside|link/i);
      rmSync(narration(""), { recursive: true });
      symlinkSync(outside, narration(""));
      const folder = await speak({ provider: "qwen", machine: "cloud-gpu", approvedUsd: 5, lines: LINES });
      expect(folder.error).toBe(true);
      expect(folder.text).toMatch(/outside|link/i);
      expect(posts()).toHaveLength(0);
      expect(readdirSync(outside)).toEqual([]);
    } finally { rmSync(outside, { recursive: true, force: true }); }
  });

  it("deletes the machine when the install or the runner fails, and records what it cost", async () => {
    installFails = true;
    const r = await speak({ provider: "qwen", machine: "cloud-gpu", approvedUsd: 5, lines: LINES });
    expect(r.error).toBe(true);
    expect(r.text).toMatch(/qwen-tts did not install on cloud-gpu \(exit 1\): \[qwen-tts \+80s\] WEIGHTS FAILED.*cloud-gpu was deleted after 120 s/);
    installFails = false;
    runnerFails = true;
    const r2 = await speak({ provider: "qwen", machine: "cloud-gpu", approvedUsd: 5, lines: LINES });
    expect(r2.text).toMatch(/the speech runner failed on cloud-gpu \(exit 1\): SystemExit: speaker 'nobody'/);
    expect(posts()).toHaveLength(2);
    expect(deletes()).toHaveLength(2);
    expect(leaseFiles()).toEqual([]);
    expect(existsSync(narration("n1.wav"))).toBe(false);
    const budget = await readBudget(dir);
    expect(budget.rentedMachines.map((e: any) => [e.status, e.detail.ok])).toEqual([["settled", false], ["settled", false]]);
  });
});

describe("which speech runs where", () => {
  it("executors.speech sends provider qwen to the rented machine; without one, qwen is the local worker; lines need a rented machine", async () => {
    writeFileSync(join(root, ".render", "executors.json"), JSON.stringify({ executors: { speech: "cloud-gpu" } }));
    // the setting chooses the rented machine, it does not approve it: the estimate and the cap to ask for, nothing started
    const asked = await speak({ provider: "qwen", sceneId: "n1", text: "Una riga sola.", voice: "serena" });
    expect(asked.error, asked.text).toBe(false);
    expect(asked.details).toMatchObject({ started: false, approval: "needed", machine: "cloud-gpu" });
    expect(posts()).toHaveLength(0);
    expect((await speak({ provider: "qwen", sceneId: "n1", text: "Una riga sola.", voice: "serena", approvedUsd: asked.details.cap.usd })).error).toBe(false);
    expect(posts()).toHaveLength(1);
    expect(existsSync(narration("n1.synthesis.json"))).toBe(true);

    writeFileSync(join(root, ".render", "executors.json"), JSON.stringify({ executors: {} }));
    const lines = await speak({ provider: "qwen", lines: LINES });
    expect(lines.text).toMatch(/lines needs a rented machine/);
    const fixed = await speak({ provider: "qwen", machine: "gpu-box", sceneId: "n1", text: "x", voice: "serena" });
    expect(fixed.text).toMatch(/gpu-box is a fixed workstation: provider "qwen" speaks on a rented machine; for its ComfyUI use provider "comfyui-qwen" with machine "gpu-box"/);
    const comfyRented = await speak({ provider: "comfyui-qwen", machine: "cloud-gpu", sceneId: "n1", text: "x", voice: "serena" });
    expect(comfyRented.text).toMatch(/cloud-gpu is rented: speak on it with provider "qwen"/);
    const eleven = await speak({ provider: "elevenlabs", machine: "cloud-gpu", sceneId: "n1", text: "x", voiceId: "v" });
    expect(eleven.text).toMatch(/machine is for provider "qwen" \(a rented machine\) or "comfyui-qwen"/);
    const local = await speak({ lines: LINES });
    expect(local.text).toMatch(/lines is for provider "qwen" on a rented machine/);
    expect(posts()).toHaveLength(1);
  });
});
