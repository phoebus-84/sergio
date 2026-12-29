#!/usr/bin/env node
import { main } from "./main.js";
import { say } from "./logging/index.js";

/**
 * Sergio Gateway entry point.
 *
 * Usage:
 *   node dist/index.js [config.json]
 *
 * Environment:
 *   VSG_CONFIG_PATH   – path to config JSON (overridden by CLI arg)
 */
main(process.argv[2] ?? process.env.VSG_CONFIG_PATH ?? undefined).catch((err) => {
  say(`[gateway] Fatal: ${err.message}`);
  process.exit(1);
});
