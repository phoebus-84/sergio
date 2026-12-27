// ── Pipeline Runtime Client ─────────────────────────────────────────────────
//
// Invokes the video-pipeline-runtime CLI (vpr) via child_process.
// All commands use --json for machine-readable output.
// Timeouts and error handling protect the gateway from hung processes.
//
// `run`, `status`, `rerun` and `validate` are gone: those are execution, and
// execution goes through ExecutionService (see ../runtime/service.ts).
// `approve` is gone too (avg-qr4.3): a review decision goes through
// `ExecutionService.review` in process, the same call the CLI makes, so the
// gateway's `/approve` and `/reject` stop shelling out to a subprocess for
// an answer they can call directly. What remains here is workspace setup —
// init and resolve — which the service does not own.

import { spawn, type ChildProcess } from "node:child_process";
import { hearPipes } from "../lib/pipes.js";
import { createInterface } from "node:readline";
import { createRequire } from "node:module";
import { ownRuntime } from "@av/start-environment/runtime";
import { ErrorCode, GatewayError, withoutLibraryPlace } from "../errors/index.js";

// ── Types ───────────────────────────────────────────────────────────────────

export interface RuntimeClientOptions {
  /** Path to the vpr CLI entry point (default: auto-discover) */
  cliPath?: string;
  /** Default timeout per command in ms (default: 60_000) */
  defaultTimeoutMs?: number;
  /** Library root for workspace operations */
  libraryRoot: string;
  /** Logger */
  log?: (msg: string) => void;
}

export interface RuntimeCommandResult {
  ok: boolean;
  exitCode: number;
  stdout: string;
  stderr: string;
  data?: Record<string, unknown>;
  error?: string;
  durationMs: number;
  /** Set when the runtime gave no answer at all: it did not start, or not in time. */
  unanswered?: "not-started" | "timed-out";
}

export interface EpisodeRef {
  channel: string;
  series: string;
  episode: string;
}

// ── Built-in pipelines ──────────────────────────────────────────────────────

/**
 * Where the built-in pipeline manifests live.
 *
 * Resolved through the package, never guessed from a relative path: ADR-0026,
 * and the reason the runtime CLI is found the same way.
 */
export function builtinPipelinesPath(): string {
  try {
    const manifest = createRequire(import.meta.url).resolve("@studio/pipelines/package.json");
    return manifest.replace(/package\.json$/, "pipelines");
  } catch {
    return "";
  }
}

// ── Failures ────────────────────────────────────────────────────────────────

/**
 * A failed runtime command, as the gateway refuses it.
 *
 * Every failure was answered 503 RUNTIME_UNREACHABLE, and so said retryable:
 * a pipeline that does not exist was "try again". A runtime that ran and
 * exited non-zero refused: 422 RUNTIME_REFUSED, in the words of the `error`
 * it printed, with the library's place taken out, never retryable. One that
 * gave no answer (did not start, died by a signal, or not in time) is 503
 * RUNTIME_UNREACHABLE or RUNTIME_TIMEOUT, retryable.
 */
export function runtimeRefusal(result: RuntimeCommandResult, libraryRoot: string): GatewayError {
  if (result.unanswered === "timed-out") {
    return new GatewayError({ code: ErrorCode.RUNTIME_TIMEOUT, message: "The runtime did not answer in time." });
  }
  if (result.unanswered === "not-started" || result.exitCode <= 0) {
    return new GatewayError({ code: ErrorCode.RUNTIME_UNREACHABLE, message: "The runtime could not be started, or stopped before it answered." });
  }
  const said = saidError(result.stdout) ?? (result.stderr.trim() || null);
  return new GatewayError({
    code: ErrorCode.RUNTIME_REFUSED,
    message: said ? withoutLibraryPlace(said, libraryRoot) : `The runtime refused (exit code ${result.exitCode}).`,
    details: { exitCode: result.exitCode },
  });
}

/** The `error` of the last JSON object the runtime printed, if it printed one. */
function saidError(stdout: string): string | null {
  const candidates = [stdout.trim(), ...stdout.trim().split("\n").reverse()];
  for (const text of candidates) {
    try {
      const parsed = JSON.parse(text) as { error?: unknown };
      if (parsed && typeof parsed.error === "string" && parsed.error.length > 0) return parsed.error;
    } catch { /* not JSON */ }
  }
  return null;
}

// ── Client ──────────────────────────────────────────────────────────────────

export class RuntimeClient {
  private readonly cliPath: string;
  private readonly defaultTimeoutMs: number;
  private readonly libraryRoot: string;
  private readonly log: (msg: string) => void;

  constructor(options: RuntimeClientOptions) {
    this.cliPath = options.cliPath ?? this.discoverCli();
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 60_000;
    this.libraryRoot = options.libraryRoot;
    this.log = options.log ?? (() => {});
  }

  /** Built-in pipeline definitions, resolved as a package rather than guessed. */
  private static builtinPipelines(): string {
    return builtinPipelinesPath();
  }

  /**
   * Locate the runtime CLI by resolving the package, not by guessing paths.
   *
   * This previously tried three hardcoded sibling directories and then fell
   * back to bare "vpr" on PATH — so a layout change silently downgraded the
   * gateway to whatever "vpr" happened to mean on the host, or to nothing.
   * ADR-0026 requires package resolution; the workspace makes it exact.
   */
  private discoverCli(): string {
    try {
      return createRequire(import.meta.url).resolve("@studio/runtime/cli");
    } catch {
      throw new Error(
        "Cannot resolve @studio/runtime. The gateway requires the runtime as a " +
          "workspace dependency; run `bun install` at the repository root. " +
          "Falling back to a PATH binary is not supported because it cannot be " +
          "version-matched to the contracts this gateway was built against.",
      );
    }
  }

  /**
   * Check if the runtime is reachable.
   *
   * The doctor exits non-zero when the library has findings. It ran and it
   * answered: the runtime is there, and what it found is the state of the
   * library, not of the runtime. Reporting that as "down" made every library
   * with one old episode short of a folder look like a broken install.
   */
  async health(signal?: AbortSignal): Promise<{ reachable: boolean; version?: string; error?: string; library?: { errors: number; warnings: number } }> {
    try {
      const result = await this.doctor(signal);
      if (result.ok && result.data) {
        return { reachable: true, version: (result.data as Record<string, unknown>).version as string };
      }
      const library = RuntimeClient.libraryFindings(result.stdout);
      if (library) return { reachable: true, library };
      return { reachable: false, error: result.error ?? "Doctor command failed" };
    } catch (err) {
      return { reachable: false, error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** How many errors and warnings a doctor report holds, or null when the text is not one. */
  static libraryFindings(stdout: string): { errors: number; warnings: number } | null {
    try {
      const report = JSON.parse(stdout) as { findings?: { code?: unknown }[] };
      if (!Array.isArray(report.findings)) return null;
      const errors = report.findings.filter((finding) => typeof finding.code === "string" && finding.code.startsWith("E_")).length;
      return { errors, warnings: report.findings.length - errors };
    } catch {
      return null;
    }
  }

  // ── Command wrappers ──────────────────────────────────────────────────────

  /** vpr init <channel>/<series>/<episode> */
  async init(ref: EpisodeRef, pipeline?: string): Promise<RuntimeCommandResult> {
    const episodeRef = `${ref.channel}/${ref.series}/${ref.episode}`;
    const args = ["init", episodeRef];
    if (pipeline) args.push("--pipeline", pipeline);
    return this.exec(args);
  }

  /** vpr resolve <channel>/<series>/<episode> [--pipeline <name>] */
  async resolve(ref: EpisodeRef, pipeline?: string): Promise<RuntimeCommandResult> {
    const args = ["resolve", `${ref.channel}/${ref.series}/${ref.episode}`];
    if (pipeline) args.push("--pipeline", pipeline);
    return this.exec(args);
  }

  /** vpr doctor */
  async doctor(signal?: AbortSignal): Promise<RuntimeCommandResult> {
    return this.exec(["doctor"], { signal });
  }

  // ── Execution ─────────────────────────────────────────────────────────────

  private exec(
    args: string[],
    options?: { timeoutMs?: number; /** Ends the command when it aborts. */ signal?: AbortSignal },
  ): Promise<RuntimeCommandResult> {
    const startMs = Date.now();
    const timeoutMs = options?.timeoutMs ?? this.defaultTimeoutMs;

    return new Promise<RuntimeCommandResult>((resolve) => {
      let stdout = "";
      let stderr = "";
      let settled = false;

      const done = (result: RuntimeCommandResult) => {
        if (settled) return;
        settled = true;
        result.durationMs = Date.now() - startMs;
        resolve(result);
      };

      // The CLI requires --library explicitly; it does not read
      // AVG_LIBRARY_ROOT. Passing only the environment variable made every
      // runtime call exit 1 with "--library <path> is required", which surfaced
      // as runtime "down" in /health.
      const fullArgs = [...args, "--library", this.libraryRoot, "--json"];
      const env = {
        ...process.env,
        AVG_LIBRARY_ROOT: this.libraryRoot,
        // Where the built-in pipeline definitions live. Without this the
        // runtime searches only the library and reports "Pipeline not found"
        // for every episode, because no series carries its own copy.
        AVG_BUILTIN_PIPELINES: process.env.AVG_BUILTIN_PIPELINES ?? RuntimeClient.builtinPipelines(),
      };

      this.log?.(`RuntimeClient: vpr ${fullArgs.join(" ")}`);

      let proc: ChildProcess;
      try {
        if (this.cliPath.endsWith(".ts")) {
          proc = spawn("npx", ["tsx", this.cliPath, ...fullArgs], {
            env,
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
            ...(options?.signal ? { signal: options.signal } : {}),
          });
        } else {
          const own = ownRuntime([this.cliPath, ...fullArgs]);
          proc = spawn(own.command, own.args, {
            env,
            stdio: ["ignore", "pipe", "pipe"],
            windowsHide: true,
            ...(options?.signal ? { signal: options.signal } : {}),
          });
        }
      } catch (err) {
        done({
          ok: false,
          exitCode: -1,
          stdout: "",
          stderr: "",
          error: err instanceof Error ? err.message : String(err),
          durationMs: 0,
          unanswered: "not-started",
        });
        return;
      }

      hearPipes(proc);
      // Timeout
      const timer = setTimeout(() => {
        proc.kill("SIGTERM");
        done({
          ok: false,
          exitCode: -1,
          stdout,
          stderr,
          error: `Command timed out after ${timeoutMs}ms: vpr ${args.join(" ")}`,
          durationMs: 0,
          unanswered: "timed-out",
        });
      }, timeoutMs);

      // Collect stdout
      const rl = createInterface({ input: proc.stdout! });
      rl.on("line", (line) => {
        stdout += line + "\n";
      });

      // Collect stderr
      const errRl = createInterface({ input: proc.stderr! });
      errRl.on("line", (line) => {
        stderr += line + "\n";
      });

      proc.on("close", (code) => {
        clearTimeout(timer);
        const exitCode = code ?? -1;

        if (exitCode !== 0) {
          done({
            ok: false,
            exitCode,
            stdout: stdout.trim(),
            stderr: stderr.trim(),
            error: stderr.trim() || `vpr exited with code ${exitCode}`,
            durationMs: 0,
          });
          return;
        }

        // Parse JSON output — prefer full document over line-by-line
        let data: Record<string, unknown> | undefined;
        try {
          const trimmed = stdout.trim();
          if (trimmed) {
            // Try full document first (multi-line JSON objects)
            try {
              data = JSON.parse(trimmed);
            } catch {
              // Fall back to newline-delimited JSON objects
              const lines = trimmed.split("\n");
              for (const line of lines) {
                try {
                  const parsed = JSON.parse(line);
                  if (typeof parsed === "object" && parsed !== null) {
                    data = parsed as Record<string, unknown>;
                  }
                } catch {
                  // skip non-JSON lines
                }
              }
            }
          }
        } catch {
          // Non-JSON output is OK for some commands
        }

        done({
          ok: true,
          exitCode,
          stdout: stdout.trim(),
          stderr: stderr.trim(),
          data,
          durationMs: 0,
        });
      });

      proc.on("error", (err) => {
        clearTimeout(timer);
        done({
          ok: false,
          exitCode: -1,
          stdout: stdout.trim(),
          stderr: stderr.trim(),
          error: err.message,
          durationMs: 0,
        });
      });
    });
  }
}

// ── Factory ─────────────────────────────────────────────────────────────────

export function createRuntimeClient(
  libraryRoot: string,
  opts?: Partial<RuntimeClientOptions>,
): RuntimeClient {
  return new RuntimeClient({ libraryRoot, ...opts });
}
