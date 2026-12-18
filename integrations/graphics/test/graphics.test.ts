import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { checkIntegration, type IntegrationTool, type StudioServices, type UnitParams } from "@av/integration";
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

const services = (asked: UnitParams[] = []): StudioServices => ({
  unit: {
    of(params) {
      asked.push(params);
      return { kind: "episode", dir: join(root, "unit"), label: "c/s/e", channel: params.channel, series: "s", episode: "e" };
    },
  },
});
const tool: IntegrationTool = graphics.tools.find((t) => t.name === "pva_render_graphics")!;

describe("the graphics integration", () => {
  it("describes itself validly", () => {
    assert.deepEqual(checkIntegration(graphics), []);
    assert.equal(graphics.id, "graphics");
  });

  it("draws into the unit's artifacts/graphics, the title card larger", { skip: !posix }, async () => {
    const asked: UnitParams[] = [];
    const params = { channel: "c", series: "s", episode: "e", contentKind: "title-card", text: "It's here" };
    const result = await tool.execute(params, services(asked), { toolCallId: "call" });
    const out = join(root, "unit", "artifacts", "graphics", "title-card.png");
    assert.deepEqual(asked, [params]);
    assert.deepEqual(result, { content: [{ type: "text", text: `✅ title-card rendered: ${out}` }], details: { outputPath: out } });
    assert.ok(existsSync(out));
    const args = readFileSync(join(root, "args"), "utf-8");
    assert.ok(args.includes("color=c=black:s=1920x1080:d=1"), args);
    assert.ok(args.includes("fontsize=96"), args);
  });

  it("hands the text to ffmpeg as text: no shell runs what is in it", { skip: !posix }, async () => {
    const pwned = join(root, "pwned");
    const text = `$(touch ${pwned}) \`touch ${pwned}\` "; touch ${pwned}; " 50% a:b 'q' back\\slash\nsecond line`;
    const result = await tool.execute({ channel: "c", series: "s", episode: "e", contentKind: "overlay", text }, services(), { toolCallId: "call" });
    assert.equal(existsSync(pwned), false, "a command in the text ran");
    assert.equal(result.isError, undefined);
    assert.equal(readFileSync(join(root, "text"), "utf-8"), text);
  });

  it("says a unit it cannot resolve as a failed result", async () => {
    const failing: StudioServices = { unit: { of: () => { throw new Error('"../x" is not a slug'); } } };
    const result = await tool.execute({ channel: "../x", contentKind: "overlay", text: "t" }, failing, { toolCallId: "call" });
    assert.deepEqual(result, { content: [{ type: "text", text: '❌ Failed: "../x" is not a slug' }], details: {}, isError: true });
  });
});
