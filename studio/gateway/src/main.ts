import { loadConfig, resolveConfigPaths } from "./config/index.js";
import { resolveToken } from "./auth/index.js";
import { createGateway } from "./server.js";
import { canonicalizeRoots } from "./lib/roots.js";

/**
 * Start the gateway from a configuration file and keep it running.
 *
 * Two things start it: this package's own entry (`index.ts`, with the path
 * from the command line or VSG_CONFIG_PATH) and `sergio gateway <config>`,
 * which is how something that has only the engine — no checkout to `cd` into,
 * no `npx` — starts it. Paths in the configuration that are relative (the
 * token file, the operator key file, the library roots) are relative to the
 * directory the process was started in, as they have always been, unless
 * `relativeTo` names another: `sergio gateway` names the configuration
 * file's folder.
 */
export async function main(configPath?: string, options: { relativeTo?: string } = {}): Promise<void> {
  // 1. Load & validate configuration
  const loaded = loadConfig(configPath);
  const config = options.relativeTo ? resolveConfigPaths(loaded, options.relativeTo) : loaded;
  console.error(
    `[gateway] Config loaded: host=${config.host} port=${config.port} loopback=${!config.allowNonLoopback}`,
  );

  // 2. Validate library roots
  canonicalizeRoots(config.libraryRoots);
  console.error(`[gateway] Library roots: ${config.libraryRoots.join(", ")}`);

  // 3. Resolve auth token
  const token = resolveToken(config.token);
  console.error(`[gateway] Token loaded (length=${token.length})`);

  // 4. Create & start server
  const gateway = await createGateway(config, token);
  const addr = await gateway.start();
  // What an engine kept of the previews before, held to its bounds (ADR-0109): here, so that a test's gateway leaves the person's own cache alone.
  void gateway.previews.sweep();
  for (const line of startBanner(addr)) console.error(line);
  if (config.addressFile) console.error(`[gateway] Address written to ${config.addressFile}`);

  // Graceful shutdown
  const shutdown = async (signal: string) => {
    console.error(`[gateway] Received ${signal}, shutting down...`);
    await gateway.stop();
    process.exit(0);
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

/** What the gateway prints once it listens: `addr` is its address, scheme included. */
export function startBanner(addr: string): string[] {
  return [
    `[gateway] Listening on ${addr}`,
    `[gateway] Health: ${addr}/health`,
    `[gateway] Docs:   ${addr}/docs`,
  ];
}
