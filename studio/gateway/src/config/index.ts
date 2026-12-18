import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { configSchema, resolveBindAddress, type Config } from "./schema.js";
import { DEFAULTS } from "./defaults.js";

/**
 * Load configuration from an optional JSON file and merge with secure defaults.
 *
 * Resolution order (later wins):
 *  1. Hard-coded DEFAULTS (loopback-only, token-authenticated)
 *  2. JSON config file at `filePath` if present
 *  3. Environment variables (not yet wired)
 *
 * @throws {ConfigError} If the resolved config is invalid or
 *         the bind address is non-loopback without explicit secure config.
 */
export function loadConfig(filePath?: string): Config {
  let fileConfig: Partial<Config> = {};

  if (filePath && existsSync(filePath)) {
    try {
      const raw = readFileSync(filePath, "utf-8");
      fileConfig = JSON.parse(raw) as Partial<Config>;
    } catch (err) {
      throw new ConfigError(
        `Failed to parse config file "${filePath}": ${(err as Error).message}`,
      );
    }
  }

  // Merge: defaults → file config
  const merged: Config = { ...DEFAULTS, ...fileConfig } as Config;

  // Validate with zod
  const parsed = configSchema.safeParse(merged);
  if (!parsed.success) {
    throw new ConfigError(
      `Invalid configuration: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`,
    );
  }

  const cfg = parsed.data;

  // Bind address security check
  const resolved = resolveBindAddress(cfg.host, cfg.allowNonLoopback, cfg.tls);
  if (resolved.error) {
    throw new ConfigError(resolved.error);
  }

  return { ...cfg, host: resolved.host };
}

/**
 * The configuration with the paths it names made absolute from `dir`: the
 * token's file, the operator key's file, the library roots, and the address
 * and agent choice files when given. A path that is
 * already absolute is kept.
 *
 * `loadConfig` leaves them as written, for the process's working directory to
 * resolve; `sergio gateway` reads them from the configuration file's folder,
 * since it is run from wherever its caller happens to be.
 */
export function resolveConfigPaths(config: Config, dir: string): Config {
  return {
    ...config,
    token: { ...config.token, file: resolve(dir, config.token.file) },
    operatorKey: { ...config.operatorKey, file: resolve(dir, config.operatorKey.file) },
    libraryRoots: config.libraryRoots.map((root) => resolve(dir, root)),
    ...(config.addressFile ? { addressFile: resolve(dir, config.addressFile) } : {}),
    ...(config.agentChoiceFile ? { agentChoiceFile: resolve(dir, config.agentChoiceFile) } : {}),
  };
}

/** Structured configuration error. */
export class ConfigError extends Error {
  public readonly code = "CONFIG_ERROR" as const;

  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export type { Config };
export { configSchema, resolveBindAddress };
