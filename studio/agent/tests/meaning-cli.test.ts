// `sergio meaning`: what it says without the model, and a measure of a folder with a fake one.
import { createHash } from "node:crypto";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { afterEach, beforeEach, expect, it } from "vitest";
import type { Embedder } from "@av/media-index";
import { meaningCommand } from "../cli/meaning.js";

let scratch: string;
beforeEach(() => { scratch = mkdtempSync(join(tmpdir(), "meaning-cli-")); });
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

async function sergio(args: string[], more: object = {}) {
  let out = "", err = "";
  const code = await meaningCommand(args, { out: (text) => { out += text; }, err: (text) => { err += text; }, dir: join(scratch, "none"), ...more });
  return { code, out, err };
}

it("says the model is not installed, and how to install it", async () => {
  expect(await sergio([])).toMatchObject({ code: 0, out: expect.stringContaining("sergio meaning install") });
  expect(JSON.parse((await sergio(["status", "--json"])).out)).toMatchObject({ installed: false, model: null });
  expect(await sergio(["measure", scratch, "--query=rain"])).toMatchObject({ code: 1, err: expect.stringContaining("not installed on this machine: sergio meaning install") });
});

/** The two hosts of an install, in memory: a runtime that loads and a model of three small files. */
function hosts(tags = ["license:apache-2.0"]) {
  const entry = (name: string, body: string) => {
    const header = Buffer.alloc(512);
    header.write(name);
    header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
    header.write("0", 156);
    return Buffer.concat([header, Buffer.from(body), Buffer.alloc((512 - (body.length % 512)) % 512)]);
  };
  const tgz = gzipSync(Buffer.concat([
    entry("package/package.json", '{"main":"dist/index.js"}'), entry("package/dist/index.js", "exports.ok = true;"),
    entry(`package/bin/napi-v6/${process.platform}/${process.arch}/build`, "x"), Buffer.alloc(1024),
  ]));
  const revision = "c".repeat(40);
  const files = ["onnx/vision_model.onnx", "onnx/text_model_quantized.onnx", "tokenizer.json"].map((path) => ({ path, size: path.length, lfs: { oid: createHash("sha256").update(path).digest("hex"), size: path.length } }));
  const pins = { model: { revision: null, files: {} }, runtime: { packages: [{ name: "onnxruntime-node", version: "1.0.0", integrity: `sha512-${createHash("sha512").update(tgz).digest("base64")}` }] } };
  const fetch = (async (url: string) => {
    if (url.startsWith("https://registry.npmjs.org/")) return new Response(new Uint8Array(tgz));
    if (url.includes("/revision/")) return Response.json({ sha: revision, tags });
    if (url.includes("/tree/")) return Response.json(files.filter(({ path }) => path.startsWith("onnx/") === url.endsWith("/onnx")));
    return new Response(url.split(`/resolve/${revision}/`)[1]);
  }) as unknown as typeof globalThis.fetch;
  return { fetch, pins, revision, files };
}

it("installs the runtime and the model, and prints the revision and the hashes to pin", async () => {
  const { revision, files, ...with_ } = hosts();
  const done = await sergio(["install"], with_);
  expect(done).toMatchObject({ code: 0, err: expect.stringMatching(/ONNX Runtime[^]*siglip2/) });
  const printed = JSON.parse(done.out.slice(done.out.indexOf("{")));
  expect(printed).toEqual({ revision, files: Object.fromEntries(files.map(({ path, lfs }) => [path, { sha256: lfs.oid }])) });
  // What it printed is what the installer takes.
  expect((await sergio(["install", "--again"], { ...with_, pins: { ...with_.pins, model: printed } })).code).toBe(0);
  expect(JSON.parse((await sergio(["status", "--json"], with_)).out)).toMatchObject({ installed: true, model: { revision } });
  expect((await sergio(["install"], { ...with_, fetch: () => { throw new Error("asked again"); } })).out).toContain("installed already");
});

it("fetches again a runtime that was damaged, and everything when asked to", async () => {
  const { fetch, pins } = hosts();
  const asked: string[] = [];
  const with_ = { pins, fetch: ((url: string) => { asked.push(new URL(url).host); return fetch(url); }) as typeof fetch };
  await sergio(["install"], with_);
  const [runtime] = readdirSync(scratch).filter((name) => name.startsWith("onnxruntime-"));
  rmSync(join(scratch, runtime!, "node_modules", "onnxruntime-node", "dist"), { recursive: true });
  asked.length = 0;
  expect(await sergio(["install"], with_)).toMatchObject({ code: 0 });
  expect(new Set(asked)).toEqual(new Set(["registry.npmjs.org"]));
  asked.length = 0;
  expect((await sergio(["install"], with_)).out).toContain("installed already");
  expect(asked).toEqual([]);
  expect((await sergio(["install", "--again"], with_)).code).toBe(0);
  expect(new Set(asked)).toEqual(new Set(["registry.npmjs.org", "huggingface.co"]));
});

it("says why an install failed, and leaves no model", async () => {
  const refused = await sergio(["install"], { fetch: async () => new Response("", { status: 403 }) });
  expect(refused).toMatchObject({ code: 1, err: expect.stringContaining("registry.npmjs.org answered 403") });
  const { fetch, pins } = hosts(["license:other"]);
  expect(await sergio(["install"], { fetch, pins })).toMatchObject({ code: 1, err: expect.stringContaining("licence is other") });
  expect(JSON.parse((await sergio(["status", "--json"], { pins })).out)).toMatchObject({ installed: false, model: null });
});

it("gives the best of a folder for each description, with times", async () => {
  // A picture's name stands for what it shows.
  const vector = (text: string) => Float32Array.from([/sea|mare/.test(text) ? 1 : 0.1, /night|notte/.test(text) ? 1 : 0.1]);
  const embedder: Embedder = { model: "names@1", dimension: 2, pictures: async (files) => files.map((file) => vector(file.slice(scratch.length))), text: async (texts) => texts.map(vector) };
  for (const name of ["sea.jpg", "night.png", "notes.txt"]) writeFileSync(join(scratch, name), "");
  writeFileSync(join(scratch, "queries.list"), "# what to look for\nil mare\n\na night\n");
  const args = ["measure", scratch, `--queries=${join(scratch, "queries.list")}`, "--top=1"];
  const said = await sergio(args, { embedder: () => embedder });
  expect(said.code).toBe(0);
  expect(said.out).toMatch(/names@1: 2 pictures, \d+ ms each/);
  expect(said.out).toMatch(/il mare {2}\(\d+ ms\)\n {2}1\. 1\.000 {2}sea\.jpg/);
  const { queries } = JSON.parse((await sergio([...args, "--json"], { embedder: () => embedder })).out);
  expect(queries.map((q: any) => [q.text, q.best[0].file])).toEqual([["il mare", "sea.jpg"], ["a night", "night.png"]]);
});

it("answers a wrong call with how it is used", async () => {
  for (const args of [["paint"], ["measure"], ["measure", scratch], ["measure", scratch, "--query=x", "--top=0"], ["--nothing"]]) {
    expect(await sergio(args)).toMatchObject({ code: 2, err: expect.stringContaining("sergio meaning install") });
  }
});
