/** No sentence the studio says of an address says the user or the password it carries (ADR-0114). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createAtlasClient } from "@av/worldlabs-atlas";
import { voiceWorkerStatus } from "../src/capability-status.js";
import { comfyUiEndpointOn, comfyUiSpeechStatus } from "../src/comfyui-speech.js";
import { resolveConfig } from "../src/config.js";
import { holdingStart } from "../src/start-door.js";
import { machinesCapabilities, machinesReport } from "../src/machines.js";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "shown-"));
  mkdirSync(join(root, ".render"));
  vi.stubEnv("AVG_LIBRARY_ROOT", root);
  vi.stubEnv("SERGIO_ENV_FILE", join(root, "none"));
  // as Node's own, which says the address it would not ask
  vi.stubGlobal("fetch", async (url: string) => { throw new TypeError(`Request cannot be constructed from a URL that includes credentials: ${url}`); });
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(root, { recursive: true, force: true });
});

const told = async (ask: () => unknown): Promise<string> => {
  try {
    return JSON.stringify(await ask());
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
};

it("a tool's own error neither, whoever made it", async () => {
  let tool: { execute: () => Promise<unknown> } | undefined;
  holdingStart({ registerTool: (one: never) => void (tool = one) }).registerTool({ execute: () => fetch("http://someone:s3cret@own.example/synthesize") } as never);
  await expect(tool!.execute()).rejects.toThrow(/credentials: http:\/\/own\.example\/synthesize$/);
});

it.each(["http://someone:s3cret@own.example:8188", "https://someone:s3/cret@own.example", "ftp://someone:s3cret@own.example"])("%s", async (address) => {
  vi.stubEnv("AVG_COMFYUI_URL", address);
  vi.stubEnv("AVG_TTS_WORKER_URL", address);
  const said = [
    await told(() => voiceWorkerStatus(address)),
    await told(() => comfyUiSpeechStatus(root)),
    await told(async () => (await resolveConfig()).diagnostics),
    await told(() => createAtlasClient({ env: { WLT_API_KEY: "made-up", WLT_API_BASE_URL: address.replace("https", "http") } })),
  ];
  if (URL.canParse(address) && address.startsWith("http")) {
    vi.stubEnv("AVG_COMFYUI_URL", undefined);
    writeFileSync(join(root, ".render", "machines.json"), JSON.stringify({ machines: { box: { ssh: "-", roles: {} } } }).replace('"ssh":"-","roles":{}', `"ssh":"box","roles":{"comfyui":{"url":${JSON.stringify(address)}}}`));
    said.push(await told(() => comfyUiEndpointOn(root, "box")), await told(() => comfyUiSpeechStatus(root)));
    const { setMachineDeps } = await import("../src/machines.js");
    setMachineDeps({ exec: async () => ({ code: 255, stdout: "", stderr: "no" }) });
    said.push(await told(async () => machinesCapabilities(await machinesReport(root))));
    setMachineDeps();
  }
  // The scratch folder has a random name, which can have any of these in it.
  for (const one of said) expect(one.replaceAll(basename(root), "")).not.toMatch(/s3|cret|someone/);
  expect(said.filter((one) => one.includes("own.example")).length).toBeGreaterThanOrEqual(3);
});
