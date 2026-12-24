// What an approval answers of the models it proves (ADR-0102), asked of a
// gateway that is listening, over HTTP, with the credentials it reads: for a
// series' episode and for a film's shot. The line it leaves reaches the
// event stream and the unit's history. No model is run: the picture and its
// record are written as the tool writes them.
import { afterEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { readLibraryPairings } from "@studio/contracts/src/model-pairings.mjs";
import { validateProductionAnswer } from "@studio/contracts/src/production-answers.mjs";
import { createFilm, createScene, createShot } from "@studio/film";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { loadConfig } from "../src/config/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const roots: string[] = [];
let gateway: GatewayInstance | undefined;
afterEach(async () => {
  await gateway?.stop();
  gateway = undefined;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
  vi.unstubAllEnvs();
});

const manifest = (id: string) => `pipeline:
  id: ${id}
  version: "1.0.0"
  stages:
    - id: still_frames
      name: Stills
      type: editorial
      asks: [still-from-prompt]
      outputs: [{ contract: pictures/, version: 1.0.0 }]
      gates: { autopilot: false, review: human, retry_on_failure: 2 }
      depends_on: []
`;

it("says what an approval proved, of an episode and of a film's shot; and why an agent's proves nothing", async () => {
  vi.stubEnv("AVG_OPERATOR_KEY_FILE", "");
  const [configDir, root] = [await mkdtemp(join(tmpdir(), "gw-pairings-config-")), await mkdtemp(join(tmpdir(), "gw-pairings-library-"))];
  roots.push(configDir, root);
  vi.stubEnv("AVG_LIBRARY_ROOT", root);
  await mkdir(join(root, "pipelines"));
  await writeFile(join(root, "pipelines", "stills.yaml"), manifest("stills"));
  await mkdir(join(root, "a-channel", "series", "a-series", "episodes", "ep001"), { recursive: true });
  createFilm(root, { slug: "a-film", title: "A film", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "a-film", slug: "010-shore", title: "The shore" });
  createShot(root, { film: "a-film", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });

  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [root] });
  config.token.file = join(configDir, "gateway-token");
  config.operatorKey.file = join(configDir, "operator-key");
  const [agent, operator] = [resolveToken(config.token), resolveOperatorKey(config.operatorKey.file)];
  gateway = await createGateway(config, agent);
  const address = await gateway.start();
  const ask = async (path: string, bearer: string, body?: object) => {
    const response = await fetch(`${address}${path}`, { headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" }, ...(body ? { method: "POST", body: JSON.stringify(body) } : {}) });
    return response.json() as Promise<any>;
  };

  // The stream, listened to before anything is decided.
  const stop = new AbortController();
  let heard = "";
  const stream = await fetch(`${address}/events`, { headers: { authorization: `Bearer ${operator}` }, signal: stop.signal });
  void (async () => { for await (const chunk of stream.body!) heard += Buffer.from(chunk as Uint8Array).toString("utf-8"); })().catch(() => undefined);

  for (const [unit, model] of [[["a-channel", "a-series", "ep001"], "comfyui:one"], [["a-film", "010-shore", "010-sky"], "comfyui:two"]] as const) {
    const dir = episodePath(root, ...unit);
    const base = `/api/channels/${unit[0]}/series/${unit[1]}/episodes/${unit[2]}`;
    await writeFile(join(dir, "pipeline.yaml"), "pipeline: stills\n");
    await mkdir(join(dir, "assets", "images"), { recursive: true });
    const claimed = await ask(`${base}/stages/still_frames/claim`, operator, {});
    expect(claimed.outcome?.status, JSON.stringify(claimed)).toBe("claimed");
    await writeFile(join(dir, "assets/images/s1.png"), model);
    await writeFile(join(dir, "assets/images/s1.png.comfyui.json"), JSON.stringify({
      binding: { role: "still-from-prompt", rule: "call", from: "workflow", provider: "comfyui", model, revision: "a".repeat(64), declared: true, where: ["own-server"] },
      gpu: { executionSeconds: 2 }, output: { sha256: createHash("sha256").update(model).digest("hex") }, createdAt: "2026-12-20T10:00:00.000Z",
    }));
    const completed = await ask(`${base}/stages/still_frames/complete`, operator, { outputs: ["assets/images/s1.png"], leaseId: claimed.outcome.leaseId });
    expect(completed.outcome?.status, JSON.stringify(completed)).toBe("awaiting_review");

    const asked = await ask(`${base}/stages/still_frames/approve`, agent, {});
    expect(asked.outcome).toMatchObject({ status: "requested" });
    expect(asked.outcome).not.toHaveProperty("pairings");
    expect(readLibraryPairings(root).pairings.some((one) => one.model === model)).toBe(false);

    const { reviewOf } = (await ask(`${base}/status`, operator)).data.stages.find((stage: { stageId: string }) => stage.stageId === "still_frames");
    const approved = await ask(`${base}/stages/still_frames/approve`, operator, { reviewOf });
    expect(validateProductionAnswer("OutcomeAnswer", approved)).toEqual([]);
    expect(approved.outcome).toMatchObject({ status: "approved", pairings: { made: [`${model} is now proven for still-from-prompt in stills's still_frames`], missing: [] } });
    expect(readLibraryPairings(root).pairings.find((one) => one.model === model)).toMatchObject({ pipeline: "stills", stage: "still_frames", evidence: { spend: { basis: "own-machine", seconds: 2 } } });
    const again = (await ask(`${base}/status`, operator)).data.stages.find((stage: { stageId: string }) => stage.stageId === "still_frames");
    expect(again.state).toBe("completed");
    await vi.waitFor(() => expect(heard).toMatch(new RegExp(`"type":"pairing-made"[^\\n]*"model":"${model}"`)), { timeout: 10_000 });
  }
  stop.abort();
  expect(existsSync(join(root, ".pairings"))).toBe(true);
}, 60_000);
