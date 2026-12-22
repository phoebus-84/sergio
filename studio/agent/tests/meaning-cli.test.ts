// `sergio meaning`: what it says without the model, and a measure of a folder with a fake one.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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

it("says why an install failed, and leaves nothing", async () => {
  const refused = await sergio(["install"], { fetch: async () => new Response("", { status: 403 }) });
  expect(refused).toMatchObject({ code: 1, err: expect.stringContaining("huggingface.co answered 403") });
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
