// The gateway's health asks the voice worker at the one address it knows,
// where a developer's own may run: its answer would change with the machine,
// and a real worker would be asked. In a test nobody is there, unless the test
// says who (`new AdapterBridge(address)`), or answers with a `fetch` of its own.

import { vi } from "vitest";
import { NOBODY } from "../../../agent/tests/fixtures/nobody.js";

vi.mock("../../src/rpc/adapter-bridge.js", async (original) => {
  const real = await original<typeof import("../../src/rpc/adapter-bridge.js")>();
  class AdapterBridge extends real.AdapterBridge {
    constructor(...[ttsUrl = NOBODY, ...rest]: ConstructorParameters<typeof real.AdapterBridge>) {
      super(ttsUrl, ...rest);
    }
  }
  return { ...real, AdapterBridge };
});
