/** What is made for a run is kept, or said, whatever fails after (ADR-0088). */

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { answeringFor, fetchOwed, filesIn } from "../src/paid-work.js";
import { includedCall, paidCall } from "../src/spend.js";
import { putInUnit, withStaging } from "../src/unit-writes.js";

const REF = { channel: "kitchen", series: "basics", episode: "one" };
let root: string;
let dir: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "pva-paid-"));
  dir = join(root, "kitchen/series/basics/episodes/one");
  mkdirSync(dir, { recursive: true });
});
afterEach(() => { vi.unstubAllGlobals(); rmSync(root, { recursive: true, force: true }); });

const pay = <T>(value: T, more: { providerRequestId?: string } = {}) => paidCall({ libraryRoot: root, ...REF },
  { capability: "image.generate", provider: "fake", model: "m", purpose: "image s1", estimate: { estimate: { currency: "USD", micros: 1 }, priced: true, profile: "m" } },
  async (spend) => { spend.sending(); return { value, ...more }; });
const failure = async (work: () => Promise<unknown>): Promise<string> => {
  try { await answeringFor(work); } catch (error) { return (error as Error).message; }
  throw new Error("it did not fail");
};

it("an answer that is only words, the timing of a voice, is kept as it was given", async () => {
  const said = await failure(async () => { await pay({ words: [{ text: "ciao", start: 0 }] }); throw new Error("it broke"); });
  const at = /image-s1\.answer\.json, made for image s1, is kept at (\S+)/.exec(said)?.[1];
  expect(JSON.parse(readFileSync(at!, "utf-8"))).toEqual({ words: [{ text: "ciao", start: 0 }] });
});

it("what was put in the unit is not kept twice; what was fetched and not put is; what was not fetched is said with its address", async () => {
  vi.stubGlobal("fetch", async (url: string) => new Response(`from ${url}`));
  const outputs = ["a", "b", "c"].map((name) => ({ url: `https://cdn.example/${name}.mp4` }));
  const said = await failure(async () => {
    await pay({ outputs }, { providerRequestId: "req-1" });
    await putInUnit(root, dir, [{ path: join(dir, "assets/a.mp4"), content: await fetchOwed(outputs[0]!.url) }]);
    await fetchOwed(outputs[1]!.url);
    throw new Error("it broke");
  });
  expect(said).not.toMatch(/\ba\.mp4/);
  expect(said).toMatch(/b\.mp4, made for image s1, is kept at \S+1\.mp4/);
  expect(said).toContain("c.mp4 is NOT kept, it was not fetched: fetch it again from https://cdn.example/c.mp4 (request req-1)");
});

it("a request that was sent and broken off is said by its id, and one that was refused is not", async () => {
  const breaks = (refuse: boolean) => failure(() => paidCall({ libraryRoot: root, ...REF },
    { capability: "video.generate", provider: "fake", model: "m", purpose: "clip c1", estimate: { estimate: { currency: "USD", micros: 1 }, priced: true, profile: "m" } },
    async (spend) => { spend.sending(); if (refuse) spend.refused(); throw Object.assign(new Error("cancelled"), { requestId: "req-9" }); }));
  expect(await breaks(false)).toMatch(/clip c1 is NOT kept, and may have been made and charged: ask the provider for it again by its request, req-9/);
  expect(await breaks(true)).toBe("cancelled");
});

it("a signed address is not said where the request is enough: an answer is kept for ever", async () => {
  const said = await failure(async () => { await pay({ url: "https://store.example/x.glb?X-Signature=secret" }, { providerRequestId: "req-2" }); throw new Error("it broke"); });
  expect(said).toContain("by its request, req-2");
  expect(said).not.toContain("secret");
});

it("an error names a signed address nowhere: not in its stack, nor in what caused it", async () => {
  const address = "https://store.example/x.glb?sig=secret";
  vi.stubGlobal("fetch", async () => { throw new TypeError(`cannot reach ${address}`, { cause: new Error(`refused: ${address}`) }); });
  const error = await answeringFor(async () => {
    await pay({ url: address });
    await fetchOwed(address).catch((cause: unknown) => { throw new Error(`not downloaded from ${address}`, { cause }); });
  }).then(() => undefined, (e: Error) => e);
  const all: string[] = [];
  for (let at = error; at; at = at.cause as Error | undefined) all.push(at.message, String(at.stack));
  expect(all).toHaveLength(6);
  expect(all.join("\n")).not.toContain("secret");
});

it("an answer of words is kept without what signs an address in it", async () => {
  const said = await failure(async () => { await pay({ words: "ciao", audio: "https://store.example/a.wav?token=secret", page: "https://store.example/about" }); throw new Error("it broke"); });
  const kept = readFileSync(/is kept at (\S+)/.exec(said)![1]!, "utf-8");
  expect(JSON.parse(kept)).toEqual({ words: "ciao", audio: "(a signed address)", page: "https://store.example/about" });
});

it("a file the answer repeats from the request is not one it made", () => {
  const answer = { inputs: [{ url: "https://store.example/asset_1" }], mesh: { url: "https://store.example/asset_2" } };
  expect(filesIn(answer, "mesh", { images: ["asset_1"] }).map((file) => file.name)).toEqual(["asset_2"]);
});

it("the run's staging is one, taken before the first call that costs and gone when the run ends; what is in it after a failure is there to be kept", async () => {
  let held: string[] = [];
  await answeringFor(async () => {
    await pay({ words: 1 });
    held = readdirSync(join(dir, ".making")).filter((name) => !name.endsWith(".lock"));
    await withStaging(dir, async (staging) => {
      expect(staging.startsWith(join(dir, ".making", held[0]!))).toBe(true);
      writeFileSync(join(staging, "x"), "x");
    });
    expect(readdirSync(join(dir, ".making", held[0]!))).toEqual([]);
  });
  expect(held).toHaveLength(1);
  expect(existsSync(join(dir, ".making"))).toBe(false);
});

it("a call that is paid, or that a subscription covers, asks and reserves nothing where the run cannot work in the unit, in a run or out of one", async () => {
  const outside = join(root, "outside");
  mkdirSync(outside);
  symlinkSync(outside, join(dir, ".making"));
  const asked = vi.fn(async () => ({ value: null }));
  const target = { libraryRoot: root, ...REF };
  const call = { capability: "image.generate", provider: "fake", model: "m", purpose: "image s1" };
  const paid = () => paidCall(target, { ...call, estimate: { estimate: { currency: "USD", micros: 1 }, priced: true, profile: "m" } }, asked);
  const included = () => includedCall(target, call, asked);
  for (const pays of [paid, included]) {
    await expect(pays()).rejects.toMatchObject({ code: "ENGINE_FOLDER" });
    await expect(answeringFor(pays)).rejects.toMatchObject({ code: "ENGINE_FOLDER" });
  }
  expect([asked.mock.calls.length, existsSync(join(dir, "journal")), readdirSync(outside)]).toEqual([0, false, []]);
  rmSync(join(dir, ".making"));
  await answeringFor(included);
  expect(asked).toHaveBeenCalledOnce();
});
