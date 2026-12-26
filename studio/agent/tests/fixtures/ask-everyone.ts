// Run by a runtime of its own (bun, node) in a folder the test made: asks each
// provider once, as the engine does, and prints what became of each. Whatever
// is not on this machine is written down and not asked, and so is whatever is
// on it and not the test's own: a person's gateway or voice worker may listen
// where the engine looks by default.
import "@av/start-environment";
import { readFileSync } from "node:fs";
import { awsProvisioner, runpodProvisioner, type AwsProvision, type RunPodProvision } from "@av/machines";
import { createFalClient, HYPER3D_CLIPS_ENDPOINT } from "@av/fal-media";
import { createAtlasClient } from "@av/worldlabs-atlas";
import { gatewayOf, resolveConfig } from "../../src/config.js";
import { atlasClientEnv } from "../../src/location-tools.js";
import { holdingStart } from "../../src/start-door.js";

const real = globalThis.fetch;
const elsewhere: string[] = [];
const strangers: string[] = [];
const OWN = new Set([process.env.TEST_OWN_ADDRESS, process.env.TEST_OWN_GATEWAY].flatMap((one) => (one ? [new URL(one).port] : [])));
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const { hostname, host, port } = new URL(input instanceof Request ? input.url : String(input));
  if (hostname === "localhost" || hostname === "127.0.0.1") {
    if (OWN.has(port)) return real(input, init);
    strangers.push(host);
    throw new Error("not asked: on this machine, and not the test's");
  }
  elsewhere.push(hostname);
  throw new Error("not asked: not on this machine");
}) as typeof fetch;

const GPU: RunPodProvision = { provider: "runpod", gpuTypes: ["GPU-A"], image: "x", diskGb: 20, maxPerHour: 1 };
const CPU: AwsProvision = { provider: "aws", type: "c8a.large", region: "eu-north-1", user: "ubuntu", securityGroups: ["sg-0a"], pricePerHour: 0.5, maxPerHour: 1 };
const quick = { sleep: async () => undefined, requestTimeoutMs: 2_000 };

let tool: { execute: () => Promise<unknown> } | undefined;
holdingStart({ registerTool: (one: never) => void (tool = one) }).registerTool({ execute: async () => real(process.env.TEST_OWN_ADDRESS!, { headers: { Authorization: "made-up" } }) } as never);

/** Sergio's own registration, as a harness loads it, where it is asked for: loading it is most of what this takes. */
const tools = new Map<string, { execute: (...args: unknown[]) => Promise<unknown> }>();
const starts: ((event: unknown, ctx: unknown) => unknown)[] = [];
if (process.env.TEST_SERGIO || process.env.TEST_SESSION) {
  await (await import("../../extensions/index.js")).default(new Proxy({}, { get: (_, name) => (
    name === "registerTool" ? (one: { name: string; execute: (...args: unknown[]) => Promise<unknown> }) => void tools.set(one.name, one)
    : name === "on" ? (event: string, act: (event: unknown, ctx: unknown) => unknown) => void (event === "session_start" && starts.push(act))
    : () => undefined) }) as never);
}

const asks: Record<string, () => Promise<unknown>> = {
  "runpod list": () => runpodProvisioner(quick).list(GPU),
  "runpod start": () => runpodProvisioner(quick).start(GPU, { machine: "gpu", publicKey: "k" }),
  "runpod stop": () => runpodProvisioner(quick).stop({ id: "pod1" }, GPU),
  "aws list": () => awsProvisioner(quick).list(CPU),
  "aws start": () => awsProvisioner(quick).start(CPU, { machine: "cpu", publicKey: "k" }),
  "aws stop": () => awsProvisioner(quick).stop({ id: "i-0abc", region: "eu-north-1", started: "2020-01-01T00:00:00.000Z" }, CPU),
  atlas: async () => createAtlasClient({ env: await atlasClientEnv(), sleeper: { sleep: async () => undefined } }).getAsset("asset"),
  fal: async () => createFalClient("made-up").lookup(HYPER3D_CLIPS_ENDPOINT),
  gateway: async () => {
    const { url, token } = gatewayOf(await resolveConfig());
    return fetch(`${url}/api/channels`, { headers: { Authorization: `Bearer ${token}` } });
  },
  "a tool": () => tool!.execute(),
  ...(process.env.TEST_SESSION ? {
    // what Sergio does by itself as a harness starts, for as long as it takes to ask
    "a session's start": async () => {
      const ctx = { ui: new Proxy({}, { get: () => () => undefined }), cwd: process.cwd(), hasUI: false };
      for (const act of starts) await act({}, ctx);
      const { checkServiceHealth } = await import("../../src/config.js");
      await checkServiceHealth(await resolveConfig());
    },
    pva_channels: () => tools.get("pva_channels")!.execute("call", {}, undefined, undefined, {}),
    pva_journal: () => tools.get("pva_journal")!.execute("call", { channel: "c", series: "s", episode: "e" }, undefined, undefined, {}),
  } : {}),
  ...(process.env.TEST_SERGIO ? {
    "a tool of Sergio's": () => tools.get("pva_probe_media")!.execute("call", {}, undefined, undefined, {}),
    "a tool that reads": () => tools.get("pva_list_skills")!.execute("call", {}, undefined, undefined, {}),
  } : {}),
};
const said: Record<string, string> = {};
for (const [name, ask] of Object.entries(asks)) {
  if (process.env.TEST_SESSION && !/^(a session|pva_)/.test(name)) continue;
  said[name] = await ask().then(() => "answered", (e: unknown) => (e instanceof Error ? e.message : String(e)));
}
const ran = (() => {
  try {
    return readFileSync(process.env.TEST_AWS_RAN!, "utf-8").trim().split("\n");
  } catch {
    return [];
  }
})();
process.stdout.write(`\n${JSON.stringify({ runtime: process.versions.bun ? "bun" : "node", said, elsewhere, strangers, ran })}\n`);
process.exit(0);
