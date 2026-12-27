import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { checkIntegration, type Unit, type UnitTool, type UnitToolCall } from "@av/integration";
import { fakeUnitCall } from "@av/integration/testing";
import graphics from "../src/index.ts";

/** pva_render_graphics against a unit the test hands it, and an ffmpeg that records how it was called. */

const posix = process.platform !== "win32";
let root: string;
const previousPath = process.env.PATH;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "graphics-integration-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  // Writes its last argument, as ffmpeg writes its output, keeps its arguments, and copies a drawtext textfile.
  writeFileSync(join(bin, "ffmpeg"), [
    "#!/bin/sh",
    "for last; do :; done",
    `printf '%s\\n' "$@" > "${join(root, "args")}"`,
    'printf png > "$last"',
    `for a; do case "$a" in *textfile=*) f=$(printf '%s' "$a" | sed "s/.*textfile=\\([^:]*\\):.*/\\1/"); cp "$f" "${join(root, "text")}";; esac; done`,
    "",
  ].join("\n"));
  chmodSync(join(bin, "ffmpeg"), 0o755);
  process.env.PATH = `${bin}${delimiter}${previousPath}`;
});
afterEach(() => {
  process.env.PATH = previousPath;
  rmSync(root, { recursive: true, force: true });
});

/**
 * A call in a unit the test hands the tool; `read` counts how often the tool asked for it.
 * Its services are the fakes' for that same unit, resolved when first used, as the studio's are:
 * they were bound to another folder, which hid where the tool wrote (#280).
 */
const callIn = (unit: () => Unit, read = { count: 0 }): UnitToolCall => {
  const fake = () => fakeUnitCall(unit()).services;
  return {
    toolCallId: "call", signal: undefined, onUpdate: undefined,
    services: {
      ...fakeUnitCall({ dir: root, label: "unused" }).services,
      paths: { inside: (relative: string) => fake().paths.inside(relative), read: (relative: string) => fake().paths.read(relative) },
      files: { put: (files) => fake().files.put(files), alone: (relative, work) => fake().files.alone(relative, work), making: (work) => fake().files.making(work) },
    },
    get unit() { read.count += 1; return unit(); },
  };
};
const inUnit = () => callIn(() => ({ dir: join(root, "unit"), label: "c/s/e" }));
const tool = graphics.tools.find((t) => t.name === "pva_render_graphics") as UnitTool;

describe("the graphics integration", () => {
  it("describes itself validly", () => {
    assert.deepEqual(checkIntegration(graphics), []);
    assert.equal(graphics.id, "graphics");
  });

  it("draws into the unit's artifacts/graphics, the title card larger", { skip: !posix }, async () => {
    const read = { count: 0 };
    const result = await tool.execute({ contentKind: "title-card", text: "It's here" }, callIn(() => ({ dir: join(root, "unit"), label: "c/s/e" }), read));
    const out = join(root, "unit", "artifacts", "graphics", "title-card.png");
    assert.equal(read.count, 1);
    assert.equal(tool.unit, true);
    assert.deepEqual(result, { content: [{ type: "text", text: `✅ title-card rendered: ${out}` }], details: { outputPath: out } });
    assert.ok(existsSync(out));
    const args = readFileSync(join(root, "args"), "utf-8");
    assert.ok(args.includes("color=c=black:s=1920x1080:d=1"), args);
    assert.ok(args.includes("fontsize=96"), args);
  });

  it("hands the text to ffmpeg as text: no shell runs what is in it", { skip: !posix }, async () => {
    const pwned = join(root, "pwned");
    const text = `$(touch ${pwned}) \`touch ${pwned}\` "; touch ${pwned}; " 50% a:b 'q' back\\slash\nsecond line`;
    const result = await tool.execute({ contentKind: "overlay", text }, inUnit());
    assert.equal(existsSync(pwned), false, "a command in the text ran");
    assert.equal(result.isError, undefined);
    assert.equal(readFileSync(join(root, "text"), "utf-8"), text);
  });

  it("draws nothing outside the unit through a linked output folder (#280)", { skip: !posix }, async () => {
    const outside = join(root, "outside");
    mkdirSync(outside);
    mkdirSync(join(root, "unit", "artifacts"), { recursive: true });
    symlinkSync(outside, join(root, "unit", "artifacts", "graphics"), "dir");
    const result = await tool.execute({ contentKind: "title-card", text: "t" }, inUnit());
    assert.equal(result.isError, true);
    assert.match(JSON.stringify(result.content), /symbolic link/);
    assert.deepEqual(readdirSync(outside), []);
  });

  it("says a unit it cannot resolve as a failed result", async () => {
    const failing = callIn(() => { throw new Error('"../x" is not a slug'); });
    const result = await tool.execute({ contentKind: "overlay", text: "t" }, failing);
    assert.deepEqual(result, { content: [{ type: "text", text: '❌ Failed: "../x" is not a slug' }], details: {}, isError: true });
  });
});
