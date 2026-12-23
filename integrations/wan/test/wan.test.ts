// ---------------------------------------------------------------------------
// pva_generate_wan_video, on fake services
// ---------------------------------------------------------------------------
// The real tool against a stubbed `fetch`: fal's queue (submit, status,
// result) and the CDN are all fakes, so nothing leaves the machine and
// nothing is spent. The studio's services are @av/integration's fakes; the
// studio's own test runs the real ones (studio/agent/tests/integration-services.test.ts).
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, it, mock } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fakeUnitCall, type FakeUnitCallOptions } from "@av/integration/testing";
import wan, { WAN_PROFILE_ID, wanClipPriceUsd, wanRequestBody } from "../src/index.ts";

const ENDPOINT = "fal-ai/wan/v2.2-a14b/image-to-video/turbo";
const QUEUE = `https://queue.fal.run/${ENDPOINT}`;
const PNG = Buffer.from("89504e470d0a1a0a-fake-png", "utf-8");
const tool = wan.tools.find((t) => t.name === "pva_generate_wan_video")!;

describe("wanRequestBody", () => {
  it("maps the tool's parameters onto fal's turbo schema", () => {
    assert.deepEqual(wanRequestBody({
      prompt: "flame flickers", imageDataUrl: "data:image/png;base64,AA", resolution: "580p",
      aspectRatio: "1:1", seed: 42, enablePromptExpansion: false, acceleration: "none", videoQuality: "maximum",
    }), {
      image_url: "data:image/png;base64,AA",
      prompt: "flame flickers",
      resolution: "580p",
      aspect_ratio: "1:1",
      seed: 42,
      enable_prompt_expansion: false,
      enable_safety_checker: true,
      acceleration: "none",
      video_quality: "maximum",
    });
  });

  it("prices each resolution from fal's page", () => {
    assert.deepEqual([wanClipPriceUsd("480p"), wanClipPriceUsd("580p"), wanClipPriceUsd("720p")], [0.05, 0.075, 0.1]);
  });
});

describe("the description", () => {
  it("declares the key it reads and works only in a unit with a budget", () => {
    assert.deepEqual(wan.keys, ["FAL_KEY"]);
    assert.equal(tool.unit, "budgeted");
  });

  it("writes its enums as { type: string, enum }, never anyOf, as the harness's StringEnum did", () => {
    const schema = JSON.parse(JSON.stringify(tool.parameters));
    assert.deepEqual(schema.properties.resolution, { type: "string", enum: ["480p", "580p", "720p"], description: "Sets the price", default: "720p" });
    assert.deepEqual(schema.properties.acceleration, { type: "string", enum: ["none", "regular"] });
    assert.deepEqual(schema.required, ["name", "prompt", "imagePath"]);
  });
});

describe("pva_generate_wan_video", () => {
  let dir: string;
  let fetchMock: { mock: { callCount(): number; mockImplementationOnce(impl: unknown): void } };
  let submitted: Record<string, unknown> | undefined;
  let ledger: ReturnType<typeof fakeUnitCall>["ledger"];

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "pva-wan-"));
    mkdirSync(join(dir, "assets", "crops"), { recursive: true });
    writeFileSync(join(dir, "assets", "crops", "fuoco.png"), PNG);
    writeFileSync(join(dir, "assets", "crops", "fuoco-end.jpg"), Buffer.from("jpeg"));
    submitted = undefined;
    ledger = [];
    fetchMock = mock.method(globalThis, "fetch", async (url: string, init?: { method?: string; body?: string }) => {
      if (url === QUEUE && init?.method === "POST") {
        submitted = JSON.parse(init.body!);
        return Response.json({
          request_id: "req-123",
          status_url: `${QUEUE}/requests/req-123/status`,
          response_url: `${QUEUE}/requests/req-123`,
        });
      }
      if (url.endsWith("/requests/req-123/status")) return Response.json({ status: "COMPLETED" });
      if (url.endsWith("/requests/req-123")) {
        return Response.json({ video: { url: "https://cdn.example/wan.mp4", content_type: "video/mp4" }, seed: 7, prompt: "x" });
      }
      if (url === "https://cdn.example/wan.mp4") return new Response(Buffer.from("mp4 bytes"), { status: 200 });
      throw new Error(`unexpected fetch ${url}`);
    }) as never;
  });

  afterEach(() => {
    mock.restoreAll();
    rmSync(dir, { recursive: true, force: true });
  });

  const generate = (extra: Record<string, unknown> = {}, options: FakeUnitCallOptions = {}) => {
    const call = fakeUnitCall({ dir, label: "c/s/e" }, { keys: { FAL_KEY: "fal-key-for-tests" }, declared: wan.keys, ...options });
    ledger = call.ledger;
    return tool.execute({ name: "fuoco", prompt: "locked camera; only the flame moves", imagePath: "assets/crops/fuoco.png", ...extra }, call);
  };

  it("submits a closed loop: the end frame is the start frame", async () => {
    const updates: unknown[] = [];
    const result = await generate({ loop: true, seed: 11 }, { onUpdate: (u) => updates.push(u) });

    const dataUrl = `data:image/png;base64,${PNG.toString("base64")}`;
    // fal's contract adds its own defaults (acceleration, video_quality…): what the tool sent is a part of it.
    assert.partialDeepStrictEqual(
      submitted,
      {
        image_url: dataUrl,
        end_image_url: dataUrl,
        prompt: "locked camera; only the flame moves",
        resolution: "720p",
        aspect_ratio: "auto",
        seed: 11,
        enable_prompt_expansion: false,
        enable_safety_checker: true,
      },
    );
    assert.ok(updates.length > 0);
    assert.partialDeepStrictEqual(result.details, { providerRequestId: "req-123", seed: 11, estimatedCostUsd: 0.1 });
  });

  it("sends a different end image when one is named, and none without", async () => {
    await generate({ endImagePath: "assets/crops/fuoco-end.jpg", name: "a" });
    assert.match(String(submitted!.end_image_url), /^data:image\/jpeg;base64,/);
    await generate({ name: "b" });
    assert.equal("end_image_url" in submitted!, false);
    assert.equal(typeof submitted!.seed, "number"); // picked and recorded when not given
  });

  it("keeps the idempotency key it had before the move: the unit's names, the clip's, the request's hash", async () => {
    await generate({ loop: true, seed: 3 });
    const provenance = JSON.parse(readFileSync(join(dir, "assets", "video", "wan", "fuoco.provenance.json"), "utf-8"));
    assert.match(provenance.idempotencyKey, /^c-s-e-fuoco-[0-9a-f]{20}$/);
  });

  it("places the clip and its provenance under assets/video/wan", async () => {
    await generate({ loop: true, seed: 3, resolution: "480p" });
    assert.equal(readFileSync(join(dir, "assets", "video", "wan", "fuoco.mp4"), "utf-8"), "mp4 bytes");
    const provenance = JSON.parse(readFileSync(join(dir, "assets", "video", "wan", "fuoco.provenance.json"), "utf-8"));
    assert.partialDeepStrictEqual(provenance, {
      binding: { when: "as a loop", model: `fal:${WAN_PROFILE_ID}` },
      provider: "fal.ai",
      endpointId: ENDPOINT,
      profileId: "wan/v2.2-a14b/image-to-video/turbo@v1",
      providerRequestId: "req-123",
      prompt: "locked camera; only the flame moves",
      imagePath: "assets/crops/fuoco.png",
      endImagePath: "assets/crops/fuoco.png",
      loop: true,
      seed: 3,
      resolution: "480p",
      estimatedCost: { amount: 0.05, currency: "USD" },
    });
  });

  it("reserves this resolution's price on the unit's ledger and settles it", async () => {
    await generate({ resolution: "580p" });
    assert.deepEqual(ledger.map((e) => e.type), ["reserved", "settled"]);
    assert.deepEqual(ledger[0]!.request, {
      capability: "video.generate", provider: "fal", model: "wan/v2.2-a14b/image-to-video/turbo@v1",
      purpose: "clip fuoco", estimate: { amount: 0.075, currency: "USD" }, binding: { when: "from the opening picture", model: `fal:${WAN_PROFILE_ID}` },
    });
    assert.partialDeepStrictEqual(ledger[1], { cost: { amount: 0.075, currency: "USD" }, basis: "estimate" });
  });

  it("refuses over budget without calling fal or writing anything", async () => {
    await assert.rejects(generate({ loop: true }, { budget: { amount: 0.09, currency: "USD" } }), /budget/);
    assert.equal(fetchMock.mock.callCount(), 0);
    assert.deepEqual(ledger, []);
    assert.equal(existsSync(join(dir, "assets", "video", "wan", "fuoco.mp4")), false);
  });

  it("releases the reservation when fal refuses the request", async () => {
    fetchMock.mock.mockImplementationOnce(async () => Response.json({ detail: "bad image" }, { status: 422 }));
    await assert.rejects(generate());
    assert.deepEqual(ledger.map((e) => e.type), ["reserved", "released"]);
  });

  it("refuses before spending: a taken name, a path outside the unit, no FAL_KEY", async () => {
    mkdirSync(join(dir, "assets", "video", "wan"), { recursive: true });
    writeFileSync(join(dir, "assets", "video", "wan", "fuoco.mp4"), "old");
    await assert.rejects(generate(), /already exists/);
    await assert.rejects(generate({ name: "x", imagePath: "../../../../secret.png" }), /escapes/);
    await assert.rejects(generate({ name: "y" }, { keys: {} }), /^Error: FAL_KEY env var not set$/);
    assert.equal(fetchMock.mock.callCount(), 0);
    assert.deepEqual(ledger, []);
  });
});
