// The studio's own tools behind the gateway's routes (ADR-0085): the picture
// tools with what a person chooses (ADR-0086), and what a call would cost,
// asked first. The provider is faked at fetch: no picture is made, and
// anything else asked of the network fails the test.

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createFilm } from "@studio/film";
import { validateCostEstimate } from "@studio/contracts/src/cost-estimate.mjs";
import { validateImageProvenance } from "@studio/contracts/src/image-provenance.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal, type JournalEvent } from "@studio/contracts/src/journal.mjs";
import type { ToolRun } from "../src/contracts/types.js";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const EPISODE = "/api/channels/kitchen/series/basics/episodes/ep-one";
const FILM = "/api/channels/tide/series/_/episodes/_";
/** A 1×1 PNG. */
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");

let dir: string;
let library: string;
let episode: string;
let gateway: GatewayInstance;
let operator: Record<string, string>;
let sent: { url: string; body: Record<string, unknown> }[] = [];
const elsewhere: string[] = [];

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), "gw-studio-tools-"));
  library = join(dir, "library");
  episode = join(library, "kitchen", "series", "basics", "episodes", "ep-one");
  await mkdir(join(dir, "keys"), { recursive: true });
  for (const each of [episode, join(library, "kitchen", "series", "basics", "episodes", "ep-two")]) await mkdir(join(each, "journal"), { recursive: true });
  await writeFile(join(library, "kitchen", "channel.json"), JSON.stringify({ title: "Kitchen" }));
  createFilm(library, { slug: "tide", title: "Tide" });
  vi.stubEnv("AVG_LIBRARY_ROOT", undefined);
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", undefined);
  vi.stubEnv("FAL_KEY", "a-key-for-tests");
  vi.stubGlobal("fetch", async (url: string | URL, init?: { body?: string }) => {
    const address = String(url);
    if (address.startsWith("https://fal.run/")) {
      sent.push({ url: address, body: JSON.parse(init!.body!) as Record<string, unknown> });
      return new Response(JSON.stringify({ images: [{ url: "https://cdn.example/out.png" }], seed: 7 }));
    }
    if (address.startsWith("https://cdn.example/")) return new Response(PNG);
    elsewhere.push(address);
    throw new Error(`unexpected fetch ${address}`);
  });
  const config = loadConfig();
  config.port = 0;
  config.host = "127.0.0.1";
  config.token.file = join(dir, "keys", "token");
  config.operatorKey.file = join(dir, "keys", "operator-key");
  config.agentChoiceFile = join(dir, "keys", "agent-choice.json");
  config.libraryRoots = [library];
  gateway = await createGateway(config, resolveToken(config.token));
  operator = { authorization: `Bearer ${(await readFile(join(dir, "keys", "operator-key"), "utf-8")).trim()}` };
  // The first request loads the studio's tools, which takes some seconds.
  await gateway.app.inject({ method: "GET", url: "/api/tools", headers: operator });
}, 120_000);

afterAll(async () => {
  await gateway?.stop();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

beforeEach(() => { sent = []; });

async function run(unit: string, tool: string, params: Record<string, unknown>): Promise<{ status: number; body: any }> {
  const res = await gateway.app.inject({ method: "POST", url: `${unit}/tool-runs`, headers: operator, payload: { tool, params } });
  return { status: res.statusCode, body: res.json() };
}
/** The run once it ended. */
async function done(unit: string, tool: string, params: Record<string, unknown>): Promise<ToolRun> {
  const { status, body } = await run(unit, tool, params);
  expect(status, JSON.stringify(body)).toBeLessThan(300);
  return vi.waitFor(async () => {
    const now = (await gateway.app.inject({ method: "GET", url: `${unit}/tool-runs/${body.id}`, headers: operator })).json() as ToolRun;
    expect(now.state).not.toBe("running");
    return now;
  }, { timeout: 5_000, interval: 5 });
}
const journal = (): JournalEvent[] => {
  try {
    return parseJournal(readFileSync(join(episode, JOURNAL_RELATIVE_PATH), "utf-8")) as JournalEvent[];
  } catch {
    return [];
  }
};
/** Every file of the library, with what is in it. */
const tree = (): Record<string, string> => Object.fromEntries((readdirSync(library, { recursive: true, withFileTypes: true }))
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name)).sort()
  .map((file) => [file, createHash("sha256").update(readFileSync(file)).digest("hex")]));

describe("a picture a person makes", () => {
  it("takes the provider, model, shape and seed chosen, and says on the ledger that a person spent", async () => {
    const choice = { provider: "fal", model: "fal-ai/flux/schnell", aspectRatio: "9:16", seed: 11 };
    const before = journal().length;
    const one = await done(EPISODE, "pva_generate_image", { sceneId: "s1", prompt: "a lamp in the fog", ...choice });
    expect([one.state, one.error]).toEqual(["completed", null]);
    const several = await done(EPISODE, "pva_generate_images", { images: [{ sceneId: "s2", prompt: "a pier", ...choice }, { sceneId: "s3", prompt: "a gull" }] });
    expect([several.state, several.error]).toEqual(["completed", null]);
    expect(sent.map(({ url, body }) => [url, body.image_size, body.seed]).sort()).toEqual([
      ["https://fal.run/fal-ai/flux/dev", "landscape_16_9", undefined],
      ["https://fal.run/fal-ai/flux/schnell", "portrait_16_9", 11],
      ["https://fal.run/fal-ai/flux/schnell", "portrait_16_9", 11],
    ]);
    const lines = journal().slice(before).filter((line) => line.type.startsWith("spend-"));
    expect(lines).toHaveLength(6);
    expect(new Set(lines.map((line) => line.actor))).toEqual(new Set(["human"]));
    const record = JSON.parse(readFileSync(join(episode, "assets/images/s2.provenance.json"), "utf-8"));
    expect(validateImageProvenance(record)).toEqual([]);
    expect(record).toMatchObject({ tool: "pva_generate_images", model: "fal-ai/flux/schnell", aspectRatio: "9:16" });
  });

  it.each([["an episode", EPISODE], ["a film", "/api/channels/tide/series/_/episodes/_"]])("is one step of the history of %s, undone and done again as one; the money is not given back", async (_what, unit) => {
    type Line = { type: string; correlationId?: string; data: Record<string, unknown> };
    const step = async (id: string) => {
      const page = (await gateway.app.inject({ method: "GET", url: `${unit}/journal?limit=100`, headers: operator })).json() as { events: Line[]; undo: ({ method: "POST" | "DELETE"; path: string; body: object | null } | null)[] };
      return page.events.map((event, i) => ({ event, undo: page.undo[i]! })).filter(({ event }) => event.correlationId === id);
    };
    /** As a client does: the undo of each line of the step that has one, newest first, under one id. */
    const undo = async (id: string, as: string) => {
      for (const line of (await step(id)).reverse()) {
        if (!line.undo) continue;
        const { method, path, body } = line.undo;
        const res = await gateway.app.inject({ method, url: path, headers: { ...operator, "x-correlation-id": as }, ...(body ? { payload: body } : {}) });
        expect(res.statusCode, res.body).toBe(200);
      }
    };
    const at = (name: string) => join(unit === EPISODE ? episode : join(library, "tide"), "assets/images", name);
    const prompt = () => (JSON.parse(readFileSync(at("lamp.provenance.json"), "utf-8")) as { prompt: string }).prompt;

    const first = await done(unit, "pva_generate_image", { sceneId: "lamp", prompt: "a lamp" });
    const second = await done(unit, "pva_generate_image", { sceneId: "lamp", prompt: "a lamp in the fog" });
    const lines = await step(second.id);
    // The picture was drawn the same by the fake, so the record alone changed: one line, beside the spend's and the run's.
    expect(lines.map(({ event, undo }) => [event.type, undo === null])).toEqual([["spend-reserved", true], ["spend-settled", true], ["file-changed", false], ["tool-run", true]]);
    expect(lines[1]!.event.data.note).toMatch(/does not give it back/);
    await undo(second.id, "undo_00000000-0000-4000-8000-000000000001");
    expect(prompt()).toBe("a lamp");
    await undo("undo_00000000-0000-4000-8000-000000000001", "undo_00000000-0000-4000-8000-000000000002");
    expect(prompt()).toBe("a lamp in the fog");
    await undo("undo_00000000-0000-4000-8000-000000000002", "undo_00000000-0000-4000-8000-000000000003");

    expect((await step(first.id)).map(({ event }) => event.type)).toEqual(["spend-reserved", "spend-settled", "file-changed", "file-changed", "tool-run"]);
    await undo(first.id, "undo_00000000-0000-4000-8000-000000000004");
    expect([existsSync(at("lamp.jpg")), existsSync(at("lamp.provenance.json"))]).toEqual([false, false]);
    const spent = (await gateway.app.inject({ method: "GET", url: `${unit}/journal?limit=100`, headers: operator })).json().events as Line[];
    expect(spent.filter((line) => line.type === "spend-released")).toEqual([]);
  });

  it("is of the run's unit in every item of a batch", async () => {
    expect(await run(EPISODE, "pva_generate_images", { images: [{ sceneId: "s4", prompt: "a", seed: 1, episode: "ep-two" }] }))
      .toMatchObject({ status: 400, body: { error: "UNIT_MISMATCH", details: { problems: [{ path: "$.images[0].episode" }] } } });
    expect(sent).toEqual([]);
  });
});

describe("what a call would cost, asked first", () => {
  const ask = (params: Record<string, unknown>, unit = EPISODE) => run(unit, "pva_estimate_cost", params);

  it("is listed as a tool that only reads, and is answered at once", async () => {
    const { tools } = (await gateway.app.inject({ method: "GET", url: "/api/tools", headers: operator })).json() as { tools: { name: string; readOnly: boolean }[] };
    expect(tools.find(({ name }) => name === "pva_estimate_cost")).toMatchObject({ kind: "read", readOnly: true });
    // The unit is not said: it is the address's, inside `params` too, where the picture's channel is needed.
    const { status, body } = await ask({ tool: "pva_generate_image", params: { model: "fal-ai/flux/dev" } });
    expect([status, body.state]).toEqual([200, "completed"]);
    expect(validateCostEstimate(body.result.details)).toEqual([]);
    expect(body.result.details).toMatchObject({ tool: "pva_generate_image", answer: "priced" });
    expect(body.params).toEqual({ tool: "pva_generate_image", params: { model: "fal-ai/flux/dev" } });
  });

  it("is what the same call then reserves", async () => {
    const params = { sceneId: "s5", prompt: "a boat", model: "fal-ai/flux/dev" };
    const { body } = await ask({ tool: "pva_generate_image", params });
    const before = journal().length;
    await done(EPISODE, "pva_generate_image", params);
    const reserved = journal().slice(before).find((line) => line.type === "spend-reserved")!;
    expect(reserved.data.estimate).toEqual(body.result.details.amount);
  });

  it("reads the unit of the address: its series says who draws", async () => {
    const pipeline = join(library, "kitchen", "series", "basics", "pipeline.yaml");
    writeFileSync(pipeline, "image:\n  provider: openai-codex\n");
    try {
      expect((await ask({ tool: "pva_generate_image" })).body.result.details).toMatchObject({ answer: "nothing", calls: [{ provider: "openai-codex" }] });
      expect((await ask({ tool: "pva_generate_image" }, FILM)).body.result.details).toMatchObject({ answer: "priced" });
    } finally {
      await rm(pipeline);
    }
  });

  it("writes, reserves and sends nothing: the one new line is the run's own", async () => {
    const files = tree();
    const lines = journal();
    const asked = [
      { tool: "pva_generate_image", params: { model: "fal-ai/flux/dev", seed: 3 } },
      { tool: "pva_generate_images", params: { images: [{ sceneId: "a" }, { sceneId: "b", aspectRatio: "1:1" }] } },
      { tool: "pva_generate_minimax_h3_video", params: { durationSeconds: 6 } },
      { tool: "pva_generate_wan_video", params: {} },
      { tool: "pva_generate_avatar_speech", params: { audioPath: "assets/none.wav" } },
      { tool: "pva_synthesize_speech", params: { provider: "elevenlabs", voiceId: "v", text: "hello" } },
      { tool: "pva_comfyui_run", params: { workflow: "w", inputs: { scene: "a" } } },
      { tool: "pva_edit_audio" },
    ];
    for (const params of asked) {
      const { status, body } = await ask(params);
      expect([params.tool, status, body.state, body.error]).toEqual([params.tool, 200, "completed", null]);
      expect(validateCostEstimate(body.result.details), params.tool).toEqual([]);
    }
    const journalFile = join(episode, JOURNAL_RELATIVE_PATH);
    const now = tree();
    expect({ ...now, [journalFile]: null }).toEqual({ ...files, [journalFile]: null });
    const added = journal().slice(lines.length);
    expect(added.map((line) => [line.type, line.data.tool, line.actor])).toEqual(asked.map(() => ["tool-run", "pva_estimate_cost", "human"]));
    expect(sent).toEqual([]);
    expect(elsewhere).toEqual([]);
  });

  it("is refused for another unit, for what the tool would refuse to be run with, and for a tool a person does not run", async () => {
    for (const [params, error, path] of [
      [{ tool: "pva_generate_image", params: { episode: "ep-two" } }, "UNIT_MISMATCH", "$.params.episode"],
      [{ tool: "pva_generate_images", params: { images: [{ episode: "ep-two" }] } }, "UNIT_MISMATCH", "$.params.images[0].episode"],
      [{ tool: "pva_generate_image", params: { modle: "x" } }, "BAD_PARAMS", "$.params.modle"],
      [{ tool: "pva_release_model" }, "BAD_PARAMS", "$.tool"],
      [{ tool: "pva_run_pipeline" }, "BAD_PARAMS", "$.tool"],
      [{ tool: "pva_nowhere" }, "BAD_PARAMS", "$.tool"],
      [{ tool: "pva_estimate_cost", params: { tool: "pva_generate_image" } }, "BAD_PARAMS", "$.tool"],
      [{}, "BAD_PARAMS", "$.tool"],
      [{ tool: "pva_generate_image", params: ["x"] }, "BAD_PARAMS", "$.params"],
    ] as const) {
      expect(await ask(params as unknown as Record<string, unknown>), JSON.stringify(params)).toMatchObject({ status: 400, body: { error, details: { problems: [{ path }] } } });
    }
    expect(await ask({ tool: "pva_compose_video" }, FILM)).toMatchObject({ status: 400, body: { error: "UNIT_MISMATCH" } });
    // A value the tool would not take is an answer, and not a refusal of the question.
    expect((await ask({ tool: "pva_generate_image", params: { aspectRatio: "5:1" } })).body.result.details).toMatchObject({ answer: "would-be-refused" });
  });
});
