// ---------------------------------------------------------------------------
// Sergio as a plugin, built from this checkout.
// ---------------------------------------------------------------------------
// plugin/ is what a harness installs into a person's studio folder: the
// producer's skills, the MCP server that serves the pva_* tools, and the
// hooks. The studio itself cannot travel in a plugin (runtimes,
// node_modules, the voice's Python), so the server and the hooks run this
// checkout, by absolute path, with the Node that composed it. Those files are
// therefore made here, on each machine, and never committed; only the
// manifest is (plugin/.claude-plugin/plugin.json).
//
// The skills are the producer's: every skill set of the profile except the
// developer's, and the agent's own.
// ---------------------------------------------------------------------------

import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { syncClaudeSkills } from "./claude-skills.mjs";

/** The directories Sergio's skills come from, for the skill sets a profile names. */
export function producerSkillSources(root, config, sets) {
  return [
    ...sets
      .filter((name) => config.skillSets[name] && config.skillSets[name].audience !== "developer")
      .map((name) => join(root, config.skillSets[name].path)),
    join(root, "studio", "agent", "skills"),
  ];
}

/** The Node running this, when it is Node (a postinstall may run under Bun). */
export function nodeBinary(execPath = process.execPath) {
  return /^node(\.exe)?$/i.test(basename(execPath)) ? execPath : "node";
}

export function shellQuote(text) {
  return `'${text.replace(/'/g, `'\\''`)}'`;
}

function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n");
}

/**
 * Write plugin/skills, plugin/.mcp.json and plugin/hooks/hooks.json for the
 * checkout at `root`. Returns the skill names written.
 */
export function buildPlugin({ root, skillSources, node = nodeBinary() }) {
  const plugin = join(root, "plugin");
  // The real path: a checkout reached through a link still runs from where it is.
  const sergio = join(realpathSync(root), "bin", "sergio");

  // Wholly generated: a skill removed from the sources leaves with it.
  rmSync(join(plugin, "skills"), { recursive: true, force: true });
  const skills = syncClaudeSkills(skillSources, join(plugin, "skills"));

  writeJson(join(plugin, ".mcp.json"), {
    mcpServers: {
      pva: {
        command: node,
        args: [sergio, "mcp"],
        // Claude Code expands it; the server works in that folder.
        env: { SERGIO_STUDIO_DIR: "${CLAUDE_PROJECT_DIR}" },
      },
    },
  });

  const run = (args) => `${shellQuote(node)} ${shellQuote(sergio)} ${args}`;
  writeJson(join(plugin, "hooks", "hooks.json"), {
    hooks: {
      SessionStart: [
        { matcher: "startup", hooks: [{ type: "command", command: run("hook session-start"), timeout: 15 }] },
      ],
      UserPromptSubmit: [{ hooks: [{ type: "command", command: run("hook inbox"), timeout: 5 }] }],
    },
  });

  return { skills };
}
