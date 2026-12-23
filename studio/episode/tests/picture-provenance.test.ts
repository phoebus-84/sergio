import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPictures } from "../src/picture-provenance.js";

let ws: string;
beforeEach(() => { ws = mkdtempSync(join(tmpdir(), "pictures-")); mkdirSync(join(ws, "assets", "images"), { recursive: true }); });
afterEach(() => rmSync(ws, { recursive: true, force: true }));

const put = (name: string, text: string) => writeFileSync(join(ws, "assets", "images", name), text);
const record = (over: object = {}) => ({
  apiVersion: "studio.video/v1alpha1", kind: "ImageProvenance", tool: "pva_generate_image", provider: "fal", model: "fal-ai/flux/dev",
  prompt: "a lighthouse", references: [], request: {}, again: { provider: "fal", model: "fal-ai/flux/dev", prompt: "a lighthouse" }, cost: { basis: "estimate", amount: 0.005, currency: "USD", profile: "p" },
  output: { path: "assets/images/s1.jpg", sha256: createHash("sha256").update("a picture").digest("hex") }, completedAt: "2026-01-02T03:04:05.000Z", ...over,
});

describe("checkPictures", () => {
  it("holds a picture to its record, and lets one with no record be", () => {
    expect(checkPictures(ws)).toEqual({ ok: true, pictures: 0, problems: [] });
    put("s1.jpg", "a picture");
    put("old.png", "made before there were records");
    put("s1.provenance.json", JSON.stringify(record()));
    expect(checkPictures(ws)).toEqual({ ok: true, pictures: 1, problems: [] });
  });

  it("says a picture that changed, one that is gone, and a record that is not one", () => {
    put("s1.jpg", "retouched");
    put("s1.provenance.json", JSON.stringify(record()));
    put("s2.provenance.json", JSON.stringify(record({ output: { path: "assets/images/s2.jpg", sha256: "0".repeat(64) } })));
    put("s3.provenance.json", JSON.stringify(record({ prompt: "" })));
    put("s4.provenance.json", "{");
    const { ok, pictures, problems } = checkPictures(ws);
    expect({ ok, pictures }).toEqual({ ok: false, pictures: 2 });
    expect(problems.map((p) => p.path)).toEqual(["assets/images/s1.jpg", "assets/images/s2.jpg", "assets/images/s3.provenance.json", "assets/images/s4.provenance.json"]);
    expect(problems[0]!.message).toMatch(/changed since it was generated/);
    expect(problems[1]!.message).toMatch(/missing/);
  });
});
