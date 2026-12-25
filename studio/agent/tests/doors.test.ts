// What the agent's tools write in a library asks the same doors as the
// gateway's file routes (contracts doors.mjs), in the tools' own process too:
// a person's settings, kept through a link where a tool would write, are not
// the agent's to change; and a run a person asks for is that person's.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runHostedTool } from "../mcp/host.js";
import { createPvaServer } from "../mcp/server.js";
import { putInUnit } from "../src/unit-writes.js";

const saved = process.env.AVG_LIBRARY_ROOT;
let root: string;
let pva: Awaited<ReturnType<typeof createPvaServer>>;
const at = (...parts: string[]) => join(root, ...parts);
const GUARDED = "agent: {mode: guarded}\n";

const run = async (name: string, params: object, origin: "agent" | "human" = "agent") => {
  const answer = await runHostedTool(pva.host, name, params, origin === "agent" ? {} : { context: { origin, actor: "human", correlationId: "run_1" } });
  return { failed: answer.isError, text: (answer.content as { text?: string }[]).map((each) => each.text ?? "").join("\n") };
};
/** The channel's settings, kept where `file` is. */
const keptAt = (file: string, text: string | null = GUARDED) => {
  rmSync(at("c/settings.yaml"), { force: true });
  mkdirSync(join(at(file), ".."), { recursive: true });
  if (text !== null) writeFileSync(at(file), text);
  symlinkSync(at(file), at("c/settings.yaml"));
};

beforeAll(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "agent-doors-")));
  process.env.AVG_LIBRARY_ROOT = root;
  pva = await createPvaServer({ cwd: root, log: () => {} });
  expect((await run("pva_create_channel", { slug: "c", title: "C", description: "A channel" })).failed).toBe(false);
  expect((await run("pva_create_series", { channel: "c", slug: "s", title: "S", description: "A series" })).failed).toBe(false);
  expect((await run("pva_create_episode", { channel: "c", series: "s", slug: "e", title: "E", description: "An episode" })).failed).toBe(false);
}, 60_000);

afterAll(async () => {
  await pva?.stop();
  rmSync(root, { recursive: true, force: true });
  if (saved === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = saved;
});

describe("the tools ask before they write", () => {
  it("a source's README, a new unit's own files: not where a person's settings would be read", async () => {
    keptAt("c/sources/kit/README.md", null);
    const source = { channel: "c", name: "kit", title: "agent: {mode: free}" };
    expect((await run("pva_create_source", source)).text).toMatch(/a person's/);
    expect(existsSync(at("c/sources/kit/README.md"))).toBe(false);
    keptAt("c/series/new/README.md", null);
    const series = { channel: "c", slug: "new", title: "New", description: "A series" };
    expect((await run("pva_create_series", series)).text).toMatch(/a person's/);
    expect(existsSync(at("c/series/new/README.md"))).toBe(false);
    // A person's run of the same tool is a person's.
    expect((await run("pva_create_source", source, "human")).failed).toBe(false);
  });

  it("what is put in a unit through its history", async () => {
    keptAt("c/series/s/episodes/e/artifacts/notes.md");
    const unit = at("c/series/s/episodes/e");
    const put = (path: string) => putInUnit(root, unit, [{ path: join(unit, path), content: "agent: {mode: free}\n" }]);
    await expect(put("artifacts/notes.md")).rejects.toThrow(/a person's/);
    expect(readFileSync(at("c/settings.yaml"), "utf-8")).toBe(GUARDED);
    await put("artifacts/other.md");
    expect(existsSync(join(unit, "artifacts", "other.md"))).toBe(true);
  });
});
