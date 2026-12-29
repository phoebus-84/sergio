import { z } from "zod";

// ── Bind address ─────────────────────────────────────────────────────────────
// Default: loopback only. Non-loopback requires an explicit secure configuration.
const loopbackPatterns = [
  /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/,
  /^\[::1\]$/,
  /^::1$/,
  /^localhost$/i,
] as const;

function isLoopback(host: string): boolean {
  return loopbackPatterns.some((p) => p.test(host));
}

export const bindAddressSchema = z
  .string()
  .min(1)
  .refine(
    () => true, // validation happens post-parse in resolveBind
    { message: "Non-loopback bind requires explicit secure configuration" },
  );

// ── Allowed origins ──────────────────────────────────────────────────────────
export const allowedOriginsSchema = z
  .array(z.string())
  .default([])
  .describe("CORS allowed origins; defaults to empty (loopback only)");

// ── Token config ─────────────────────────────────────────────────────────────
export const tokenConfigSchema = z.object({
  /** Path where the generated token is stored. */
  file: z.string().default(".gateway-token"),
  /**
   * A pre-shared token. If omitted, a cryptographic token is generated
   * on first start and persisted with restrictive file permissions.
   */
  preShared: z.string().optional(),
  /**
   * Accept the well-known "dev-token" in addition to the real token.
   *
   * ADR-0030: this defaults to false so the ordinary end-to-end path
   * exercises real authentication and the web studio must present the real
   * token. Enable it only for local development.
   */
  allowDevToken: z.boolean().default(false),
});

// ── Operator key config ──────────────────────────────────────────────────────
export const operatorKeyConfigSchema = z.object({
  /**
   * Path where the operator key is stored. Generated alongside the token and
   * held to the same 0600 rule the CLI's reader enforces — the gateway and
   * the CLI must not be able to disagree about what a valid key file is
   * (avg-qr4.3).
   */
  file: z.string().default(".operator-key"),
});

// ── Library roots ────────────────────────────────────────────────────────────
export const libraryRootsSchema = z
  .array(z.string())
  .min(1)
  .default(["."])
  .describe("Workspace / library directories the gateway may read from");

// ── Logging ──────────────────────────────────────────────────────────────────
export const loggingConfigSchema = z.object({
  level: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).default("info"),
  /** Pretty-print for development (operator TTY). */
  pretty: z.boolean().default(false),
  /** Taken and changes nothing: what a line names as a credential is never written, whatever it says (logging/index.ts). */
  redactSecrets: z.boolean().default(true),
});

// ── Gateway runtime config ───────────────────────────────────────────────────
export const gatewayRuntimeSchema = z.object({
  /** Pi RPC JSONL socket path (Unix domain or TCP). Default: auto-discover in workspace. */
  piRpcSocket: z.string().optional(),
  /** Max runtime process restarts before giving up. */
  maxRuntimeRestarts: z.number().int().positive().default(3),
});

// ── Full config schema ───────────────────────────────────────────────────────
export const configSchema = z.object({
  host: z.string().default("127.0.0.1"),
  port: z
    .number()
    .int()
    .refine((p) => p === 0 || (p >= 1024 && p <= 65535), {
      message: "Port must be 0 (ephemeral) or between 1024-65535",
    })
    .default(0),
  bindAddress: bindAddressSchema.optional(),
  /** Explicit secure configuration flag required for non-loopback bind. */
  allowNonLoopback: z.boolean().default(false),
  /** Explicit TLS configuration required for non-loopback bind. */
  tls: z
    .object({
      cert: z.string(),
      key: z.string(),
    })
    .optional(),
  token: tokenConfigSchema.default({}),
  operatorKey: operatorKeyConfigSchema.default({}),
  allowedOrigins: allowedOriginsSchema,
  /**
   * The names the gateway answers to beside its loopback ones (#221,
   * ADR-0071): `name` (at the port it bound) or `name:port` (at that port,
   * for a proxy in front of it). A request under any other `Host` is
   * refused, which closes a DNS rebinding. The bound host is one when it is
   * a name and not a wildcard.
   */
  allowedHosts: z.array(z.string().regex(/^(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9.-]+)(:[0-9]{1,5})?$/, "a host name, or name:port")).default([]),
  libraryRoots: libraryRootsSchema,
  /**
   * A file the gateway writes its address to once it listens
   * (`http://127.0.0.1:<port>`, the port it bound, which port 0 leaves to the
   * system), owner-only and written whole, and removes when it stops (#203).
   * A relative path is resolved like the others.
   */
  addressFile: z.string().min(1).optional(),
  /**
   * The file the gateway keeps the studio's choice of the agent's model and
   * effort in (ADR-0078): `agent-choice.json` beside the operator key when
   * omitted. Never inside the library. A relative path is resolved like the
   * others.
   */
  agentChoiceFile: z.string().min(1).optional(),
  logging: loggingConfigSchema.default({}),
  runtime: gatewayRuntimeSchema.default({}),
  /** Correlation-ID header name. */
  correlationIdHeader: z.string().default("x-correlation-id"),
});

export type Config = z.infer<typeof configSchema>;
export type TokenConfig = z.infer<typeof tokenConfigSchema>;
export type OperatorKeyConfig = z.infer<typeof operatorKeyConfigSchema>;
export type LoggingConfig = z.infer<typeof loggingConfigSchema>;
export type GatewayRuntimeConfig = z.infer<typeof gatewayRuntimeSchema>;

/**
 * Validate that the bind address is loopback unless explicit secure
 * configuration has been provided.
 */
export function resolveBindAddress(
  host: string,
  allowNonLoopback: boolean,
  tls?: { cert: string; key: string },
): { host: string; error?: string } {
  const effectiveHost = host || "127.0.0.1";

  if (isLoopback(effectiveHost)) {
    return { host: effectiveHost };
  }

  if (!allowNonLoopback) {
    return {
      host: effectiveHost,
      error:
        `SECURITY: Binding to ${effectiveHost} (non-loopback) is rejected. ` +
        `Set allowNonLoopback=true and provide TLS configuration to enable remote access.`,
    };
  }

  if (!tls) {
    return {
      host: effectiveHost,
      error:
        `SECURITY: Non-loopback bind to ${effectiveHost} requires TLS. ` +
        `Provide tls.cert and tls.key in configuration.`,
    };
  }

  return { host: effectiveHost };
}
