// ---------------------------------------------------------------------------
// A gateway of its own process, for a test that kills it at work (ADR-0103)
// ---------------------------------------------------------------------------
// Its agent never takes a message and its one tool never ends, so a request of
// either is in flight for as long as the process lives. Started with the
// folder that holds `library/` and `keys/`; says its address on a line.
// ---------------------------------------------------------------------------

import { join } from "node:path";
import { loadConfig } from "../../src/config/index.js";
import { resolveToken } from "../../src/auth/index.js";
import { createGateway } from "../../src/server.js";
import { noteKeys } from "./note-keys.js";
import { ClaudeSessionManager } from "../../src/rpc/claude-manager.js";

class Deaf extends ClaudeSessionManager {
  override session(): Promise<never> {
    noteKeys("agent");
    return new Promise(() => {});
  }
}

const dir = process.argv[2]!;
const config = loadConfig();
Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [join(dir, "library")] });
config.token.file = join(dir, "keys", "token");
config.operatorKey.file = join(dir, "keys", "operator-key");
config.agentChoiceFile = join(dir, "keys", "agent-choice.json");
config.logging.level = "silent" as "error";
const gateway = await createGateway(config, resolveToken(config.token), undefined, {
  toolsExtension: new URL("./hanging-tool.ts", import.meta.url).href,
  agent: ({ libraryRoot, bus, turnFiles }) => new Deaf({ libraryRoot, bus, turnFiles, repoRoot: "/repo", env: { PATH: "/usr/bin" } }),
});
console.log(`gateway at ${await gateway.start()}`);
