import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { TunnelPool } from "@av/machines";
import { registerPipelineTools } from "../src/pipeline-tools.js";
import { setMachineDeps } from "../src/machines.js";

/**
 * Registration-shape smoke test, following the pattern in
 * blender-tools.test.ts: a fake ExtensionAPI that just records what
 * `registerTool` was called with, so the tool schemas can be inspected
 * without a real Pi runtime or gateway.
 */
describe("pipeline tools", () => {
  function register() {
    const registerTool = vi.fn();
    registerPipelineTools({ registerTool } as never);
    const byName = new Map(registerTool.mock.calls.map((call: any) => [call[0].name, call[0]]));
    return byName;
  }

  it("registers all ten pipeline tools, including claim and complete", () => {
    const byName = register();
    expect([...byName.keys()]).toEqual([
      "pva_snapshot",
      "pva_run_stage",
      "pva_claim_stage",
      "pva_complete_stage",
      "pva_run_pipeline",
      "pva_check_staleness",
      "pva_plan_rerun",
      "pva_request_approval",
      "pva_budget_status",
      "pva_journal",
    ]);
  });

  it("there is no pva_approve tool", () => {
    const byName = register();
    expect([...byName.keys()]).not.toContain("pva_approve");
  });

  it("requires leaseId on pva_complete_stage — omitting it must not validate", () => {
    const byName = register();
    const tool = byName.get("pva_complete_stage");
    const required: string[] = tool.parameters.required ?? [];
    expect(required).toContain("leaseId");
  });

  it("pva_plan_rerun's mode union matches RerunMode, not the old rerun-affected typo", () => {
    const byName = register();
    const tool = byName.get("pva_plan_rerun");
    const modeSchema = tool.parameters.properties.mode;
    // Optional wraps the union — pull the literal values out of whichever
    // shape typebox produced (anyOf branches carry the `const`).
    const literals = (modeSchema.anyOf ?? [modeSchema]).map((branch: any) => branch.const);
    expect(literals.sort()).toEqual([
      "full-rebuild",
      "rerun-affected-downstream",
      "rerun-selected",
      "retry-current",
    ]);
    expect(literals).not.toContain("rerun-affected");
  });

  it("pva_check_staleness says what a stale stage costs: its dependents cannot run", () => {
    // It used to say "not implemented" — the route behind it answered [] to
    // everyone. It reads the status projection now, and the description has
    // to carry the consequence, because that is what the producer acts on.
    const byName = register();
    const tool = byName.get("pva_check_staleness");
    expect(tool.description).not.toMatch(/not implemented/i);
    expect(tool.description).toMatch(/cannot run until that stage has run again/);
  });

  it("pva_check_staleness says it reads the stages' state from status, and what it does not see (#212)", () => {
    const byName = register();
    const tool = byName.get("pva_check_staleness");
    expect(tool.description).not.toMatch(/not implemented/i);
    expect(tool.description).toMatch(/status/);
    expect(tool.description).toMatch(/\/takes/);
  });

  it("pva_run_stage and pva_run_pipeline no longer claim they run every stage", () => {
    const byName = register();
    expect(byName.get("pva_run_stage").description).toMatch(/blocked/i);
    expect(byName.get("pva_run_pipeline").description).toMatch(/stopping at the first stage/i);
  });
});

/**
 * Wire-level tests: what actually crosses the HTTP boundary.
 *
 * The schema tests above pin the typebox shape, but that is only half of
 * each tool — `execute` builds the URL and body independently of the
 * declared schema, and nothing checks those match. A dropped `leaseId` in
 * the POST body, or a misspelled path segment, typechecks cleanly and
 * passes every schema-only assertion; it only breaks at runtime against a
 * real gateway. These tests stub `global.fetch` (the one seam
 * `createClient` in pipeline-tools.ts actually calls through) and assert on
 * the request it was given.
 */
describe("pipeline tools — wire calls", () => {
  const ref = { channel: "chan", series: "ser", episode: "ep1" };

  function register() {
    const registerTool = vi.fn();
    registerPipelineTools({ registerTool } as never);
    const byName = new Map(registerTool.mock.calls.map((call: any) => [call[0].name, call[0]]));
    return byName;
  }

  function stubFetch(responseBody: unknown) {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => responseBody,
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("pva_journal asks a bounded page and the page before an event, as the gateway takes them (#228)", async () => {
    const tool = register().get("pva_journal");
    const limit = tool.parameters.properties.limit;
    expect([limit.type, limit.minimum, limit.maximum, limit.default]).toEqual(["integer", 1, 200, 50]);
    expect(tool.parameters.properties.before.type).toBe("string");

    const fetchMock = stubFetch({ unit: "chan/ser/ep1", events: [], earlier: null, malformed: 0 });
    await tool.execute("call-1", { ...ref, limit: 20, before: "evt_01KCAW2Q000000000000000001", eventType: "take-selected" }, undefined, vi.fn(), undefined);
    const url = new URL(fetchMock.mock.calls[0][0]);
    expect(url.pathname).toBe("/api/channels/chan/series/ser/episodes/ep1/journal");
    expect(Object.fromEntries(url.searchParams)).toEqual({ type: "take-selected", limit: "20", before: "evt_01KCAW2Q000000000000000001" });
  });

  // The staleness route always answered that nothing was stale (#212). It is
  // gone: the stages' state, stale with why, is the status route's.
  it("pva_check_staleness reads the status route and names each stale stage with why (#212)", async () => {
    const fetchMock = stubFetch({
      ok: true,
      data: {
        pipeline: "narrated", source: "journal",
        stages: [
          { stageId: "script", name: "Script", status: "completed", state: "completed", dependsOn: [] },
          { stageId: "narration", name: "Narration", status: "completed", state: "stale", stateReason: "script re-ran since this stage ran", stateReasonCode: "stale", dependsOn: ["script"] },
          { stageId: "render", name: "Render", status: "completed", state: "stale", stateReason: "narration is stale", stateReasonCode: "stale", dependsOn: ["narration"] },
        ],
      },
    });
    const tool = register().get("pva_check_staleness");

    const result = await tool.execute("call-1", ref, undefined, vi.fn(), undefined);

    const [url] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/api\/channels\/chan\/series\/ser\/episodes\/ep1\/status$/);
    expect(fetchMock.mock.calls.some(([u]: any[]) => String(u).endsWith("/staleness"))).toBe(false);
    expect(result.details.staleness).toEqual({
      stale: [
        { stageId: "narration", reason: "script re-ran since this stage ran" },
        { stageId: "render", reason: "narration is stale" },
      ],
    });
    expect(result.content[0].text).toMatch(/2 stale stage\(s\)/);
    expect(result.content[0].text).toMatch(/narration: script re-ran since this stage ran/);
  });

  it("pva_check_staleness says which stages each stale stage holds, as the status says (#169)", async () => {
    stubFetch({
      ok: true,
      data: {
        pipeline: "narrated", source: "journal",
        stages: [
          { stageId: "script", name: "Script", status: "completed", state: "completed", dependsOn: [] },
          { stageId: "narration", name: "Narration", status: "completed", state: "stale", stateReason: "\"narration\" is stale: an upstream stage changed after it ran", stateReasonCode: "stale", dependsOn: ["script"], holds: ["render"] },
          { stageId: "render", name: "Render", status: "pending", state: "blocked", stateReason: "\"render\" cannot run: \"narration\" is stale: an upstream stage changed after it ran; run \"narration\" again first", stateReasonCode: "stale-upstream", dependsOn: ["narration"] },
        ],
      },
    });
    const result = await register().get("pva_check_staleness").execute("call-1", ref, undefined, vi.fn(), undefined);
    expect(result.details.staleness).toEqual({
      stale: [{ stageId: "narration", reason: "\"narration\" is stale: an upstream stage changed after it ran", holds: ["render"] }],
    });
    expect(result.content[0].text).toMatch(/narration: .*; holds render until it has run again/);
  });

  it("pva_check_staleness says nothing is stale only when status says so", async () => {
    stubFetch({ ok: true, data: { pipeline: "narrated", source: "journal", stages: [{ stageId: "script", name: "Script", status: "completed", state: "completed", dependsOn: [] }] } });
    const result = await register().get("pva_check_staleness").execute("call-1", ref, undefined, vi.fn(), undefined);
    expect(result.details.staleness).toEqual({ stale: [] });
    expect(result.content[0].text).toMatch(/No stage is stale/);
  });

  it("a refusal names its code and says the gateway's message, not only the status (ADR-0078)", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: false,
      status: 404,
      statusText: "Not Found",
      json: async () => ({ error: "EPISODE_NOT_FOUND", message: "There is no episode ep1 in the series ser.", correlationId: "c-1", details: { level: "episode", unit: "chan/ser/ep1" } }),
    }));
    const result = await register().get("pva_journal").execute("call-1", ref, undefined, vi.fn(), undefined);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toBe("Journal read failed: Gateway 404 EPISODE_NOT_FOUND: There is no episode ep1 in the series ser.");
  });

  it("pva_check_staleness passes on a status the gateway refused", async () => {
    stubFetch({ ok: false, error: { code: "PIPELINE_INVALID", message: "the pipeline does not parse" } });
    const result = await register().get("pva_check_staleness").execute("call-1", ref, undefined, vi.fn(), undefined);
    expect(result.isError).toBe(true);
    expect(result.content[0].text).toMatch(/the pipeline does not parse/);
  });

  it("pva_claim_stage posts to the claim route with the exact path segments", async () => {
    const fetchMock = stubFetch({ ok: true, outcome: { stageId: "brief", status: "claimed", leaseId: "lease-1" } });
    const tool = register().get("pva_claim_stage");

    await tool.execute("call-1", { ...ref, stageId: "brief" }, undefined, vi.fn(), undefined);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(
      /\/api\/channels\/chan\/series\/ser\/episodes\/ep1\/stages\/brief\/claim$/,
    );
    expect(init.method).toBe("POST");
    expect(JSON.parse(init.body)).toEqual({ dryRun: false });
  });

  it("pva_claim_stage asks for a rerun only when told to (#235)", async () => {
    const fetchMock = stubFetch({ ok: true, outcome: { stageId: "brief", status: "claimed", claimKind: "rerun" } });
    const tool = register().get("pva_claim_stage");

    await tool.execute("call-1", { ...ref, stageId: "brief", rerun: true }, undefined, vi.fn(), undefined);

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ dryRun: false, rerun: true });
  });

  it("pva_claim_stage's URL breaks if the path segment is wrong (guards against a route typo)", async () => {
    const fetchMock = stubFetch({ ok: true, outcome: {} });
    const tool = register().get("pva_claim_stage");

    await tool.execute("call-1", { ...ref, stageId: "brief" }, undefined, vi.fn(), undefined);

    const [url] = fetchMock.mock.calls[0];
    // A misspelled segment like "claim-wrong-path" must NOT match this.
    expect(url).not.toMatch(/claim-wrong-path/);
    expect(url.endsWith("/stages/brief/claim")).toBe(true);
  });

  it("pva_complete_stage sends leaseId in the POST body on success", async () => {
    const fetchMock = stubFetch({ ok: true, outcome: { stageId: "brief", status: "completed" } });
    const tool = register().get("pva_complete_stage");

    await tool.execute(
      "call-1",
      { ...ref, stageId: "brief", leaseId: "lease-abc", outputs: ["brief.md"] },
      undefined,
      vi.fn(),
      undefined,
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/stages\/brief\/complete$/);
    expect(init.method).toBe("POST");
    const body = JSON.parse(init.body);
    expect(body.leaseId).toBe("lease-abc");
    expect(body.outputs).toEqual(["brief.md"]);
  });

  it("pva_complete_stage sends leaseId in the POST body on a failure report too", async () => {
    const fetchMock = stubFetch({ ok: true, outcome: { stageId: "brief", status: "failed" } });
    const tool = register().get("pva_complete_stage");

    await tool.execute(
      "call-1",
      { ...ref, stageId: "brief", leaseId: "lease-abc", failed: true, error: "model timed out" },
      undefined,
      vi.fn(),
      undefined,
    );

    const [, init] = fetchMock.mock.calls[0];
    const body = JSON.parse(init.body);
    expect(body.leaseId).toBe("lease-abc");
    expect(body.failed).toBe(true);
    expect(body.error).toBe("model timed out");
  });

  it("pva_request_approval posts to the approve route and reports a request, not a grant", async () => {
    const fetchMock = stubFetch({
      ok: true,
      outcome: { stageId: "script", status: "requested", reason: "the operator must approve this stage" },
    });
    const tool = register().get("pva_request_approval");

    const result = await tool.execute("call-1", { ...ref, stageId: "script" }, undefined, vi.fn(), undefined);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toMatch(/\/stages\/script\/approve$/);
    expect(init.method).toBe("POST");
    expect(result.content[0].text).toMatch(/requested/);
  });

  // avg-qr4.3 final review, M1: the tool posted `{ note }` to /approve, which
  // the service read as `approved` — on a `review: skill` stage, Pi's
  // "request" was a grant. It now says what it means.
  it("pva_request_approval sends request: true, with or without a note", async () => {
    const fetchMock = stubFetch({ ok: true, outcome: { stageId: "qa", status: "requested" } });
    const tool = register().get("pva_request_approval");

    await tool.execute("call-1", { ...ref, stageId: "qa", note: "scene 3 looks off" }, undefined, vi.fn(), undefined);
    await tool.execute("call-2", { ...ref, stageId: "qa" }, undefined, vi.fn(), undefined);

    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ request: true, note: "scene 3 looks off" });
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ request: true });
  });
});

/**
 * pva_budget_status's one line on rented machines (ADR-0060): the agent
 * cannot list, stop or settle them (that is `sergio machines`, the
 * operator's), so the budget says when one needs the operator and which
 * command to ask for. Read from the library's files only: no provider is
 * ever asked.
 */
describe("pva_budget_status: rented machines that need the operator", () => {
  let root: string;
  let asked: string[];
  const saved: Record<string, string | undefined> = {};
  const hours = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();

  function budgetStatus(params: Record<string, string> = {}) {
    const registerTool = vi.fn();
    registerPipelineTools({ registerTool } as never);
    const tool = registerTool.mock.calls.map((c: any) => c[0]).find((t: any) => t.name === "pva_budget_status");
    return tool.execute("call-1", params, undefined, vi.fn(), undefined) as Promise<{ content: { text: string }[]; details: { budget: Record<string, unknown> }; isError?: boolean }>;
  }

  function lease(id: string, process: { pid: number; host: string } | null, started = hours(2)) {
    mkdirSync(join(root, ".render", "leases"), { recursive: true });
    writeFileSync(join(root, ".render", "leases", `cloud-gpu-${id}.json`), JSON.stringify({
      machine: "cloud-gpu", provider: "runpod", id, type: "GPU-A", pricePerHour: 0.72, started, maxSeconds: 21_600,
      ...(process ? { meta: { process } } : {}),
    }));
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pva-budget-machines-"));
    for (const name of ["AVG_LIBRARY_ROOT", "AVG_MACHINES"]) saved[name] = process.env[name];
    process.env.AVG_LIBRARY_ROOT = root;
    delete process.env.AVG_MACHINES;
    mkdirSync(join(root, ".render"), { recursive: true });
    writeFileSync(join(root, ".render", "machines.json"), JSON.stringify({
      machines: {
        "cloud-gpu": { provision: { provider: "runpod", gpuTypes: ["GPU-A"], image: "runpod/pytorch:1.0.2", diskGb: 30, maxPerHour: 1 }, roles: { "heavy-gpu": {} } },
        "cloud-render": { provision: { provider: "aws", type: "c8a.24xlarge", market: "spot", image: "auto", region: "us-east-1", user: "ubuntu", securityGroups: ["sg-0abc"], maxPerHour: 2 }, roles: { remotion: {} } },
      },
    }));
    // every provider call is recorded, and none is expected
    asked = [];
    setMachineDeps({
      exec: async () => ({ code: 0, stdout: "", stderr: "" }), pool: new TunnelPool(),
      rent: {
        deps: {
          fetch: async (url) => { asked.push(url); throw new Error("no provider here"); },
          run: async (program, args) => { asked.push([program, ...args].join(" ")); throw new Error("no provider here"); },
        },
      },
    });
  });

  afterEach(() => {
    setMachineDeps();
    vi.unstubAllGlobals();
    for (const [name, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });

  it("says nothing about machines when nothing is left, nothing to settle and no retired image bills", async () => {
    const result = await budgetStatus();
    expect(result.isError).toBeFalsy();
    expect(result.details.budget.scope).toBe("library");
    expect(result.details.budget).not.toHaveProperty("machines");
    expect(result.content[0]!.text).not.toMatch(/sergio machines/);
  });

  it("a lease left, a stop not settled and a retired image that bills: one line, the command named for the operator, no provider asked", async () => {
    const dead = spawnSync(process.execPath, ["-e", "0"]).pid!;
    lease("pod-9", { pid: dead, host: hostname() });
    // another studio process that still runs may be using its machine: not the operator's yet
    lease("pod-live", { pid: process.ppid, host: hostname() });
    mkdirSync(join(root, ".render", "unsettled"), { recursive: true });
    writeFileSync(join(root, ".render", "unsettled", "pod-3.json"), JSON.stringify({
      lease: { machine: "cloud-gpu", provider: "runpod", id: "pod-3", type: "GPU-A", pricePerHour: 0.72, started: hours(3), meta: { spend: { ledger: "chan/series/ser/episodes/ep1", episode: { channel: "chan", series: "ser", episode: "ep1" }, reserveId: "res-3", unit: "chan/ser/ep1" } } },
      report: { seconds: 100, cost: 0.02 }, at: hours(1),
    }));
    writeFileSync(join(root, ".render", "images.json"), JSON.stringify({ version: 1, images: [], retired: [{
      provider: "aws", place: "us-east-1", recipe: "remotion", image: "ami-0old0000001", fingerprint: "sha256:old", built: "2026-11-01T00:00:00Z", sizeGb: 30, retired: "2026-11-28T10:00:00Z", why: "replaced",
    }] }));

    const result = await budgetStatus();
    const line = result.details.budget.machines as string;
    expect(line).toMatch(/^A rented machine may still be running: lease pod-9 \(cloud-gpu, up 2 h, about \$1\.44 so far\)/);
    expect(line).not.toContain("pod-live");
    expect(line).toContain("a stopped machine's cost is not settled yet (lease pod-3)");
    expect(line).toContain("a retired prepared image still bills (ami-0old0000001, about $1.50 a month)");
    expect(line).toMatch(/You cannot stop or delete these: tell the operator, and ask them to run `sergio machines`, then `sergio machines stop pod-9`, `sergio machines stop pod-3`, `sergio machines delete-retired cloud-render`\.$/);
    expect(JSON.parse(result.content[0]!.text).machines).toBe(line);
    expect(asked).toEqual([]);
  });

  it("a lease of an older studio, which names no process, may be left: said too; and the episode's budget says it as well", async () => {
    lease("pod-old", null);
    const library = await budgetStatus();
    expect(library.details.budget.machines).toMatch(/^A rented machine may still be running: lease pod-old .*`sergio machines stop pod-old`/);

    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ limitMicros: 5_000_000, spentMicros: 0 }) }));
    const episode = await budgetStatus({ channel: "chan", series: "ser", episode: "ep1" });
    expect(episode.details.budget).toMatchObject({ limitMicros: 5_000_000, machines: expect.stringMatching(/lease pod-old/) });
    expect(asked).toEqual([]);
  });
});
