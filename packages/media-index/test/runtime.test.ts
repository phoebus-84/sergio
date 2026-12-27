// Fetching the runtime: a registry in memory, whose package is a few bytes.
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { installRuntime, loadRuntime, runtimeDir, runtimeInstalled, runtimePins, runtimeWhole, type RuntimePins } from "../src/runtime.js";
import { scratch } from "./fake.js";

function tar(files: Record<string, string>): Buffer {
  const entry = (name: string, body: Buffer, type = "0"): Buffer => {
    const header = Buffer.alloc(512);
    header.write(name, 0, 100);
    header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124);
    header.write(type, 156);
    return Buffer.concat([header, body, Buffer.alloc((512 - (body.length % 512)) % 512)]);
  };
  const long = (name: string): Buffer => {
    const line = ` path=${name}\n`;
    const length = line.length + 3;
    return entry("PaxHeader", Buffer.from(`${length}${line}`), "x");
  };
  return gzipSync(Buffer.concat([
    ...Object.entries(files).flatMap(([name, body]) => [...(name.length > 99 ? [long(name)] : []), entry(name, Buffer.from(body))]), Buffer.alloc(1024),
  ]));
}
const here = `${process.platform}/${process.arch}`;
const deep = `package/dist/${"deep/".repeat(18)}end.js`;
const NODE = (build = here) => tar({
  "package/package.json": '{"name":"onnxruntime-node","main":"dist/index.js"}',
  "package/dist/index.js": 'exports.from = require("onnxruntime-common").name + " " + require("fs").readFileSync(__dirname + "/../bin/napi-v6/" + process.platform + "/" + process.arch + "/build", "utf8").length;',
  [`package/bin/napi-v6/${build}/build`]: "x".repeat(200_000), "package/bin/napi-v6/elsewhere/z80/build": "not ours",
  "package/script/install.js": "never run", "package/../../climbs.js": "out", [deep]: "",
});
const COMMON = tar({ "package/package.json": '{"name":"onnxruntime-common","main":"dist/cjs/index.js"}', "package/dist/cjs/index.js": 'exports.name = "common";' });
const sri = (bytes: Buffer): string => `sha512-${createHash("sha512").update(bytes).digest("base64")}`;
const pinsOf = (node: Buffer): RuntimePins => ({ packages: [{ name: "onnxruntime-node", version: "1.0.0", integrity: sri(node) }, { name: "onnxruntime-common", version: "1.0.0", integrity: sri(COMMON) }] });
const registry = (node: Buffer) => {
  const asked: string[] = [];
  return Object.assign((async (url: string) => {
    asked.push(url);
    return new Response(new Uint8Array(url.includes("common") ? COMMON : node));
  }) as unknown as typeof fetch, { asked });
};
const everything = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: "utf-8" }).map((path) => path.replaceAll("\\", "/"));

describe("the runtime", () => {
  it("is fetched at the version and hash of the repository, this system's build alone, and loads from there", async () => {
    const parent = scratch();
    const node = NODE();
    const pins = pinsOf(node);
    const dir = runtimeDir(parent, pins);
    expect(dir).toBe(join(parent, `onnxruntime-1.0.0-${process.platform}-${process.arch}`));
    expect(runtimeInstalled(dir)).toBe(false);
    const from = registry(node);
    await installRuntime(dir, { pins, fetch: from });
    expect(runtimeInstalled(dir)).toBe(true);
    expect(from.asked[0]).toBe("https://registry.npmjs.org/onnxruntime-node/-/onnxruntime-node-1.0.0.tgz");
    const files = everything(parent);
    expect(files.filter((path) => /z80|script|climbs/.test(path))).toEqual([]);
    expect(files.some((path) => path.endsWith("deep/end.js"))).toBe(true);
    expect((loadRuntime(dir) as unknown as { from: string }).from).toBe("common 200000");
    await installRuntime(dir, { pins, fetch: (() => { throw new Error("asked again"); }) as never });
  });

  it("is fetched again when what is there is not what was put there, or when asked", async () => {
    const node = NODE();
    const pins = pinsOf(node);
    const dir = join(scratch(), "runtime");
    const from = registry(node);
    await installRuntime(dir, { pins, fetch: from });
    const works = () => expect((loadRuntime(dir) as unknown as { from: string }).from).toBe("common 200000");
    const own = join(dir, "node_modules", "onnxruntime-node");
    for (const harm of [
      () => rmSync(join(own, "dist"), { recursive: true }),
      () => writeFileSync(join(own, "bin", "napi-v6", ...here.split("/"), "build"), "y".repeat(200_000)),
      () => writeFileSync(join(dir, "runtime.json"), "{"),
    ]) {
      expect(runtimeWhole(dir)).toBe(true);
      harm();
      expect(runtimeWhole(dir)).toBe(false);
      from.asked.length = 0;
      await installRuntime(dir, { pins, fetch: from });
      expect(from.asked).toHaveLength(2);
      works();
    }
    from.asked.length = 0;
    await installRuntime(dir, { pins, fetch: from, again: true });
    expect(from.asked).toHaveLength(2);
    works();
    // One that cannot be fetched leaves what was there.
    await expect(installRuntime(dir, { pins, again: true, fetch: (async () => new Response("", { status: 503 })) as unknown as typeof fetch })).rejects.toMatchObject({ code: "install-failed" });
    works();
  });

  it("is not installed when it is another package, cut short, or has no build for this system", async () => {
    const parent = scratch();
    const node = NODE();
    const dir = join(parent, "runtime");
    const refused = async (sent: Buffer, pins: RuntimePins, says: string) => {
      await expect(installRuntime(dir, { pins, fetch: registry(sent) })).rejects.toMatchObject({ code: "install-failed", message: expect.stringContaining(says) });
      expect(readdirSync(parent)).toEqual([]);
    };
    await refused(NODE(`${here}/more`), pinsOf(node), "is not the package the repository names");
    await refused(node.subarray(0, node.length >> 1), pinsOf(node), "did not arrive whole");
    await refused(NODE("elsewhere/z81"), pinsOf(NODE("elsewhere/z81")), `no build for this system (${process.platform} ${process.arch})`);
    await expect(installRuntime(dir, { signal: AbortSignal.abort(), pins: pinsOf(node), fetch: registry(node) })).rejects.toMatchObject({ code: "cancelled" });
  });

  it("says what is wrong when it does not load, and whether installing it again can help", async () => {
    expect(() => loadRuntime(join(scratch(), "none"))).toThrow(expect.objectContaining({ code: "runtime-missing", message: expect.stringContaining("does not load on this machine") }));
    // Whole, as the registry gave it, and it does not load: its other package is not there.
    const node = NODE();
    const dir = join(scratch(), "runtime");
    await installRuntime(dir, { pins: { packages: [pinsOf(node).packages[0]!] }, fetch: registry(node) });
    expect(() => loadRuntime(dir)).toThrow(expect.objectContaining({ code: "runtime-failed" }));
  });

  it("is pinned, and is no dependency: who never uses the model does not carry it", () => {
    for (const { version, integrity } of runtimePins().packages) {
      expect(version).toMatch(/^\d+\.\d+\.\d+$/);
      expect(integrity).toMatch(/^sha512-[A-Za-z0-9+/]{86}==$/);
    }
    const { dependencies } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf-8")) as { dependencies: object };
    expect(Object.keys(dependencies).sort()).toEqual(["@av/media-input", "@av/start-environment", "@huggingface/tokenizers"]);
  });
});
