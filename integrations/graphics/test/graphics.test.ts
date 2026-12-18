import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { checkIntegration, type IntegrationTool, type StudioServices, type UnitParams } from "@av/integration";
import graphics from "../src/index.js";

/** pva_render_graphics against a unit the test hands it, and an ffmpeg that records how it was called. */

let root: string;
const previousPath = process.env.PATH;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "graphics-integration-"));
  const bin = join(root, "bin");
  mkdirSync(bin);
  // Writes its last argument, as ffmpeg writes its output, and keeps its arguments.
  writeFileSync(join(bin, "ffmpeg"), `#!/bin/sh\nfor last; do :; done\nprintf '%s\\n' "$@" > "${join(root, "args")}"\nprintf png > "$last"\n`);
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
    expect(checkIntegration(graphics)).toEqual([]);
    expect(graphics.id).toBe("graphics");
  });

  it.skipIf(process.platform === "win32")("draws into the unit's artifacts/graphics, the title card larger", async () => {
    const asked: UnitParams[] = [];
    const params = { channel: "c", series: "s", episode: "e", contentKind: "title-card", text: "It's here" };
    const result = await tool.execute(params, services(asked), { toolCallId: "call" });
    const out = join(root, "unit", "artifacts", "graphics", "title-card.png");
    expect(asked).toEqual([params]);
    expect(result).toEqual({ content: [{ type: "text", text: `✅ title-card rendered: ${out}` }], details: { outputPath: out } });
    expect(existsSync(out)).toBe(true);
    const args = readFileSync(join(root, "args"), "utf-8");
    expect(args).toContain("color=c=black:s=1920x1080:d=1");
    expect(args).toContain("fontsize=96");
  });

  it("says a unit it cannot resolve as a failed result", async () => {
    const failing: StudioServices = { unit: { of: () => { throw new Error('"../x" is not a slug'); } } };
    const result = await tool.execute({ channel: "../x", contentKind: "overlay", text: "t" }, failing, { toolCallId: "call" });
    expect(result).toEqual({ content: [{ type: "text", text: '❌ Failed: "../x" is not a slug' }], details: {}, isError: true });
  });
});
