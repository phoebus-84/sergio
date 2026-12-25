// What the agent's tools that make a channel, a series and an episode ask of the
// other projects of the library: the look of the call, and the one they make it
// by (contracts guarded-names.mjs). Counted, not timed.

import { afterAll, beforeAll, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { A_LOOK, BESIDE, askedOfTheDisk, beside, forEach } from "../../contracts/scripts/lib/questions-asked.mjs";
import { stepPerCall } from "../src/run-context.js";
import { registerWorkspaceTools } from "../src/workspace-tools.js";

const saved = process.env.AVG_LIBRARY_ROOT;
const asked = askedOfTheDisk();
let root: string;
const tools = new Map<string, { execute: (...asked: unknown[]) => Promise<unknown> }>();
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "tool-looks-")));
  process.env.AVG_LIBRARY_ROOT = root;
  for (let i = 0; i < BESIDE; i += 1) mkdirSync(join(root, beside(i)));
  registerWorkspaceTools(stepPerCall({ registerTool: (tool: { name: string }) => tools.set(tool.name, tool as never) } as never, () => root) as never);
});
afterAll(() => {
  asked.end();
  rmSync(root, { recursive: true, force: true });
  if (saved === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = saved;
});

it("a channel, a series and an episode, each by its tool", async () => {
  const text = { title: "One", description: "One." };
  for (const [tool, params] of [
    ["pva_create_channel", { ...text, slug: "one" }], ["pva_create_series", { ...text, channel: "one", slug: "two" }], ["pva_create_episode", { ...text, channel: "one", series: "two", slug: "three" }],
  ] as const) {
    const cost = forEach(await asked.of(() => tools.get(tool)!.execute("1", params, undefined, undefined, {})));
    expect(cost, tool).toBeGreaterThan(0);
    expect(cost, tool).toBeLessThanOrEqual(2 * A_LOOK);
  }
});
