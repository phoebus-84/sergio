// An agent that is none: for a gateway whose test talks to no agent. Given to
// `createGateway` so that no program of an agent's is started by it, whatever is
// installed on the machine the test runs on.

import type { GatewayOptions } from "../../src/server.js";
import type { AgentSessionManager } from "../../src/rpc/agent-sessions.js";

const none: AgentSessionManager = {
  backend: "pi", label: "Pi", unavailable: "This test has no agent.", activeSessions: 0,
  start() {}, async stop() {}, async shutdownSession() {},
  async session() { throw new Error("this test starts no agent"); },
  get: () => null, peek: () => null, listSessions: () => [],
};
export const NO_AGENT: GatewayOptions = { agent: () => none };
