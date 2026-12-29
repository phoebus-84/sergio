// ---------------------------------------------------------------------------
// Codex app-server client (JSON-RPC over stdio)
// ---------------------------------------------------------------------------
// `codex app-server` speaks JSON-RPC 2.0 without the "jsonrpc" field, one
// object per line, both ways (its generated schema, `codex app-server
// generate-json-schema`, 0.179.0). The client writes requests `{id, method,
// params}` and notifications `{method, params}`; it reads answers `{id,
// result}` or `{id, error: {code, message}}`, notifications `{method,
// params}`, and requests of the server's own `{id, method, params}` (an
// approval, an elicitation), which it passes on for the session to answer.
// Lines are read by lines.ts, as Pi's are.
// ---------------------------------------------------------------------------

import { holdStartFolder } from "./start-folder.js";
import { spawn, type ChildProcess } from "node:child_process";
import { hearPipes } from "../lib/pipes.js";
import { EventEmitter } from "node:events";
import { MAX_LINE_BYTES, readLines } from "./lines.js";

export type CodexRequestId = string | number;

/** An answer of Codex's to a request: its result, or its error. */
export interface CodexAnswer {
  id: CodexRequestId;
  result?: unknown;
  error?: { code?: number; message?: string; data?: unknown };
}

/** A request of Codex's to the client (an approval, an elicitation, …). */
export interface CodexServerRequest {
  id: CodexRequestId;
  method: string;
  params: Record<string, unknown>;
}

/** How Codex's process ended: its code or signal, and the last line it wrote on stderr. */
export interface CodexExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  said: string | null;
}

export interface CodexClientOptions {
  command: string;
  args: string[];
  cwd: string;
  /** The whole environment Codex is started with (codexSpawnEnv). */
  env: NodeJS.ProcessEnv;
  defaultTimeoutMs?: number;
  /** The longest line read from Codex, in bytes (MAX_LINE_BYTES when omitted). */
  maxLineBytes?: number;
}

/** Codex answered a request with an error, in its words. */
export class CodexRequestError extends Error {
  constructor(readonly method: string, readonly code: number | null, reason: string | undefined) {
    super(reason && reason.trim() ? reason : `Codex refused "${method}"`);
    this.name = "CodexRequestError";
  }
}

export class CodexTimeoutError extends Error {
  constructor(method: string, timeoutMs: number) {
    super(`Codex did not answer "${method}" within ${timeoutMs} ms`);
    this.name = "CodexTimeoutError";
  }
}

export class CodexDisconnectedError extends Error {
  constructor(message = "Codex's app-server is not running") {
    super(message);
    this.name = "CodexDisconnectedError";
  }
}

type State = "disconnected" | "connected" | "shutdown";

export class CodexClient extends EventEmitter {
  private proc: ChildProcess | null = null;
  private reader: { close(): void } | null = null;
  private state: State = "disconnected";
  private next = 0;
  private readonly pending = new Map<CodexRequestId, {
    method: string;
    onAnswer?: (answer: CodexAnswer) => void;
    resolve: (value: unknown) => void;
    reject: (error: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  private lastStderrLine: string | null = null;
  /** How Codex ended, once it has. */
  private ended: string | null = null;
  private readonly defaultTimeoutMs: number;
  private readonly maxLineBytes: number;

  constructor(private readonly options: CodexClientOptions) {
    super();
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 30_000;
    this.maxLineBytes = options.maxLineBytes ?? MAX_LINE_BYTES;
  }

  get connected(): boolean { return this.state === "connected"; }
  get processPid(): number | null { return this.proc?.pid ?? null; }
  /** The last line Codex wrote on stderr, or null. */
  get lastStderr(): string | null { return this.lastStderrLine; }

  /** Starts Codex; resolves once it is spawned, rejects when it cannot be. */
  async connect(): Promise<void> {
    holdStartFolder("Codex", this.options.cwd);
    return new Promise((resolve, reject) => {
      const p = spawn(this.options.command, this.options.args, {
        cwd: this.options.cwd,
        stdio: ["pipe", "pipe", "pipe"],
        env: this.options.env,
        windowsHide: true,
      });
      hearPipes(p);
      let started = false;
      p.on("error", (error) => {
        if (!started) return reject(new Error(`Codex did not start: ${error.message}`));
        this.emit("stderr", `Codex's process: ${error.message}`);
      });
      p.on("spawn", () => {
        started = true;
        this.state = "connected";
        resolve();
      });
      // Gone once its output has been read to the end ("close"), so what it
      // said last on stderr is known; "exit" can come before that.
      let gone = false;
      const disconnect = (code: number | null, signal: NodeJS.Signals | null) => {
        if (gone) return;
        gone = true;
        this.onExit(code, signal);
      };
      p.on("exit", (code, signal) => { setTimeout(() => disconnect(code, signal), 1000).unref?.(); });
      p.on("close", (code: number | null, signal: NodeJS.Signals | null) => disconnect(code, signal));

      p.stderr?.setEncoding("utf-8");
      let buffer = "";
      const said = (line: string) => {
        if (!line.trim()) return;
        this.lastStderrLine = line;
        this.emit("stderr", line);
      };
      p.stderr?.on("data", (chunk: string) => {
        buffer += chunk;
        const lines = buffer.split("\n");
        buffer = lines.pop() ?? "";
        lines.forEach(said);
      });
      p.stderr?.on("end", () => { said(buffer); buffer = ""; });

      if (p.stdout) {
        this.reader = readLines(p.stdout, (line) => this.onLine(line), this.maxLineBytes, (bytes) => this.emit("dropped", bytes));
      }
      this.proc = p;
    });
  }

  /**
   * Sends a request and waits for its answer: the result, or a
   * CodexRequestError with Codex's words. `onAnswer` is called as soon as the
   * answer is read, before any line Codex wrote after it (a turn/start's
   * answer is followed at once by its turn's first notifications).
   */
  request(method: string, params: unknown, options: { timeoutMs?: number; onAnswer?: (answer: CodexAnswer) => void } = {}): Promise<unknown> {
    // A Codex that reads no more is ending: its end refuses what waits, with what it said last.
    if (this.state !== "connected") return Promise.reject(new CodexDisconnectedError(this.ended ?? undefined));
    const id = this.next++;
    const timeoutMs = options.timeoutMs ?? this.defaultTimeoutMs;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.pending.delete(id)) reject(new CodexTimeoutError(method, timeoutMs));
      }, timeoutMs);
      this.pending.set(id, { method, resolve, reject, timer, ...(options.onAnswer ? { onAnswer: options.onAnswer } : {}) });
      this.write({ id, method, params });
    });
  }

  /** Sends a notification (no answer). */
  notify(method: string, params?: unknown): void {
    this.write(params === undefined ? { method } : { method, params });
  }

  /** Answers a request of Codex's. */
  respond(id: CodexRequestId, result: unknown): void {
    this.write({ id, result });
  }

  /** Answers a request of Codex's with an error. */
  refuse(id: CodexRequestId, code: number, message: string): void {
    this.write({ id, error: { code, message } });
  }

  async shutdown(): Promise<void> {
    const wasRunning = this.state === "connected";
    this.state = "shutdown";
    for (const [, waiting] of this.pending) {
      clearTimeout(waiting.timer);
      waiting.reject(new CodexDisconnectedError("Codex's session is shutting down"));
    }
    this.pending.clear();
    this.reader?.close();
    this.reader = null;
    const p = this.proc;
    if (p && wasRunning && p.exitCode == null && p.signalCode == null) {
      p.stdin?.end();
      p.kill("SIGTERM");
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          if (p.exitCode == null && p.signalCode == null) p.kill("SIGKILL");
          resolve();
        }, 5000);
        p.once("exit", () => { clearTimeout(timer); resolve(); });
      });
    }
    this.proc = null;
    this.state = "disconnected";
  }

  on(event: "notification", listener: (method: string, params: Record<string, unknown>) => void): this;
  on(event: "server-request", listener: (request: CodexServerRequest) => void): this;
  on(event: "stderr", listener: (line: string) => void): this;
  /** A line Codex wrote over the bound, not read: its size in bytes. */
  on(event: "dropped", listener: (bytes: number) => void): this;
  on(event: "exit", listener: (exit: CodexExit) => void): this;
  on(event: string, listener: (...args: any[]) => void): this {
    return super.on(event, listener);
  }

  private write(message: Record<string, unknown>): void {
    if (this.state !== "connected" || !this.proc?.stdin?.writable) return;
    this.proc.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private onExit(code: number | null, signal: NodeJS.Signals | null): void {
    const wasConnected = this.state === "connected";
    this.state = "disconnected";
    const said = this.lastStderrLine;
    this.ended = `Codex exited (code=${code}, signal=${signal})${said ? `: ${said}` : ""}`;
    for (const [, waiting] of this.pending) {
      clearTimeout(waiting.timer);
      waiting.reject(new CodexDisconnectedError(this.ended));
    }
    this.pending.clear();
    this.reader?.close();
    this.reader = null;
    if (wasConnected) this.emit("exit", { code, signal, said } satisfies CodexExit);
  }

  private onLine(line: string): void {
    let message: Record<string, unknown>;
    try {
      message = JSON.parse(line) as Record<string, unknown>;
    } catch {
      this.emit("stderr", `Codex wrote a line that is not JSON: ${line.slice(0, 200)}`);
      return;
    }
    if (!message || typeof message !== "object") return;
    const id = message.id;
    const hasId = typeof id === "string" || typeof id === "number";
    if (typeof message.method === "string") {
      const params = message.params && typeof message.params === "object" ? message.params as Record<string, unknown> : {};
      if (hasId) this.emit("server-request", { id, method: message.method, params } satisfies CodexServerRequest);
      else this.emit("notification", message.method, params);
      return;
    }
    if (!hasId) {
      // An error Codex could not tie to a request: a line it could not read.
      const error = message.error as { message?: string } | undefined;
      if (error) this.emit("stderr", `Codex refused a line: ${error.message ?? "no reason given"}`);
      return;
    }
    const waiting = this.pending.get(id);
    if (!waiting) return;
    clearTimeout(waiting.timer);
    this.pending.delete(id);
    const answer = message as unknown as CodexAnswer;
    try { waiting.onAnswer?.(answer); } catch { /* the caller's problem */ }
    if (answer.error) waiting.reject(new CodexRequestError(waiting.method, typeof answer.error.code === "number" ? answer.error.code : null, answer.error.message));
    else waiting.resolve(answer.result);
  }
}
