// ---------------------------------------------------------------------------
// Remotion renders on a rented machine, in batches (ADR-0060, phase 2b)
// ---------------------------------------------------------------------------
// Against @av/machines' fake AWS CLI (no real cloud), a fake engine
// preparation and a fake shared renderer that writes the video; the episodes
// are real ones on disk and go through renderEpisode as here (timeline,
// output/, report, current.json), its audit faked as compose-video.test.ts
// does. Pinned: one machine start for a batch, several started together when
// the planner says so within the cap, sequential or overlapped, every episode
// its own budget share, the machine always deleted (also on a failure), the
// executor default, the estimate first, and the prepared image built only on
// the operator's word (with a reboot). Machine names are made up.
// ---------------------------------------------------------------------------

import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { TunnelPool, type Exec, type SignalSource } from "@av/machines";
import { fakeAws, noSleep } from "@av/machines/testing/cloud-fakes";
import { remotionRecipe } from "@av/render-worker";
import { isCacheMarked, markCache } from "@studio/contracts/src/cache-mark.mjs";
import { readBudget } from "@studio/contracts/src/budget.mjs";
import { episodePath, seriesPath } from "@studio/contracts/src/layout.mjs";
import { validateProductionAnswer } from "@studio/contracts/src/production-answers.mjs";
import { decideSpec } from "@studio/episode/testing";
import { setMachineDeps } from "../src/machines.js";
import { withFileLocks } from "@studio/contracts/src/file-locks.mjs";
import { planRentedRender, rentedInCall, setRentedRenderDeps, shareEpisodes, type RentedRenderDeps } from "../src/rented-render.js";

// Loaded here, not in the first test, whose time it would take.
beforeAll(async () => { await import("../src/rented-render-tools.js"); await import("../src/capability-tools.js"); }, 60_000);

vi.mock("@av/remotion-composer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@av/remotion-composer")>();
  return { ...actual, auditRender: async () => ({ passed: true, checks: ["decode"], findings: [] }) };
});

const CH = "chan";
const SER = "ser";
const MACHINES = {
  machines: {
    "cloud-render": {
      note: "96 fast cores by the second",
      provision: { provider: "aws", type: "c8a.24xlarge", market: "spot", zones: "auto", image: "auto", region: "us-east-1", user: "ubuntu", securityGroups: ["sg-0abc"], maxPerHour: 2 },
      roles: { remotion: {} },
    },
    "cloud-other": {
      provision: { provider: "aws", type: "c8a.24xlarge", market: "spot", region: "us-east-1", user: "ubuntu", securityGroups: ["sg-0abc"], maxPerHour: 2 },
      roles: { remotion: {} },
    },
    "gpu-box": { ssh: "gpu-box", roles: { remotion: { repo: "~/sergio" } } },
  },
};

let root: string;
let clock: number;
let aws: ReturnType<typeof fakeAws>;
let shell: string[];
let prepared: { image?: { source: string; stale?: boolean }; port?: number; knownHostsFile?: string }[];
let rendered: { key: string; hosts: string[]; assembleOn?: string; engines: string[]; port?: number }[];
let running: number;
let most: number;
let failEpisode: string | null;
let failPrepare: boolean;
/** What happens while an episode is drawn. */
let during: (() => void) | null = null;
const saved: Record<string, string | undefined> = {};

const runs = () => aws.calls.filter((c) => c[2] === "run-instances");
const allGone = () => [...aws.instances.values()].every((i) => i.state === "terminated");
const leases = () => {
  const dir = join(root, ".render", "leases");
  return existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".json")) : [];
};
const ledger = (episode: string) => readBudget(episodePath(root, CH, SER, episode));
const current = (episode: string) => {
  const file = join(episodePath(root, CH, SER, episode), "output", "current.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf-8")) as { renderId: string; path: string } : null;
};

/** A plain episode: its scenes' images and timing, `seconds` long. */
function episode(name: string, seconds: number[] = [2, 3]): void {
  const dir = episodePath(root, CH, SER, name);
  const write = (relative: string, content: string) => {
    mkdirSync(dirname(join(dir, relative)), { recursive: true });
    writeFileSync(join(dir, relative), content);
  };
  seconds.forEach((_, i) => write(`assets/images/s${i + 1}.png`, `picture ${i}`));
  write("artifacts/timing.json", JSON.stringify({ scenes: seconds.map((durationSeconds, i) => ({ sceneId: `s${i + 1}`, durationSeconds })) }));
}

const fakeRenderer: RentedRenderDeps["renderer"] = ((options: Parameters<RentedRenderDeps["renderer"]>[0]) => async (render: { outputPath: string; timeline: { profile: { id: string }; durationInFrames: number; fps: number } }) => {
  running++;
  most = Math.max(most, running);
  const own = options.engines?.["cloud-render"] ?? Object.values(options.engines ?? {})[0];
  rendered.push({ key: options.key, hosts: options.hosts, ...(options.assembleOn ? { assembleOn: options.assembleOn } : {}), engines: Object.keys(options.engines ?? {}), ...(own?.target.port ? { port: own.target.port } : {}) });
  await new Promise((r) => setTimeout(r, 15));
  during?.();
  clock += 60_000;
  running--;
  if (failEpisode && options.key.endsWith(`/${failEpisode}`)) throw Object.assign(new Error("the browser crashed"), { code: "engine-failed" });
  mkdirSync(dirname(render.outputPath), { recursive: true });
  writeFileSync(render.outputPath, "fake mp4");
  return {
    path: render.outputPath, durationSeconds: render.timeline.durationInFrames / render.timeline.fps, sizeBytes: 8, hash: `sha256:${"0".repeat(64)}`, kits: [],
    profile: render.timeline.profile.id, loudness: null,
    engine: { host: options.assembleOn ?? "local", commit: null, sentFiles: 2, sentBytes: 10, assembler: options.assembleOn ?? "local", shares: [], warnings: [] },
  };
}) as never;

const fakePrepare: RentedRenderDeps["prepare"] = async (o) => {
  prepared.push({ ...(o.image ? { image: o.image } : {}), ...(o.target.port ? { port: o.target.port } : {}), ...(o.target.knownHostsFile ? { knownHostsFile: o.target.knownHostsFile } : {}) });
  clock += 30_000;
  if (failPrepare) throw new Error("setup.sh failed: no network");
  return {
    target: o.target, cpus: 96, tuning: { concurrency: 48, browsers: 48, tmpdir: "/dev/shm/sergio-tmp" }, seconds: 30,
    ...(o.image?.source === "recorded" && !o.image.stale ? {} : { installed: "no prepared image: the engine installs at start" }),
    warm: Promise.resolve({ ok: true, seconds: 5 }),
  };
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pva-rented-render-"));
  for (const name of ["AVG_MACHINES", "AVG_LIBRARY_ROOT", "AVG_RENDER_SPEEDS", "AVG_RENDER_HOSTS", "XDG_STATE_HOME"]) saved[name] = process.env[name];
  // a build tags its image with this computer's installation id: the test's own, never the user's
  process.env.XDG_STATE_HOME = join(root, "state");
  delete process.env.AVG_MACHINES;
  delete process.env.AVG_RENDER_SPEEDS;
  delete process.env.AVG_RENDER_HOSTS;
  process.env.AVG_LIBRARY_ROOT = root;
  mkdirSync(join(root, ".render"), { recursive: true });
  writeFileSync(join(root, ".render", "machines.json"), JSON.stringify(MACHINES));
  clock = Date.parse("2026-11-29T10:00:00Z");
  aws = fakeAws();
  aws.spot.set("c8a.24xlarge", { "us-east-1a": 1.22, "us-east-1b": 1.53 });
  shell = [];
  prepared = [];
  rendered = [];
  running = 0;
  most = 0;
  failEpisode = null;
  failPrepare = false;
  during = null;
  const exec: Exec = async (_destination, command) => {
    shell.push(command);
    if (command.includes("nproc")) return { code: 0, stdout: "96\n", stderr: "" };
    if (/engine\.sh version$/.test(command)) {
      return { code: 0, stdout: `${JSON.stringify({ commit: null, synced: null, node: "v24.20.0", ffmpeg: null, bun: "1.2.0", remotion: null, browser: true, mismatches: [] })}\n`, stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
  setMachineDeps({
    exec, pool: new TunnelPool(),
    rent: {
      deps: { run: aws.run, sleep: noSleep }, publicKey: "ssh-ed25519 AAAA test", ssh: () => exec, sshIntervalMs: 0, now: () => clock,
      signals: new EventEmitter() as EventEmitter & SignalSource,
    },
  });
  setRentedRenderDeps({ prepare: fakePrepare, renderer: fakeRenderer });
});

afterEach(() => {
  setMachineDeps();
  setRentedRenderDeps();
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  rmSync(root, { recursive: true, force: true });
});

/** A person sends the episode's spec back. */
const sendBack = (name: string) => {
  const dir = episodePath(root, CH, SER, name);
  writeFileSync(join(dir, "pipeline.yaml"), "pipeline: series-production\n");
  const file = join(dir, "episode-spec.json");
  writeFileSync(file, "{}");
  decideSpec(dir, { channel: CH, series: SER, episode: name }, "rejected", "Shorter.");
  // These episodes are built without a spec: what is held is asked of the decision alone.
  rmSync(file);
};

type ToolResult = { isError?: boolean; content: { text: string }[]; details: Record<string, unknown> };

async function batchTool(params: Record<string, unknown>, signal?: AbortSignal, onUpdate?: () => void): Promise<ToolResult> {
  const { registerRentedRenderTools } = await import("../src/rented-render-tools.js");
  const tools = new Map<string, { execute: (...a: unknown[]) => Promise<ToolResult> }>();
  registerRentedRenderTools({ registerTool: (t: { name: string }) => tools.set(t.name, t as never) } as never);
  // the operator's cap, unless the test says otherwise: a rented machine starts only with one
  return tools.get("pva_compose_videos")!.execute("call-1", { approvedUsd: 20, ...params }, signal, onUpdate, undefined);
}

async function composeTool(params: Record<string, unknown>, signal?: AbortSignal, onUpdate?: () => void): Promise<ToolResult> {
  const { registerCapabilityTools } = await import("../src/capability-tools.js");
  const tools = new Map<string, { execute: (...a: unknown[]) => Promise<ToolResult> }>();
  registerCapabilityTools({ registerTool: (t: { name: string }) => tools.set(t.name, t as never) } as never);
  return tools.get("pva_compose_video")!.execute("call-1", { channel: CH, series: SER, approvedUsd: 20, ...params }, signal, onUpdate, undefined);
}

/** What `sergio machines image` and `build-image` run (rented-admin.ts). */
async function imageAdmin() {
  return import("../src/rented-admin.js");
}

describe("a batch of episodes on one rented machine start", () => {
  it("renders a series' episodes on ONE machine, each to its own output with its own share of the real cost, and deletes it", async () => {
    episode("ep-a");
    episode("ep-b");
    episode("ep-c", [10, 10]);
    const result = await batchTool({ channel: CH, series: SER, machine: "cloud-render" });
    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toMatch(/3 of 3 episode\(s\) rendered on the rented cloud-render/);
    expect(runs()).toHaveLength(1);
    expect(allGone()).toBe(true);
    expect(leases()).toEqual([]);
    // the engine readied once, from the base image (nothing prepared yet), on the machine's own port and known-hosts file
    expect(prepared).toHaveLength(1);
    expect(prepared[0]).toMatchObject({ image: { source: "base" }, port: 22 });
    expect(prepared[0]!.knownHostsFile).toMatch(/\.render[\\/]leases[\\/].*known_hosts$/);
    // each episode rendered as here, one after the other, drawn and assembled on the rented engine
    expect(rendered.map((r) => r.key).sort()).toEqual(["chan/ser/ep-a", "chan/ser/ep-b", "chan/ser/ep-c"]);
    expect(rendered.every((r) => r.hosts.join() === "cloud-render" && r.assembleOn === "cloud-render" && r.engines.join() === "cloud-render" && r.port === 22)).toBe(true);
    expect(most).toBe(1);
    for (const ep of ["ep-a", "ep-b", "ep-c"]) expect(existsSync(join(episodePath(root, CH, SER, ep), "output", current(ep)!.path))).toBe(true);
    // every episode its own budget entry: its share of the one machine by its seconds of video (5, 5, 20 of 30)
    const entries = await Promise.all(["ep-a", "ep-b", "ep-c"].map(async (ep) => (await ledger(ep)).rentedMachines));
    for (const e of entries) expect(e).toHaveLength(1);
    const shares = entries.map((e) => e[0]!.detail as { share: number; batchCost: number; batch: string[]; ok: boolean; job: string });
    expect(shares.map((s) => s.share)).toEqual([1 / 6, 1 / 6, 2 / 3].map((v) => Math.round(v * 1e6) / 1e6));
    expect(shares.every((s) => s.ok && s.batch.length === 3 && s.job === "render-install")).toBe(true);
    const total = shares[0]!.batchCost;
    const spent = (await Promise.all(["ep-a", "ep-b", "ep-c"].map(async (ep) => (await ledger(ep)).spentMicros))).reduce((a, b) => a + b, 0);
    expect(Math.abs(spent - total * 1e6)).toBeLessThanOrEqual(3);
    // 30 s ready + 3 × 60 s of rendering, at the zone's 1.22 $/h
    expect(total).toBeCloseTo((210 * 1.22) / 3600, 6);
  });

  it("renders episodes side by side on the machine when asked (episodesAtOnce), still one start", async () => {
    for (const ep of ["ep-a", "ep-b", "ep-c", "ep-d"]) episode(ep);
    const result = await batchTool({ channel: CH, series: SER, episodes: ["ep-a", "ep-b", "ep-c", "ep-d"], machine: "cloud-render", episodesAtOnce: 2 });
    expect(result.isError).toBeUndefined();
    expect(runs()).toHaveLength(1);
    expect(most).toBe(2);
    expect(allGone()).toBe(true);
  });

  it("splits a long batch over machines started together when the planner says so, within the operator's cap", async () => {
    episode("ep-a", [60, 60]);
    episode("ep-b", [60, 60]);
    episode("ep-c", [5]);
    const result = await batchTool({ channel: CH, series: SER, machine: "cloud-render", maxMachines: 2 });
    expect(result.isError).toBeUndefined();
    expect(runs()).toHaveLength(2);
    expect(allGone()).toBe(true);
    expect(leases()).toEqual([]);
    const machines = (result.details as { machines: { episodes: string[] }[] }).machines;
    expect(machines.map((m) => m.episodes.length).sort()).toEqual([1, 2]);
    // each episode's ledger names only its own machine's batch
    const a = (await ledger("ep-a")).rentedMachines[0]!.detail as { batch?: string[]; share?: number };
    expect(a.batch ?? []).not.toContain("chan/ser/ep-b");
    // the $20 approved for the batch is shared between the machines by their estimates: each its own ceiling, $20 in all
    const caps = new Map<string, number>();
    for (const e of ["ep-a", "ep-b", "ep-c"]) for (const r of (await ledger(e)).rentedMachines) caps.set(String(r.detail.lease), r.detail.approvedUsd as number);
    expect(caps.size).toBe(2);
    expect([...caps.values()].reduce((n, v) => n + v, 0)).toBeCloseTo(20, 6);
  });

  it("never starts a second machine that would barely help, nor more than the cap", () => {
    const ready = (seconds: number[]) => seconds.map((s, i) => ({ ref: { channel: CH, series: SER, episode: `e${i}` }, dir: "", seconds: s }));
    const machines = { file: null, machines: [{ name: "cloud-render", provision: MACHINES.machines["cloud-render"].provision, roles: { remotion: {} } }], prefer: {} } as never;
    expect(planRentedRender(root, machines, "cloud-render", ready([5, 5, 5]), { maxMachines: 4 }).groups).toHaveLength(1);
    expect(planRentedRender(root, machines, "cloud-render", ready([300, 300, 300, 300]), { maxMachines: 2 }).groups).toHaveLength(2);
    expect(planRentedRender(root, machines, "cloud-render", ready([300, 300, 300, 300])).groups).toHaveLength(1);
    expect(shareEpisodes(ready([50, 10, 40, 10]), 2).map((g) => g.reduce((n, e) => n + e.seconds, 0)).sort()).toEqual([50, 60]);
  });

  it("an episode that fails leaves the others rendered; the machine is deleted and everyone pays their share", async () => {
    episode("ep-a");
    episode("ep-b");
    failEpisode = "ep-b";
    const result = await batchTool({ channel: CH, series: SER, machine: "cloud-render" });
    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toMatch(/1 of 2 episode\(s\) rendered/);
    expect(result.content[0]!.text).toMatch(/ep-b: ❌ engine-failed: the browser crashed/);
    expect(current("ep-a")).not.toBeNull();
    expect(current("ep-b")).toBeNull();
    expect(allGone()).toBe(true);
    expect((await ledger("ep-b")).rentedMachines).toHaveLength(1);
  });

  it("a machine whose engine cannot be readied is deleted; its real cost is settled per episode and the error says so", async () => {
    episode("ep-a");
    episode("ep-b");
    failPrepare = true;
    const result = await batchTool({ channel: CH, series: SER, machine: "cloud-render" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/setup\.sh failed: no network \(cloud-render was deleted after 30 s/);
    expect(allGone()).toBe(true);
    expect(leases()).toEqual([]);
    expect(rendered).toEqual([]);
    for (const ep of ["ep-a", "ep-b"]) {
      const b = await ledger(ep);
      expect(b.rentedMachines[0]).toMatchObject({ status: "settled", basis: "provider", detail: { ok: false, share: 0.5 } });
      expect(b.spentMicros).toBe(Math.round(((30 * 1.22) / 3600 / 2) * 1e6));
    }
  });

  it("an episode the checks refuse never pays for a machine; when none is left, nothing starts", async () => {
    mkdirSync(join(episodePath(root, CH, SER, "ep-empty"), "assets"), { recursive: true });
    const result = await batchTool({ channel: CH, series: SER, episodes: ["ep-empty"], machine: "cloud-render" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/ep-empty: ❌ not rendered \(nothing started for it\)/);
    expect(runs()).toHaveLength(0);
    expect((await ledger("ep-empty")).rentedMachines).toHaveLength(0);
  });

  it.each(["FFMPEG_PATH", "FFPROBE_PATH"])("no machine is paid for where the program %s names, which checks the render that comes back, does not run", async (name) => {
    episode("ep-a");
    vi.stubEnv(name, join(root, "not-here"));
    const result = await batchTool({ channel: CH, series: SER, episodes: ["ep-a"], machine: "cloud-render" }).finally(() => vi.unstubAllEnvs());
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(new RegExp(`does not run \\(.*not-here\\).*${name}.*Nothing was reserved or spent`));
    expect(runs()).toHaveLength(0);
    expect((await ledger("ep-a")).rentedMachines).toHaveLength(0);
  });

  it("an episode whose render cache is a link is refused before a machine is paid for", async () => {
    episode("ep-a");
    const dir = episodePath(root, CH, SER, "ep-a");
    mkdirSync(join(dir, "elsewhere"));
    mkdirSync(join(dir, ".cache"), { recursive: true });
    symlinkSync(join(dir, "elsewhere"), join(dir, ".cache", "remotion"), "junction");
    const result = await batchTool({ channel: CH, series: SER, machine: "cloud-render" });
    expect(result.isError).toBe(true);
    expect(result.content[0]!.text).toMatch(/ep-a: ❌ not rendered \(nothing started for it\): ENGINE_FOLDER: \.cache\/remotion is not a folder of its own/);
    expect(runs()).toHaveLength(0);
    expect(readdirSync(join(dir, "elsewhere"))).toEqual([]);
    expect((await ledger("ep-a")).rentedMachines).toHaveLength(0);
  });

  it("an estimate is refused as the render would be, where a folder the mark speaks for is a link; an episode that is marked has its price", async () => {
    episode("ep-a");
    const dir = episodePath(root, CH, SER, "ep-a");
    mkdirSync(join(dir, "elsewhere"));
    const linked = join(dir, ".cut", "sections");
    mkdirSync(join(dir, ".cut"), { recursive: true });
    symlinkSync(join(dir, "elsewhere"), linked, "junction");
    const estimate = async () => (await batchTool({ channel: CH, series: SER, machine: "cloud-render", estimateOnly: true })).content[0]!.text;
    const refused = /ep-a: ❌ not rendered \(nothing started for it\): ENGINE_FOLDER: \.cut\/sections is not a folder of its own/;
    expect(await estimate()).toMatch(refused);
    expect(await isCacheMarked(dir)).toBe(false);
    rmSync(linked);
    await markCache(root, dir);
    symlinkSync(join(dir, "elsewhere"), linked, "junction");
    expect(await estimate()).not.toMatch(/ENGINE_FOLDER/);
    expect(runs()).toHaveLength(0);
  });

  it("what an earlier version kept of a render is taken away before a machine is paid for, and by no estimate; an episode where it cannot be starts none", async () => {
    const dir = episode("ep-a") ?? episodePath(root, CH, SER, "ep-a");
    const [video, locks] = [join(dir, ".cache", "remotion", "video"), join(dir, ".locks")];
    mkdirSync(video, { recursive: true });
    writeFileSync(join(video, "a.mp4"), "planted");
    await batchTool({ channel: CH, series: SER, machine: "cloud-render", estimateOnly: true });
    expect([readdirSync(video), await isCacheMarked(dir)]).toEqual([["a.mp4"], false]);
    mkdirSync(join(dir, "elsewhere"));
    symlinkSync(join(dir, "elsewhere"), locks, "junction");
    const result = await batchTool({ channel: CH, series: SER, machine: "cloud-render" });
    expect(result.content[0]!.text).toMatch(/ep-a: ❌ not rendered \(nothing started for it\): ENGINE_FOLDER: \.locks is not a folder of its own/);
    expect(runs()).toHaveLength(0);
    expect((await ledger("ep-a")).rentedMachines).toHaveLength(0);
    rmSync(locks);
    let found: string[] | null = null;
    during = () => { found ??= readdirSync(video); };
    expect((await batchTool({ channel: CH, series: SER, machine: "cloud-render" })).isError).toBeUndefined();
    expect([found, await isCacheMarked(dir)]).toEqual([[], true]);
  });

  it("an episode whose spec was sent back is refused before a machine is paid for, and the others render; one sent back while it renders ends (ADR-0107)", async () => {
    for (const name of ["ep-a", "ep-b"]) episode(name);
    sendBack("ep-a");
    during = () => sendBack("ep-b");
    const result = await batchTool({ channel: CH, series: SER, machine: "cloud-render" });
    expect(result.isError).toBeUndefined();
    const { episodes } = result.details as { episodes: { ref: { episode: string }; ok: boolean; hold?: unknown }[] };
    expect(episodes.find(({ ref }) => ref.episode === "ep-a")).toMatchObject({ ok: false, refused: true, code: "spec-sent-back" });
    expect(validateProductionAnswer("SpecHold", episodes.find(({ ref }) => ref.episode === "ep-a")!.hold)).toEqual([]);
    expect(result.content[0]!.text).toMatch(/ep-a: ❌ not rendered \(nothing started for it\): spec-sent-back: /);
    expect(current("ep-a")).toBeNull();
    expect(current("ep-b")).not.toBeNull();
    expect(runs()).toHaveLength(1);
    during = null;
    const again = await batchTool({ channel: CH, series: SER, machine: "cloud-render" });
    expect(again.isError).toBe(true);
    const one = await composeTool({ episode: "ep-b", host: "cloud-render" });
    expect(one).toMatchObject({ isError: true, details: { code: "spec-sent-back", note: "Shorter." } });
    expect(runs()).toHaveLength(1);
  });

  it("states the estimate first and starts nothing (estimateOnly)", async () => {
    episode("ep-a");
    const result = await batchTool({ channel: CH, series: SER, machine: "cloud-render", estimateOnly: true });
    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toMatch(/estimate only, nothing started/);
    expect(result.content[0]!.text).toMatch(/this installation has no Remotion image for it yet: the engine installs at start/);
    expect(result.content[0]!.text).toMatch(/\$0\.50 once, plus \$0\.40 a month/);
    expect(result.content[0]!.text).toMatch(/about \$[\d.]+ in all, .*the cap to approve: \$[\d.]+ in all/);
    expect(runs()).toHaveLength(0);
    expect(current("ep-a")).toBeNull();
  });

  it("holds an approval to the price an estimate alone stated", async () => {
    episode("ep-a");
    await batchTool({ channel: CH, series: SER, machine: "cloud-render", estimateOnly: true });
    const dearer = structuredClone(MACHINES);
    dearer.machines["cloud-render"].provision.maxPerHour = 3;
    writeFileSync(join(root, ".render", "machines.json"), JSON.stringify(dearer));
    const result = await batchTool({ channel: CH, series: SER, machine: "cloud-render", approvedUsd: 20 });
    expect(result.content[0]!.text).toMatch(/\$2\/h then, and now at up to \$3\/h/);
    expect(runs()).toHaveLength(0);
    expect((await ledger("ep-a")).counts).toMatchObject({ open: 0, settled: 0, released: 0 });
  });
});

describe("pva_compose_video with a rented machine", () => {
  it("the series' executors.render naming a rented machine sends the render there, drawn and assembled on it, its cost in the episode's budget", async () => {
    episode("ep-a");
    writeFileSync(join(seriesPath(root, CH, SER), "settings.yaml"), "executors:\n  render: cloud-render\n");
    // the setting chooses the rented machine, it does not approve it: the estimate and the cap to ask for, nothing started
    const asked = await composeTool({ episode: "ep-a", approvedUsd: undefined });
    expect(asked.isError).toBeUndefined();
    expect(asked.details).toMatchObject({ started: false, approval: "needed", machine: "cloud-render" });
    expect(runs()).toHaveLength(0);
    expect((await ledger("ep-a")).rentedMachines).toHaveLength(0);
    const result = await composeTool({ episode: "ep-a", approvedUsd: (asked.details.cap as { usd: number }).usd });
    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toMatch(/✅ output\/render-\d+-[a-f0-9]{8}\.mp4/);
    expect(result.content[0]!.text).toMatch(/cloud-render chosen by the series's executors\.render/);
    expect(result.content[0]!.text).toMatch(/rented cloud-render \(aws c8a\.24xlarge, us-east-1, \$1\.22\/h\).*deleted/);
    expect(rendered).toEqual([expect.objectContaining({ key: "chan/ser/ep-a", hosts: ["cloud-render"], assembleOn: "cloud-render" })]);
    expect(runs()).toHaveLength(1);
    expect(allGone()).toBe(true);
    const entry = (await ledger("ep-a")).rentedMachines[0]!;
    expect(entry.detail).toMatchObject({ unit: "chan/ser/ep-a", job: "render-install", units: 5, ok: true });
    expect(entry.detail).not.toHaveProperty("share");
  });

  it("hosts mixing a fixed workstation and the rented machine: both draw, assembled here unless assembleOn says", async () => {
    episode("ep-a");
    const result = await composeTool({ episode: "ep-a", hosts: ["gpu-box", "cloud-render"] });
    expect(result.isError).toBeUndefined();
    expect(rendered[0]).toMatchObject({ hosts: ["gpu-box", "cloud-render"], assembleOn: "local", engines: ["cloud-render"] });
    expect(allGone()).toBe(true);
  });

  it("refuses two rented machines in one render, and a rented assembler that does not draw", () => {
    const machines = { file: null, machines: Object.entries(MACHINES.machines).map(([name, m]) => ({ name, ssh: (m as { ssh?: string }).ssh ?? "", ...m })), prefer: {} } as never;
    expect(() => rentedInCall(machines, { hosts: ["cloud-render", "cloud-other"] })).toThrow(/one rented machine per render/);
    expect(() => rentedInCall(machines, { hosts: ["gpu-box"], assembleOn: "cloud-render" })).toThrow(/assembles only a render it also draws/);
    expect(rentedInCall(machines, { host: "gpu-box" })).toBeNull();
    expect(rentedInCall(machines, { host: "cloud-render" })).toBe("cloud-render");
  });

  it("estimateOnly with a rented host says the cost and starts nothing", async () => {
    episode("ep-a");
    const result = await composeTool({ episode: "ep-a", host: "cloud-render", estimateOnly: true });
    expect(result.isError).toBeUndefined();
    expect(result.content[0]!.text).toMatch(/estimate only, nothing started/);
    expect(runs()).toHaveLength(0);
  });
});

describe("the installation's Remotion image: asked first, built only on the operator's word", () => {
  it("image says what building takes and costs, and the cap, and starts nothing; build-image asks without approvedUsd or under the estimate; with it, a clean machine, imaged WITH reboot, recorded, deleted, paid by the library", async () => {
    setRentedRenderDeps({
      prepare: fakePrepare, renderer: fakeRenderer,
      imageRecipe: (o) => remotionRecipe({ ...o, bootstrap: async () => ({ sha: "e".repeat(40), seconds: 1 }) }),
    });
    const { buildPreparedImage, imageState } = await imageAdmin();
    const asked = await imageState(root, "cloud-render");
    // 900 s at $2/h is $0.50; the cap is 1125 s (a quarter more) and the 180 s stop, $0.73
    expect(asked).toMatchObject({
      machine: "cloud-render", action: "build", reason: "missing", place: "us-east-1", build: { minutes: 15, cost: 0.5, monthly: 0.4, cap: 0.73 },
      next: "sergio machines build-image cloud-render --approved-usd=0.73",
    });
    expect(runs()).toHaveLength(0);
    const unapproved = await buildPreparedImage(root, "cloud-render", undefined);
    expect(unapproved).toMatchObject({ action: "approve", started: false, approval: "needed", machine: "cloud-render", pricePerHour: 2, estimate: { usd: 0.5, seconds: 900 }, cap: { usd: 0.73 }, monthly: 0.4 });
    expect((unapproved as { next: string }).next).toBe("sergio machines build-image cloud-render --approved-usd=0.73");
    const under = await buildPreparedImage(root, "cloud-render", 0.3);
    expect(under).toMatchObject({ action: "approve", started: false, approval: "under-the-estimate", approvedUsd: 0.3 });
    expect(runs()).toHaveLength(0);
    expect(existsSync(join(root, ".render", "spend"))).toBe(false);

    const built = await buildPreparedImage(root, "cloud-render", 0.73) as { action: string; image: string; monthly: number };
    expect(built).toMatchObject({ action: "built", machine: "cloud-render", place: "us-east-1", ledger: "library", ceiling: { usd: 0.73, seconds: 1134 } });
    // the builder has the approved cap's time limit: its own timer powers it off a margin after it
    const builder = runs()[0]!;
    expect(builder[builder.indexOf("--user-data") + 1]).toContain(`"+${Math.ceil(1134 / 60) + 15}"`);
    const create = aws.calls.find((c) => c[2] === "create-image")!;
    expect(create).toContain("--reboot");
    expect(create).not.toContain("--no-reboot");
    expect(shell.some((c) => c.includes("export AVG_RENDER_CONCURRENCY=48") && c.includes("export AVG_RENDER_BROWSERS=48"))).toBe(true);
    expect(allGone()).toBe(true);
    expect(leases()).toEqual([]);
    const images = JSON.parse(readFileSync(join(root, ".render", "images.json"), "utf-8")) as { images: { recipe: string; image: string }[] };
    expect(images.images).toEqual([expect.objectContaining({ recipe: "remotion", image: built.image })]);
    const library = await readBudget(join(root, ".render", "spend"));
    expect(library.rentedMachines[0]).toMatchObject({ status: "settled", detail: { job: "image:remotion", unit: "library", recurring: { period: "month" }, approvedUsd: 0.73, limitSeconds: 1134 } });
    expect(typeof built.monthly).toBe("number");

    // now the image matches: asked again, it is used, and a build builds nothing; a batch starts from it and says so
    expect(await imageState(root, "cloud-render")).toMatchObject({ action: "use", source: "recorded", image: built.image });
    expect(await buildPreparedImage(root, "cloud-render", 0.73)).toMatchObject({ action: "use", image: built.image });
    expect(runs()).toHaveLength(1);
    episode("ep-a");
    await batchTool({ channel: CH, series: SER, machine: "cloud-render" });
    expect(prepared.at(-1)).toMatchObject({ image: { source: "recorded" } });
    const start = runs().at(-1)!;
    expect(start[start.indexOf("--image-id") + 1]).toBe(built.image);
    expect((await ledger("ep-a")).rentedMachines[0]!.detail).toMatchObject({ job: "render" });
  });

  it("a build interrupted before it reserves, or refused by the provider, starts nothing and charges nothing", async () => {
    const { buildRemotionImage, remotionImageEstimate, remotionImageState } = await import("../src/rented-render.js");
    const { studioMachines } = await import("../src/machines.js");
    const machines = studioMachines(root);
    const state = remotionImageState(root, machines, "cloud-render");
    if (state.action !== "build") throw new Error("expected a build");
    const estimate = remotionImageEstimate(machines.machines.find((m) => m.name === "cloud-render")!, state);
    // Ctrl-C before the call
    const before = new AbortController();
    before.abort(new Error("interrupted before the build"));
    await expect(buildRemotionImage(root, machines, "cloud-render", estimate, 1, { signal: before.signal })).rejects.toThrow(/interrupted before the build/);
    expect(existsSync(join(root, ".render", "spend"))).toBe(false);
    // no capacity anywhere: the provider made nothing, so the reservation is released, not settled at the cap
    for (const zone of ["us-east-1a", "us-east-1b"]) aws.full.add(`c8a.24xlarge@${zone}`);
    await expect(buildRemotionImage(root, machines, "cloud-render", estimate, 1)).rejects.toThrow(/capacity/);
    expect(aws.instances.size).toBe(0);
    const library = await readBudget(join(root, ".render", "spend"));
    expect(library.counts).toMatchObject({ open: 0, settled: 0, released: 1 });
    expect(library.spentMicros).toBe(0);
  });

  it("a build starts nothing and reserves nothing where a record of a machine cannot be read, or the machine is not the one its cost was worked out for", async () => {
    const { buildRemotionImage, remotionImageEstimate, remotionImageState } = await import("../src/rented-render.js");
    const { studioMachines } = await import("../src/machines.js");
    const machines = studioMachines(root);
    const state = remotionImageState(root, machines, "cloud-render");
    if (state.action !== "build") throw new Error("expected a build");
    const estimate = remotionImageEstimate(machines.machines.find((m) => m.name === "cloud-render")!, state);
    const dearer = structuredClone(machines);
    dearer.machines.find((m) => m.name === "cloud-render")!.provision!.maxPerHour = 50;
    await expect(buildRemotionImage(root, dearer, "cloud-render", estimate, 5)).rejects.toThrow(/changed since its cost was worked out/);
    mkdirSync(join(root, ".render", "leases"), { recursive: true });
    writeFileSync(join(root, ".render", "leases", "cloud-render-i-1.json"), "{");
    await expect(buildRemotionImage(root, machines, "cloud-render", estimate, 5)).rejects.toThrow(/cloud-render-i-1\.json/);
    expect(runs()).toHaveLength(0);
    expect(existsSync(join(root, ".render", "spend"))).toBe(false);
  });

  it("a build that fails after the builder started settles the builder's real seconds in the library ledger, not the estimate, and says so", async () => {
    setRentedRenderDeps({
      prepare: fakePrepare, renderer: fakeRenderer,
      imageRecipe: (o) => remotionRecipe({ ...o, bootstrap: async () => { throw new Error("npm install failed"); } }),
    });
    const { buildPreparedImage } = await imageAdmin();
    await expect(buildPreparedImage(root, "cloud-render", 1)).rejects.toThrow(/npm install failed.*builder was deleted after \d+ s; it cost \$/);
    expect(allGone()).toBe(true);
    const library = await readBudget(join(root, ".render", "spend"));
    expect(library.rentedMachines.at(-1)).toMatchObject({ status: "settled", basis: "provider", detail: { job: "image:remotion", ok: false, error: expect.stringContaining("npm install failed") } });
  });
});

describe("the turn is taken before anything that costs", () => {
  it.each([
    ["one episode", (signal: AbortSignal) => composeTool({ episode: "ep-a", host: "cloud-render" }, signal)],
    ["a batch with one of them at work", (signal: AbortSignal) => batchTool({ channel: CH, series: SER, machine: "cloud-render" }, signal)],
  ])("while another render of an episode is at work, no machine starts for %s; refused, nothing was started, reserved or left", async (_what, ask) => {
    episode("ep-a");
    episode("ep-b");
    let done!: () => void;
    const other = withFileLocks([`turn:${join(episodePath(root, CH, SER, "ep-a"), "output", "current.json")}`], () => new Promise<void>((resolve) => { done = resolve; }));
    const stop = new AbortController();
    const asked = ask(stop.signal);
    await new Promise((resolve) => setTimeout(resolve, 400));
    const started = runs().length;
    stop.abort();
    const refused = await asked;
    done();
    await other;
    expect(started).toBe(0);
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toMatch(/nothing was started or spent/);
    expect([runs().length, leases(), rendered]).toEqual([0, [], []]);
    for (const ep of ["ep-a", "ep-b"]) {
      expect((await ledger(ep)).rentedMachines).toEqual([]);
      expect(existsSync(join(episodePath(root, CH, SER, ep), "journal"))).toBe(false);
    }
    // Its turn come, it renders.
    expect((await ask(new AbortController().signal)).isError).toBeUndefined();
  });

  it.each([
    ["one episode", (onUpdate: () => void) => composeTool({ episode: "ep-a", host: "cloud-render" }, undefined, onUpdate)],
    ["a batch with it", (onUpdate: () => void) => batchTool({ channel: CH, series: SER, machine: "cloud-render" }, undefined, onUpdate)],
  ])("a spec sent back while %s waits its turn: no machine starts, nothing is reserved (ADR-0107)", async (_what, ask) => {
    for (const ep of ["ep-a", "ep-b"]) episode(ep);
    let done!: () => void;
    const other = withFileLocks([`turn:${join(episodePath(root, CH, SER, "ep-a"), "output", "current.json")}`], () => new Promise<void>((resolve) => { done = resolve; }));
    let checked!: () => void;
    // Its plan is said once the episodes were checked, and before it takes its turn.
    const planned = new Promise<void>((resolve) => { checked = resolve; });
    const asked = ask(() => checked());
    await planned;
    sendBack("ep-a");
    done();
    await other;
    const refused = await asked;
    expect(refused).toMatchObject({ isError: true, details: { code: "spec-sent-back", unit: `${CH}/${SER}/ep-a` } });
    expect([runs().length, leases(), rendered]).toEqual([0, [], []]);
    expect((await ledger("ep-b")).rentedMachines).toEqual([]);
  });

  it("nor where one of the units cannot be worked in: no machine for any, nothing reserved", async () => {
    for (const ep of ["ep-a", "ep-b"]) episode(ep);
    mkdirSync(join(root, "outside"));
    symlinkSync(join(root, "outside"), join(episodePath(root, CH, SER, "ep-b"), ".making"));
    const refused = await batchTool({ channel: CH, series: SER, machine: "cloud-render" });
    expect(refused.isError).toBe(true);
    expect(refused.content[0]!.text).toMatch(/not a folder of its own/);
    expect([runs().length, leases(), rendered]).toEqual([0, [], []]);
    for (const ep of ["ep-a", "ep-b"]) expect((await ledger(ep)).rentedMachines).toEqual([]);
  });
});
