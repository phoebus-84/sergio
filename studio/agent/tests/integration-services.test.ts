/**
 * The services the studio hands an integration (ADR-0074), the real ones, on a
 * scratch library: money is spend.ts's paidCall on the unit's ledger, a path
 * is the studio's guard, a key is read as config.ts reads it. The provider is
 * a stubbed `fetch`: nothing leaves the machine, nothing is spent, no real key.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { falWork, wan22TurboImageToVideo } from "@av/fal-media";
import type { Integration, PaidOutcome, Spend, UnitServices, UnitToolCall } from "@av/integration";
import { fakeUnitCall } from "@av/integration/testing";
import type { Money, SpendCall } from "@studio/contracts/src/budget.mjs";
import { parseJournal, JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { callFor, registerIntegrations } from "../src/integration-host.js";
import { INTEGRATIONS } from "../src/integrations.generated.js";
import { guardEpisodePath } from "../src/trust-guards.js";
import { sourcePath } from "@studio/contracts/src/layout.mjs";

// What the contracts hand the host must still be what the interface promises an
// integration: a change of SpendCall or Money that breaks it fails `tsc` here,
// and this file's runs below, not a user.
type Fits<A extends B, B> = A;
export type SpendFits = Fits<SpendCall, Spend>;
export type MoneyIsMicros = Fits<Money, { currency: string; micros: number }>;

const CHANNEL = "chan";
const SERIES = "ser";
const EPISODE = "ep";
const ENDPOINT = "fal-ai/wan/v2.2-a14b/image-to-video/turbo";
const QUEUE = `https://queue.fal.run/${ENDPOINT}`;

let root: string;
let dir: string;
const saved: Record<string, string | undefined> = {};
const setEnv = (name: string, value: string | undefined) => {
  if (!(name in saved)) saved[name] = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pva-services-"));
  dir = join(root, CHANNEL, "series", SERIES, "episodes", EPISODE);
  mkdirSync(join(dir, "journal"), { recursive: true });
  mkdirSync(join(dir, "assets", "crops"), { recursive: true });
  writeFileSync(join(dir, "assets", "crops", "fuoco.png"), Buffer.from("png"));
  // Never the checkout's .env: keys come from the environment and this file only.
  setEnv("SERGIO_ENV_FILE", join(root, "studio.env"));
  setEnv("FAL_KEY", undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
    delete saved[name];
  }
  rmSync(root, { recursive: true, force: true });
});

const budget = (limitMicros: number) => writeFileSync(join(root, CHANNEL, "series", SERIES, "settings.yaml"), `budget:\n  currency: USD\n  limitMicros: ${limitMicros}\n`);
const journal = () => (existsSync(join(dir, JOURNAL_RELATIVE_PATH)) ? parseJournal(readFileSync(join(dir, JOURNAL_RELATIVE_PATH), "utf-8")) : []);

const paidTool = { name: "pva_paid", label: "Paid", description: "Pays.", unit: "budgeted" as const, parameters: { type: "object" as const, properties: {} }, execute: async () => ({ content: [], details: {} }) };
const integration: Pick<Integration, "id" | "keys"> = { id: "sample", keys: ["FAL_KEY"] };
const unitCall = (params: Record<string, unknown> = { channel: CHANNEL, series: SERIES, episode: EPISODE }, tool: typeof paidTool | (Omit<typeof paidTool, "unit"> & { unit: true }) = paidTool) =>
  callFor(integration, tool, params, { toolCallId: "c", signal: undefined, onUpdate: undefined }, root).call as UnitToolCall;
const request = { capability: "video.generate", provider: "fal", model: "some/model@v1", purpose: "clip a", estimate: { amount: 0.075, currency: "USD" } };

describe("services.models", () => {
  const asks = { "from a picture": { role: "clip-from-first-frame", files: { imagePath: "first-frame" } } };
  const own = (model: string, when = "from a picture") => unitCall(undefined, { ...paidTool, modelRoles: { asks } } as typeof paidTool).services.models.own(when, model);

  it("says, for a tool's record, the work asked, the model, and that the tool is that model's, whatever the unit chose", () => {
    writeFileSync(join(root, CHANNEL, "pipeline.yaml"), "models:\n  clip-from-first-frame: comfyui:wan22-ti2v-5b\n");
    expect(own("fal:wan/v2.2-a14b/image-to-video/turbo@v1")).toEqual({
      role: "clip-from-first-frame", rule: "tool", from: "pva_paid", provider: "fal", model: "fal:wan/v2.2-a14b/image-to-video/turbo@v1", revision: "v1", declared: true, where: ["cloud"],
    });
  });
  it("refuses a time the tool does not say it asks, a model nobody declares, and one of other work", () => {
    expect(() => own("fal:wan/v2.2-a14b/image-to-video/turbo@v1", "from nothing")).toThrow(/does not say that it asks a model "from nothing"/);
    expect(() => own("fal:nobody/declares-it@v1")).toThrow(/there is no such model/);
    expect(() => own("fal:fal-ai/flux/dev@v1")).toThrow(/it does other work/);
  });
});

describe("services.money", () => {
  it("reserves on the unit's ledger before perform, and settles at the cost the provider reports, in the ledger's micros", async () => {
    budget(1_000_000);
    const services: UnitServices = unitCall().services;
    const value = await services.money.paid(request, async (spend): Promise<PaidOutcome<string>> => {
      expect(journal().filter((e) => e.type.startsWith("spend-")).map((e) => e.type)).toEqual(["spend-reserved"]);
      spend.sending();
      return { value: "made", cost: { amount: 0.0123, currency: "USD" }, providerRequestId: "r-1" };
    });
    expect(value).toBe("made");
    const events = journal().filter((e) => e.type.startsWith("spend-"));
    expect(events.map((e) => e.type)).toEqual(["spend-reserved", "spend-settled"]);
    expect(events[0]!.data).toMatchObject({ capability: "video.generate", provider: "fal", profile: "some/model@v1", purpose: "clip a", estimate: { currency: "USD", micros: 75_000 } });
    expect(events[1]!.data).toMatchObject({ cost: { currency: "USD", micros: 12_300 }, basis: "provider", providerRequestId: "r-1" });
  });

  it("settles at the estimate when the provider reports no cost, or a cost that is not one", async () => {
    await unitCall().services.money.paid(request, async (spend) => { spend.sending(); return { value: 1, cost: { amount: -1, currency: "USD" } }; });
    expect(journal()[1]!.data).toMatchObject({ cost: { micros: 75_000 }, basis: "estimate" });
  });

  it("refuses over the budget in the ledger's own words, without performing", async () => {
    budget(50_000);
    let performed = false;
    const refused = unitCall().services.money.paid(request, async () => { performed = true; return { value: 0 }; });
    await expect(refused).rejects.toThrow("This call (about $0.075) would take the episode past its $0.05 budget: $0.00 spent, $0.00 reserved by calls still open. Raise budget.limitMicros in settings.yaml to continue");
    expect(performed).toBe(false);
    expect(journal()).toEqual([]);
  });

  it("releases what the provider refused, and charges only the unit the call names", async () => {
    await expect(unitCall().services.money.paid(request, async (spend) => { spend.sending(); spend.refused(); throw new Error("422"); })).rejects.toThrow("422");
    expect(journal().filter((e) => e.type.startsWith("spend-")).map((e) => e.type)).toEqual(["spend-reserved", "spend-released"]);
    // Another episode's ledger is untouched: the integration cannot name it.
    expect(existsSync(join(root, CHANNEL, "series", SERIES, "episodes", "other"))).toBe(false);
  });

  it("refuses a unit with no budget: a source", async () => {
    mkdirSync(sourcePath(root, CHANNEL, "src"), { recursive: true });
    const anyUnit = { ...paidTool, unit: true as const };
    const call = unitCall({ channel: CHANNEL, source: "src" }, anyUnit);
    await expect(call.services.money.paid(request, async () => ({ value: 0 }))).rejects.toThrow("pva_paid is paid, and a source has no budget");
  });
});

describe("a unit with a budget", () => {
  it("is named by channel, series and episode only: a source among the parameters is not a unit of its kind", async () => {
    mkdirSync(sourcePath(root, CHANNEL, "src"), { recursive: true });
    const call = unitCall({ channel: CHANNEL, source: "src" });
    await expect(call.services.paths.inside("a.png")).rejects.toThrow("name the episode (series and episode) or a channel source (source)");
    expect(unitCall({ channel: CHANNEL, series: SERIES, episode: EPISODE, source: "src" }).unit.dir).toBe(dir);
  });
});

describe("services.paths", () => {
  it("gives a path inside the unit, and refuses one outside it in the guard's own words", async () => {
    const paths = unitCall().services.paths;
    expect(await paths.inside("assets/crops/fuoco.png")).toBe(join(dir, "assets", "crops", "fuoco.png"));
    const outside = "../../../../secret.png";
    const today = await guardEpisodePath(root, CHANNEL, SERIES, EPISODE, outside);
    expect(today.allowed).toBe(false);
    await expect(paths.inside(outside)).rejects.toThrow(today.reason!);
    await expect(paths.inside("/etc/passwd")).rejects.toThrow(/escapes/);
  });
});

describe("services.paths and the fake's, in step", () => {
  let elsewhere: string;
  beforeEach(() => {
    elsewhere = realpathSync(mkdtempSync(join(tmpdir(), "pva-elsewhere-")));
    writeFileSync(join(elsewhere, "secret.png"), "outside");
    symlinkSync(join(elsewhere, "secret.png"), join(dir, "assets", "crops", "link.png"));
    symlinkSync(elsewhere, join(dir, "assets", "away"), "dir");
    symlinkSync(join(dir, "assets", "crops", "fuoco.png"), join(dir, "assets", "crops", "same.png"));
  });
  afterEach(() => rmSync(elsewhere, { recursive: true, force: true }));

  it("refuse the same paths, a link that leaves the unit among them, and give the same real place for the rest", async () => {
    const host = unitCall().services.paths;
    const fake = fakeUnitCall({ dir, label: "u" }).services.paths;
    for (const refused of ["../x.png", "/etc/passwd", "a/../../x", "", "assets/crops/link.png", "assets/away/secret.png", "assets/away/new.png"]) {
      await expect(host.inside(refused), refused).rejects.toThrow();
      await expect(fake.inside(refused), refused).rejects.toThrow();
    }
    for (const [allowed, real] of [
      ["assets/crops/fuoco.png", join(dir, "assets", "crops", "fuoco.png")],
      ["assets/crops/same.png", join(dir, "assets", "crops", "fuoco.png")],
      ["assets/video/new.mp4", join(dir, "assets", "video", "new.mp4")],
    ] as const) {
      expect(await host.inside(allowed), allowed).toBe(real);
      expect(await fake.inside(allowed), allowed).toBe(real);
    }
    await expect(host.inside("assets/crops/link.png")).rejects.toThrow(/symbolic link/);
    expect((await host.read("assets/crops/same.png")).toString()).toBe("png");
    expect((await fake.read("assets/crops/same.png")).toString()).toBe("png");
    await expect(host.read("assets/crops/link.png")).rejects.toThrow(/symbolic link/);
    await expect(fake.read("assets/crops/link.png")).rejects.toThrow(/symbolic link/);
  });
});

describe("services.keys", () => {
  it("gives a declared key from the environment or the studio's .env, refuses an undeclared one, and fails on a missing one as before", async () => {
    const keys = unitCall().services.keys;
    await expect(keys.get("FAL_KEY")).rejects.toThrow(/^FAL_KEY env var not set$/);
    writeFileSync(join(root, "studio.env"), "FAL_KEY=from-the-env-file\n");
    expect(await keys.get("FAL_KEY")).toBe("from-the-env-file");
    setEnv("FAL_KEY", "from-the-environment");
    expect(await keys.get("FAL_KEY")).toBe("from-the-environment");
    setEnv("ELEVENLABS_API_KEY", "not-for-this-integration");
    const undeclared = keys.get("ELEVENLABS_API_KEY");
    await expect(undeclared).rejects.toThrow("sample did not declare the key ELEVENLABS_API_KEY");
    await expect(undeclared).rejects.not.toThrow(/not-for-this-integration/);
  });

  it("reads a declared key the studio does not read from its .env only from the environment: the gateway reports on the file's names alone", async () => {
    const keys = callFor({ id: "sample", keys: ["OTHER_KEY"] }, paidTool, { channel: CHANNEL, series: SERIES, episode: EPISODE }, { toolCallId: "c", signal: undefined, onUpdate: undefined }, root).call.services.keys;
    writeFileSync(join(root, "studio.env"), "OTHER_KEY=in-the-env-file\n");
    await expect(keys.get("OTHER_KEY")).rejects.toThrow(/^OTHER_KEY env var not set$/);
    setEnv("OTHER_KEY", "in-the-environment");
    expect(await keys.get("OTHER_KEY")).toBe("in-the-environment");
  });
});

describe("a tool made from its profile (falWork), with the studio's services", () => {
  const work = falWork(wan22TurboImageToVideo, { capability: "video.generate", folder: "assets/video/made" });
  const tool = {
    name: "pva_made", label: "Made", description: "Makes.", unit: "budgeted" as const, parameters: work.parameters, price: work.price,
    modelRoles: { asks: { "from the picture": { role: "clip-from-first-frame", files: { imagePath: "first-frame" } } } },
    execute: (params: Record<string, unknown>, call: UnitToolCall) => work.make("from the picture", params, call),
  };
  let posts: string[];
  let made: { execute(id: string, params: unknown): Promise<unknown> };
  const generate = (name: string) => made.execute("c", { channel: CHANNEL, series: SERIES, episode: EPISODE, name, prompt: "x", imagePath: "assets/crops/fuoco.png" });

  beforeEach(() => {
    posts = [];
    budget(1_000_000);
    setEnv("FAL_KEY", "fal-key-for-tests");
    vi.stubGlobal("fetch", vi.fn(async (url: string, init?: { method?: string }) => {
      if (url.includes("/storage/upload/initiate")) return Response.json({ upload_url: "https://up.example/put", file_url: "https://cdn.example/in.png" });
      if (url === "https://up.example/put") return new Response("");
      if (url === QUEUE && init?.method === "POST") {
        posts.push(url);
        return Response.json({ request_id: "req-1", status_url: `${QUEUE}/requests/req-1/status`, response_url: `${QUEUE}/requests/req-1` });
      }
      if (url.endsWith("/status")) return Response.json({ status: "COMPLETED", cost: { amount: 0.03, currency: "USD" } });
      if (url.endsWith("/requests/req-1")) return Response.json({ video: { url: "https://cdn.example/out.mp4", content_type: "video/mp4" } });
      if (url === "https://cdn.example/out.mp4") return new Response(Buffer.from("\0\0\0\x18ftypisom a clip", "latin1"));
      throw new Error(`unexpected fetch ${url}`);
    }));
    registerIntegrations({ registerTool: (t: never) => { made = t; } } as never, [{ id: "made", version: "0.1.0", keys: ["FAL_KEY"], tools: [tool] }], { libraryRoot: () => root });
  });

  it("is settled at what fal says it charged, and not at the estimate", async () => {
    await generate("one");
    const [reserved, settled] = journal().filter((e) => e.type.startsWith("spend-"));
    expect(reserved!.data).toMatchObject({ estimate: { currency: "USD", micros: 100_000 } });
    expect(settled).toMatchObject({ type: "spend-settled", data: { basis: "provider", cost: { currency: "USD", micros: 30_000 } } });
  });

  it("is paid once for one name: of two calls at once the second is refused, with nothing sent or reserved for it", async () => {
    const both = await Promise.allSettled([generate("one"), generate("one")]);
    expect(both.map(({ status }) => status).sort()).toEqual(["fulfilled", "rejected"]);
    expect(String((both.find(({ status }) => status === "rejected") as PromiseRejectedResult).reason)).toMatch(/is being made by another call/);
    expect(posts).toHaveLength(1);
    expect(journal().filter((e) => e.type === "spend-reserved")).toHaveLength(1);
    await expect(generate("one")).rejects.toThrow(/already exists/);
    expect(posts).toHaveLength(1);
  });
});

describe("pva_generate_wan_video, with the studio's services", () => {
  interface Registered { execute(id: string, params: unknown, signal?: AbortSignal, onUpdate?: unknown): Promise<{ details: Record<string, unknown> }> }
  let tool: Registered;
  let reservedWhenSent: string[] | undefined;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    reservedWhenSent = undefined;
    fetchMock = vi.fn(async (url: string, init?: { method?: string }) => {
      if (url === QUEUE && init?.method === "POST") {
        reservedWhenSent = journal().map((e) => e.type);
        return Response.json({ request_id: "req-1", status_url: `${QUEUE}/requests/req-1/status`, response_url: `${QUEUE}/requests/req-1` });
      }
      if (url.endsWith("/requests/req-1/status")) return Response.json({ status: "COMPLETED" });
      if (url.endsWith("/requests/req-1")) return Response.json({ video: { url: "https://cdn.example/wan.mp4", content_type: "video/mp4" } });
      if (url === "https://cdn.example/wan.mp4") return new Response(Buffer.from("mp4 bytes"), { status: 200 });
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);
    const tools = new Map<string, Registered>();
    registerIntegrations({ registerTool: (t: Registered & { name: string }) => tools.set(t.name, t) } as never, INTEGRATIONS, { libraryRoot: () => root });
    tool = tools.get("pva_generate_wan_video")!;
  });

  const generate = (extra: Record<string, unknown> = {}) => tool.execute("call-1", {
    channel: CHANNEL, series: SERIES, episode: EPISODE, name: "fuoco", prompt: "only the flame moves", imagePath: "assets/crops/fuoco.png", ...extra,
  });

  it("is reserved before the request leaves and settled after, at the price of the resolution asked for", async () => {
    budget(1_000_000);
    setEnv("FAL_KEY", "fal-key-for-tests");
    await generate({ resolution: "580p" });
    expect(reservedWhenSent).toEqual(["spend-reserved"]);
    const events = journal().filter((e) => e.type.startsWith("spend-"));
    expect(events.map((e) => e.type)).toEqual(["spend-reserved", "spend-settled"]);
    expect(events[0]!.data).toMatchObject({ capability: "video.generate", provider: "fal", profile: "wan/v2.2-a14b/image-to-video/turbo@v1", purpose: "clip fuoco", estimate: { currency: "USD", micros: 75_000 } });
    expect(events[1]!.data).toMatchObject({ cost: { micros: 75_000 } });
    expect(readFileSync(join(dir, "assets", "video", "wan", "fuoco.mp4"), "utf-8")).toBe("mp4 bytes");
  });

  it("is refused over the budget, outside the unit and without its key, before fal is called", async () => {
    budget(90_000);
    setEnv("FAL_KEY", "fal-key-for-tests");
    await expect(generate()).rejects.toThrow(/budget/);
    await expect(generate({ imagePath: "../../../../secret.png" })).rejects.toThrow(/escapes library root/);
    setEnv("FAL_KEY", undefined);
    await expect(generate()).rejects.toThrow(/^FAL_KEY env var not set$/);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(journal()).toEqual([]);
  });

  it("writes neither the clip nor its provenance through a link out placed at their names (#280)", async () => {
    budget(1_000_000);
    setEnv("FAL_KEY", "fal-key-for-tests");
    const elsewhere = realpathSync(mkdtempSync(join(tmpdir(), "pva-elsewhere-")));
    try {
      const videoDir = join(dir, "assets", "video", "wan");
      mkdirSync(videoDir, { recursive: true });
      for (const [name, file] of [["clip", "fuoco.mp4"], ["record", "fuoco.provenance.json"]] as const) {
        symlinkSync(join(elsewhere, name), join(videoDir, file));
        await expect(generate()).rejects.toThrow(/symbolic link/);
        rmSync(join(videoDir, file));
      }
      expect(existsSync(join(elsewhere, "clip"))).toBe(false);
      expect(existsSync(join(elsewhere, "record"))).toBe(false);
      expect(journal()).toEqual([]);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });

  it("sends no byte of a file outside the library that a link in the unit leads to (#280)", async () => {
    budget(1_000_000);
    setEnv("FAL_KEY", "fal-key-for-tests");
    const elsewhere = mkdtempSync(join(tmpdir(), "pva-elsewhere-"));
    try {
      const secret = Buffer.from("the bytes of a file outside the library");
      writeFileSync(join(elsewhere, "secret.png"), secret);
      symlinkSync(join(elsewhere, "secret.png"), join(dir, "assets", "crops", "link.png"));
      symlinkSync(elsewhere, join(dir, "assets", "away"), "dir");
      await expect(generate({ imagePath: "assets/crops/link.png" })).rejects.toThrow(/symbolic link/);
      await expect(generate({ imagePath: "assets/away/secret.png" })).rejects.toThrow(/symbolic link/);
      await expect(generate({ endImagePath: "assets/crops/link.png" })).rejects.toThrow(/symbolic link/);
      const sent = fetchMock.mock.calls.map(([, init]) => String((init as { body?: unknown } | undefined)?.body ?? "")).join("\n");
      expect(sent).not.toContain(secret.toString("base64"));
      expect(sent).not.toContain(secret.toString());
      expect(fetchMock).not.toHaveBeenCalled();
      expect(journal()).toEqual([]);
    } finally {
      rmSync(elsewhere, { recursive: true, force: true });
    }
  });
});
