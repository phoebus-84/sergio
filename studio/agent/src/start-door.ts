// ---------------------------------------------------------------------------
// The door every tool passes before it does anything (ADR-0114)
// ---------------------------------------------------------------------------
// A tool may send a key, or run a program that has one. Where the credential
// goes, by which way, and which program is run is the person's to say, and a
// file of the folder the process started in is not the person. Where such a
// file names anything but a key or one of a few settings, or gives a value that
// is not plain, no such tool runs: nothing is asked, of the gateway neither,
// reserved or written. Those that read only this machine's files still do.
// ---------------------------------------------------------------------------

import { holdStart, shownIn } from "@av/start-environment";

/**
 * The tools that read only what is on this machine: they ask nobody and run no
 * program, so that no such file can change what they do, and a person is not
 * kept from it. pva_health asks the gateway and the voice worker where it may,
 * and says why where it may not. One that is added here is called by
 * tests/start-door.test.ts.
 */
export const READS_ALONE: ReadonlySet<string> = new Set([
  "pva_version", "pva_diagnostics", "pva_health", "pva_rpc_health", "pva_kept_versions", "pva_plan_free_space", "pva_sources", "pva_research_sources", "pva_citations",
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
