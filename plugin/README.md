# Sergio, the plugin

What a harness installs into a studio folder so that the agent there is
Sergio: the producer's skills, the MCP server that serves the `pva_*` tools,
and the hooks that tell the agent what the studio did between prompts.

The studio itself does not travel in a plugin: its runtimes, `node_modules`
and the voice's Python stay in the checkout you installed. So the server and
the hooks run **that checkout**, by absolute path, with the Node that
composed it, and everything here except the manifest is made on your
machine by `npm run compose` (which `bun install` runs):

| | |
|---|---|
| `.claude-plugin/plugin.json` | the manifest Claude Code reads — tracked |
| `plugin.json` | the portable manifest Codex reads — tracked |
| `skills/` | the producer's skills, from `skills/shared`, `skills/studio` and `studio/agent/skills`; never `skills/development` |
| `.mcp.json` | the `pva` server: `bin/sergio mcp`, run in the studio folder |
| `hooks/hooks.json` | `bin/sergio hook session-start` and `hook inbox` |

Install it with `bin/sergio init <folder>` (see
[Install → Alpha](../docs/install.md#alpha-install-sergio)): it adds this
checkout as a marketplace and turns the plugin on in that folder only. A
session in this repository never has it; this repository is where Sergio is
developed, not where it works.

Claude Code loads a plugin from a local marketplace in place, so after
`git pull` and `bun install` the next session already runs the new code.
Codex keeps a copy of it, so run `sergio init` on the studio folder again.
Codex reads the root marketplace through `.agents/plugins/marketplace.json`,
and its `pva` server is declared in the studio folder's `.codex/config.toml`
rather than here: Codex names no project folder to a plugin's server.
