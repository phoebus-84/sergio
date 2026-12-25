// ---------------------------------------------------------------------------
// The door every tool passes before it does anything (ADR-0114)
// ---------------------------------------------------------------------------
// A tool may send a key, or run a program that has one. Where the credential
// goes, by which way, and which program is run is the person's to say, and a
// file of the folder the process started in is not the person. Where such a
// file put in the environment anything but a key or one of a few settings, no
// tool runs: nothing is asked, reserved or written.
// ---------------------------------------------------------------------------

import { holdStart, shownIn } from "@av/start-environment";

/** The extension's API, with every tool it registers held at the door. */
export function holdingStart<T extends object>(api: T, hold: () => void = holdStart): T {
  type Tool = { execute: (...args: unknown[]) => unknown };
  const registerTool = (tool: Tool) => (api as unknown as { registerTool(tool: Tool): unknown }).registerTool({
    ...tool,
    async execute(...args: unknown[]) {
      hold();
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
