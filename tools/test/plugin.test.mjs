import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, realpathSync } from "node:fs";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { buildPlugin, producerSkillSources } from "../plugin.mjs";

const ROOT = realpathSync(resolve(import.meta.dirname, "..", ".."));

async function fixture(t) {
  const root = realpathSync(await mkdtemp(join(tmpdir(), "sergio-plugin-")));
  t.after(() => rm(root, { recursive: true, force: true }));
  await mkdir(join(root, "bin"), { recursive: true });
  await writeFile(join(root, "bin", "sergio"), "#!/usr/bin/env node\n");
  await mkdir(join(root, "plugin", ".claude-plugin"), { recursive: true });
  await mkdir(join(root, "skills", "studio"), { recursive: true });
  await writeFile(join(root, "skills", "studio", "write-brief.md"), "---\nname: write-brief\ndescription: Brief\n---\n# Brief\n");
  await mkdir(join(root, "agent-skills", "pva-executive-producer"), { recursive: true });
  await writeFile(join(root, "agent-skills", "pva-executive-producer", "SKILL.md"), "---\nname: pva-executive-producer\ndescription: Produce\n---\n");
  return root;
}

test("the plugin carries the producer's skills, a server and hooks that run this checkout", async (t) => {
  const root = await fixture(t);
  const node = "/opt/node/bin/node";
  const written = buildPlugin({
    root,
    skillSources: [join(root, "skills", "studio"), join(root, "agent-skills")],
    node,
  });

  assert.deepEqual(written.skills.sort(), ["pva-executive-producer", "write-brief"]);
  assert.ok(existsSync(join(root, "plugin", "skills", "write-brief", "SKILL.md")));

  const mcp = JSON.parse(readFileSync(join(root, "plugin", ".mcp.json"), "utf-8"));
  assert.equal(mcp.mcpServers.pva.command, node);
  assert.deepEqual(mcp.mcpServers.pva.args, [join(root, "bin", "sergio"), "mcp"]);
  assert.equal(mcp.mcpServers.pva.env.SERGIO_STUDIO_DIR, "${CLAUDE_PROJECT_DIR}");

  const hooks = JSON.parse(readFileSync(join(root, "plugin", "hooks", "hooks.json"), "utf-8")).hooks;
  assert.match(hooks.SessionStart[0].hooks[0].command, /'\/opt\/node\/bin\/node' '.*\/bin\/sergio' hook session-start$/);
  assert.match(hooks.UserPromptSubmit[0].hooks[0].command, /hook inbox$/);
});

test("a path with a quote in it survives the hook's shell", async (t) => {
  const root = await fixture(t);
  buildPlugin({ root, skillSources: [], node: "/it's/node" });
  const hooks = JSON.parse(readFileSync(join(root, "plugin", "hooks", "hooks.json"), "utf-8")).hooks;
  const out = spawnSync("sh", ["-c", `printf '%s\\n' ${hooks.UserPromptSubmit[0].hooks[0].command}`], { encoding: "utf-8" });
  assert.equal(out.stdout.split("\n")[0], "/it's/node");
});

test("Sergio's skills are the producer's: never the developer's", () => {
  const config = JSON.parse(readFileSync(join(ROOT, "compose.config.json"), "utf-8"));
  const sources = producerSkillSources(ROOT, config, ["shared", "studio", "development"]);
  assert.ok(sources.includes(join(ROOT, "skills", "studio")));
  assert.ok(sources.includes(join(ROOT, "studio", "agent", "skills")));
  assert.ok(!sources.includes(join(ROOT, "skills", "development")));
});

test("the plugin in this checkout is one Claude Code accepts", { skip: !hasClaude() && "claude is not on PATH" }, () => {
  assert.ok(existsSync(join(ROOT, "plugin", "skills")), "run npm run compose first");
  for (const name of readdirSync(join(ROOT, "plugin", "skills"), { withFileTypes: true })) {
    if (!name.isDirectory()) continue;
    const text = readFileSync(join(ROOT, "plugin", "skills", name.name, "SKILL.md"), "utf-8");
    const front = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1] ?? "";
    assert.match(front, /^name: \S/m, `${name.name} has no name`);
    assert.match(front, /^description: \S/m, `${name.name} has no description`);
  }
  const out = spawnSync("claude", ["plugin", "validate", ROOT], { encoding: "utf-8" });
  assert.equal(out.status, 0, out.stdout + out.stderr);
});

function hasClaude() {
  return spawnSync("claude", ["--version"], { encoding: "utf-8" }).status === 0;
}
