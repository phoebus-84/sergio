import { afterEach, beforeEach, vi } from "vitest";

/** An address where nobody answers, on any machine: `fetch` refuses this port by itself, before anything is asked. */
export const NOBODY = "http://127.0.0.1:1";

/** The gateway and the voice worker of each test of this file are nobody: what it says is the same whatever runs on the machine. */
export function servicesAreNobody(): void {
  beforeEach(() => {
    for (const name of ["AVG_GATEWAY_URL", "AVG_TTS_WORKER_URL"]) vi.stubEnv(name, NOBODY);
  });
  afterEach(() => { vi.unstubAllEnvs(); });
}
