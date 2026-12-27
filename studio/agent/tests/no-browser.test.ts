import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { JOURNAL_RELATIVE_PATH } from "@studio/contracts/src/journal.mjs";
import { specEpisode } from "@studio/episode/testing";
import { openOperatorTools } from "../mcp/operator-tools.js";
import { runHostedTool } from "../mcp/host.js";
import { registerCapabilityTools } from "../src/capability-tools.js";
import { stepPerCall } from "../src/run-context.js";

/**
 * With no headless Chrome to draw with, a tool that draws says so by one code
 * and one sentence (#433), whoever runs it: the agent, whose host is given the
 * words, or a person, whose run through the gateway is these same tools. The
 * drawing is the real one. Nothing is fetched: the one folder a browser may be
 * kept in here cannot be written.
 */

const REF = { channel: "sample", series: "poetry", episode: "morning" };
let root: string;
let shut: string;
const dir = () => join(root, REF.channel, "series", REF.series, "episodes", REF.episode);

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "pva-no-browser-")));
  shut = join(root, ".shut");
  mkdirSync(shut);
  // For whoever runs the test: a file is where the browser's folder would go.
  writeFileSync(join(shut, "node_modules"), "");
  vi.stubEnv("AVG_LIBRARY_ROOT", root);
  vi.stubEnv("SERGIO_BROWSER_DIR", shut);
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  specEpisode(dir(), REF);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

const SAID = /no-browser: the headless Chrome .+ there is no folder it can be kept in: set SERGIO_BROWSER_DIR, .+ and render again$/;
const journal = () => { try { return readFileSync(join(dir(), JOURNAL_RELATIVE_PATH), "utf-8"); } catch { return ""; } };

it("the layout sheet's refusal is the same to the agent and to a person's run, and names no place of the machine", async () => {
  const tools = new Map<string, unknown>();
  registerCapabilityTools(stepPerCall({ registerTool: (tool: { name: string }) => void tools.set(tool.name, tool) }, () => root) as never);
  const agent = await runHostedTool({ tools, ctx: {} } as never, "pva_layout_sheet", REF);

  const person = await openOperatorTools({ cwd: root, environment: { AVG_LIBRARY_ROOT: root } });
  const run = await person.run("pva_layout_sheet", REF, { signal: new AbortController().signal, context: { origin: "human", actor: "human", correlationId: "run_1" }, onUpdate: () => undefined }).finally(() => person.close());

  for (const answer of [agent, run]) {
    expect(answer).toMatchObject({ isError: true, details: { code: "no-browser", why: "not-writable" }, content: [{ text: expect.stringMatching(SAID) }] });
    expect(JSON.stringify(answer)).not.toContain(shut);
  }
  // Where it was looked for is said on the process's own output, for who keeps the machine.
  expect(console.warn).toHaveBeenCalledWith(expect.stringContaining(shut));
  expect(journal()).toBe("");
  // It starts the tools in a process of their own and gets a real drawing ready, twice: as in apart.test.ts, more than the five seconds a test has by default.
}, 60_000);
