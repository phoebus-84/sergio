// ---------------------------------------------------------------------------
// The door every tool passes before it does anything (ADR-0114)
// ---------------------------------------------------------------------------
// A tool may send a key, or run a program that has one. Where the credential
// goes, by which way, and which program is run is the person's to say, and a
// file of the folder the process started in is not the person. Where such a
// file names anything but a key or one of a few settings, no such tool runs:
// nothing is asked, reserved or written. Those that only read still do.
// ---------------------------------------------------------------------------

import { holdStart, shownIn } from "@av/start-environment";

/**
 * The tools that only read what is held here or what the gateway says, send no
 * key of a provider's and run no program: no such name can harm what they do,
 * and a person is not kept from seeing where their work is. One that is added
 * here is asked by tests/start-door.test.ts.
 */
export const READS_ALONE: ReadonlySet<string> = new Set([
  "pva_version", "pva_diagnostics", "pva_health", "pva_rpc_health", "pva_channels", "pva_series", "pva_episodes", "pva_episode_detail", "pva_journal", "pva_snapshot",
  "pva_budget_status", "pva_check_staleness", "pva_gather_context", "pva_kept_versions", "pva_plan_free_space", "pva_sources", "pva_research_sources", "pva_citations",
  "pva_reference_pictures", "pva_list_skills", "pva_load_skill", "pva_list_models",
]);

/** The extension's API, with every tool it registers held at the door, but for those that read alone. */
export function holdingStart<T extends object>(api: T, hold: () => void = holdStart): T {
  type Tool = { name?: string; execute: (...args: unknown[]) => unknown };
  const registerTool = (tool: Tool) => (api as unknown as { registerTool(tool: Tool): unknown }).registerTool({
    ...tool,
    async execute(...args: unknown[]) {
      if (!READS_ALONE.has(tool.name ?? "")) hold();
      try {
        return await tool.execute(...args);
      } catch (error) {
        // An address with a user and a password in it is said without them, whoever says it.
        if (error instanceof Error && shownIn(error.message) !== error.message) error.message = shownIn(error.message);
        throw error;
      }
    },
  });
  return new Proxy(api, {
    get: (target, name) => {
      if (name === "registerTool") return registerTool;
      const value = Reflect.get(target, name, target) as unknown;
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}
