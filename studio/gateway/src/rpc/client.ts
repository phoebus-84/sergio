// ---------------------------------------------------------------------------
// Pi RPC JSONL client
// ---------------------------------------------------------------------------
// Communicates with Pi over stdin/stdout using strict JSONL framing.
// Uses a custom \n-only parser (NOT Node readline) to preserve
// U+2028/U+2029 inside JSON strings without splitting records.
// ---------------------------------------------------------------------------

import { ChildProcess, spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { OPERATOR_KEY_ENV, HEADLESS_ENV } from "@studio/contracts/src/operator-key.mjs";

// ── Types ───────────────────────────────────────────────────────────────────
// Pi's RPC, as `docs/rpc.md` of @earendil-works/pi-coding-agent says it: a
// command is one JSON line `{id, type, ...fields}` on Pi's stdin; Pi answers
// it with `{id, type: "response", command, success, data?, error?}`, `error`
// as text; everything else Pi writes is an event, a flat object named by its
// `type`, or a request of an extension to a person (`extension_ui_request`).

export type RequestId = string;

/** A command Pi takes: its `type` and its own fields (`message`, `streamingBehavior`, …). */
export interface PiCommand {
  type: string;
  [field: string]: unknown;
}

/** Pi's answer to a command. */
export interface PiResponse {
  id?: RequestId;
  type: "response";
  command?: string;
  success: boolean;
  data?: unknown;
  error?: string;
}

/** An event of Pi's: its type, and its other fields as `data`. */
export interface RpcEvent {
  type: string;
  data: Record<string, unknown>;
}

/** How Pi's process ended: its code or signal, and the last line it wrote on stderr. */
export interface PiExit {
  code: number | null;
  signal: NodeJS.Signals | null;
  said: string | null;
}

/** What an extension asked of a person, as the client passes it on. */
export interface PiUiRequest {
  id: string;
  method: string;
  title?: string;
  message?: string;
  /** A notice's level: "info", "warning" or "error". */
  notifyType?: string;
  /** A dialog, which blocks Pi until it is answered: the client refused it. */
  dialog: boolean;
}

export interface RpcClientOptions {
  piCommand?: string;
  piArgs?: string[];
  cwd?: string;
  defaultTimeoutMs?: number;
  /** The longest line read from Pi, in bytes (MAX_PI_LINE_BYTES when omitted). */
  maxLineBytes?: number;
  /** The environment Pi's is made from (see piSpawnEnv); this process's when omitted. */
  env?: NodeJS.ProcessEnv;
  /** The gateway that starts Pi: its address and token, handed to Pi (see piSpawnEnv). */
  gateway?: AgentGateway;
}

/** Where an agent the gateway starts reaches it, and the token it may use. */
export interface AgentGateway {
  url: string;
  token: string;
}

/** The gateway's address for an agent on this machine: a wildcard host is reached on loopback. */
export function agentGatewayUrl(host: string, port: number): string {
  const reachable = host === "0.0.0.0" || host === "::" || host === "" ? "127.0.0.1" : host;
  return `http://${reachable.includes(":") ? `[${reachable}]` : reachable}:${port}`;
}

export type RpcState =
  | "disconnected" | "starting" | "connected"
  | "degraded" | "reconnecting" | "shutdown";

/**
 * The environment Pi is spawned with: everything this process has, minus
 * the operator key's location (avg-qr4.3). Pi must never be given, pointed
 * at, or able to discover through its config the operator key file — an
 * operator who exported `AVG_OPERATOR_KEY_FILE` for the gateway or the CLI
 * would otherwise hand that same pointer to every Pi session, and Pi holds
 * only the agent token.
 */
export function piSpawnEnv(env: NodeJS.ProcessEnv = process.env, gateway?: AgentGateway): NodeJS.ProcessEnv {
  const { [OPERATOR_KEY_ENV]: _operatorKeyFile, ...rest } = env;
  // Headless (avg-qr4.3 final review, I4): Pi's bash tool runs `vpr` as the
  // operator's own user, and the CLI's default key path made that shell the
  // operator by accident. With this set, `resolveCliCredential` answers
  // "agent" without reading the key. It stops accidents, not a process that
  // unsets it and reads the file itself — that boundary is avg-qr4.8.
  return {
    ...rest,
    [HEADLESS_ENV]: "1",
    // The agent token is this gateway's: an agent started in an episode's
    // folder or in the library finds no .gateway-token there, and a .env may
    // hold an old one. The environment comes before any file the agent reads.
    ...(gateway ? { AVG_GATEWAY_URL: gateway.url, AVG_GATEWAY_TOKEN: gateway.token } : {}),
  };
}

// ── Errors ──────────────────────────────────────────────────────────────────

export enum RpcErrorCode {
  TIMEOUT = -32000,
  DISCONNECTED = -32001,
  INVALID_RESPONSE = -32002,
  PROTOCOL_ERROR = -32003,
  REFUSED = -32004,
}

/** The methods of an extension's requests that block Pi until a person answers (docs/rpc.md). */
const DIALOGS = new Set(["select", "confirm", "input", "editor"]);

export class RpcTimeoutError extends Error {
  code = RpcErrorCode.TIMEOUT;
  constructor(requestId: RequestId, timeoutMs: number) {
    super(`RPC request ${requestId} timed out after ${timeoutMs}ms`);
    this.name = "RpcTimeoutError";
  }
}

/** Pi refused a command: `success: false`, with its reason as Pi said it. */
export class PiCommandError extends Error {
  code = RpcErrorCode.REFUSED;
  constructor(readonly command: string, reason: string | undefined) {
    super(reason && reason.trim() ? reason : `Pi refused "${command}"`);
    this.name = "PiCommandError";
  }
}

export class RpcDisconnectedError extends Error {
  code = RpcErrorCode.DISCONNECTED;
  constructor(message = "Pi RPC connection is not active") {
    super(message);
    this.name = "RpcDisconnectedError";
  }
}

// ── Custom line parser ──────────────────────────────────────────────────────

/**
 * The longest line read from Pi, in bytes. Pi's `tool_execution_end` carries
 * a tool's whole result, a picture's base64 included, so a line of several
 * megabytes is ordinary; the bound stays, so that a runaway line cannot fill
 * the gateway's memory. A line over it is not read: the client says it
 * ("dropped", with its size).
 */
export const MAX_PI_LINE_BYTES = 16 * 1024 * 1024;

/**
 * Parse lines from a Readable stream using only \n as delimiter, on bytes:
 * U+2028 and U+2029 inside JSON strings do not split a record, and a line
 * over `maxLineBytes` is skipped to its end, never held whole, and said by
 * its size.
 */
function parseLines(
  stream: NodeJS.ReadableStream,
  onLine: (line: string) => void,
  maxLineBytes: number,
  onDropped: (bytes: number) => void,
): { close(): void } {
  let parts: Buffer[] = [];
  let size = 0;
  let over = false;

  const onData = (chunk: Buffer | string): void => {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk, "utf-8") : chunk;
    let start = 0;
    for (;;) {
      // A newline is one byte in UTF-8, never inside another character's.
      const nl = bytes.indexOf(0x0a, start);
      const piece = bytes.subarray(start, nl === -1 ? bytes.length : nl);
      size += piece.length;
      if (!over && size > maxLineBytes) {
        over = true;
        parts = [];
      }
      if (!over) parts.push(piece);
      if (nl === -1) return;
      start = nl + 1;

      if (over) {
        onDropped(size);
      } else {
        // Strip trailing CR; skip empty / whitespace-only lines
        const line = Buffer.concat(parts, size).toString("utf-8").replace(/\r$/, "");
        if (line.trim()) onLine(line);
      }
      parts = [];
      size = 0;
      over = false;
    }
  };

  stream.on("data", onData);

  return {
    close() {
      stream.off("data", onData);
    },
  };
}

// ── Pi RPC Client ───────────────────────────────────────────────────────────

export class PiRpcClient extends EventEmitter {
  private piCmd: string;
  private piArgs: string[];
  private cwd: string;
  private defaultTimeoutMs: number;
  private maxLineBytes: number;
  private proc: ChildProcess | null = null;
  private parser: { close(): void } | null = null;
  private state: RpcState = "disconnected";
  private pending = new Map<RequestId, {
    command: string;
    onAnswer?: (response: PiResponse) => void;
    resolve: (v: unknown) => void;
    reject: (e: Error) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  private reqCounter = 0;
  private stderrBuf: string[] = [];
  private lastStderrLine: string | null = null;
  private readonly gateway: AgentGateway | undefined;
  private readonly env: NodeJS.ProcessEnv;

  constructor(options: RpcClientOptions = {}) {
    super();
    this.gateway = options.gateway;
    this.env = options.env ?? process.env;
    this.piCmd = options.piCommand ?? "pi";
    this.piArgs = options.piArgs ?? [];
    this.cwd = options.cwd ?? process.cwd();
    this.defaultTimeoutMs = options.defaultTimeoutMs ?? 30_000;
    this.maxLineBytes = options.maxLineBytes ?? MAX_PI_LINE_BYTES;
  }

  // ── Connection ────────────────────────────────────────────────────────

  async connect(): Promise<void> {
    if (this.state === "connected") return;
    this.setState("starting");

    return new Promise<void>((resolveCb, rejectCb) => {
      const p = spawn(this.piCmd, this.piArgs, {
        cwd: this.cwd,
        stdio: ["pipe", "pipe", "pipe"],
        // Not a bare `{ ...process.env }` (avg-qr4.3): see `piSpawnEnv`.
        env: piSpawnEnv(this.env, this.gateway),
        windowsHide: true,
      });

      p.on("error", (err) => {
        this.setState("disconnected");
        rejectCb(new Error(`Failed to start Pi process: ${err.message}`));
      });

      // Gone once its output has been read to the end ("close"), so what it
      // said last on stderr is known; "exit" can come before that. A process
      // whose output a child of its own holds open is gone a second after its
      // exit all the same.
      let gone = false;
      const disconnect = (code: number | null, signal: NodeJS.Signals | null) => {
        if (gone) return;
        gone = true;
        this.onDisconnect(code, signal);
      };
      p.on("exit", (code, signal) => {
        setTimeout(() => disconnect(code, signal), 1000).unref?.();
      });
      p.on("close", (code: number | null, signal: NodeJS.Signals | null) => disconnect(code, signal));

      // Stderr — diagnostics only, never interferes with framing
      if (p.stderr) {
        p.stderr.setEncoding("utf-8");
        let buf = "";
        p.stderr.on("data", (chunk: string) => {
          buf += chunk;
          const lines = buf.split("\n");
          buf = lines.pop() ?? "";
          for (const line of lines) {
            if (line.trim()) {
              this.stderrBuf.push(line);
              this.lastStderrLine = line;
              this.emit("stderr", line);
            }
          }
        });
        p.stderr.on("end", () => {
          if (buf.trim()) {
            this.stderrBuf.push(buf);
            this.lastStderrLine = buf;
            this.emit("stderr", buf);
          }
          buf = "";
        });
      }

      // Stdout — custom \n-only line parser
      if (p.stdout) {
        this.parser = parseLines(p.stdout, (line) => {
          this.onLine(line);
        }, this.maxLineBytes, (bytes) => this.emit("dropped", bytes));
      }

      this.proc = p;
      this.setState("connected");
      resolveCb();
    });
  }

  async shutdown(): Promise<void> {
    this.setState("shutdown");

    // Reject pending requests
    for (const [, pen] of this.pending) {
      clearTimeout(pen.timer);
      pen.reject(new RpcDisconnectedError("Pi shutting down"));
    }
    this.pending.clear();

    if (this.parser) {
      this.parser.close();
      this.parser = null;
    }

    // A process that has already exited has nothing to end, and no exit to wait for.
    const running = this.proc && this.proc.exitCode == null && this.proc.signalCode == null;
    if (this.proc && running && !this.proc.killed) {
      this.proc.kill("SIGTERM");
      await new Promise<void>((resolveCb) => {
        const t = setTimeout(() => {
          if (this.proc && !this.proc.killed) this.proc.kill("SIGKILL");
          resolveCb();
        }, 5000);
        this.proc?.on("exit", () => { clearTimeout(t); resolveCb(); });
      });
    }

    this.proc = null;
    this.setState("disconnected");
  }

  // ── Request / Response ────────────────────────────────────────────────

  /**
   * Sends Pi a command and waits for its answer: the answer's `data` when Pi
   * took it, a PiCommandError with Pi's reason when it refused it.
   *
   * `onAnswer` is called with the answer as soon as it is read, before any
   * line Pi wrote after it: a promise's continuation runs later, after the
   * events Pi may have written in the same breath (a prompt's answer is
   * followed at once by its turn's first events).
   */
  async request(command: PiCommand, timeoutMs?: number, onAnswer?: (response: PiResponse) => void): Promise<unknown> {
    if (this.state !== "connected") throw new RpcDisconnectedError();

    const id = this.nextId();
    const timeout = timeoutMs ?? this.defaultTimeoutMs;

    return new Promise((resolveCb, rejectCb) => {
      const timer = setTimeout(() => {
        if (this.pending.has(id)) {
          this.pending.delete(id);
          rejectCb(new RpcTimeoutError(id, timeout));
        }
      }, timeout);

      this.pending.set(id, { command: command.type, resolve: resolveCb, reject: rejectCb, timer, ...(onAnswer ? { onAnswer } : {}) });

      if (!this.proc?.stdin?.writable) {
        clearTimeout(timer);
        this.pending.delete(id);
        rejectCb(new RpcDisconnectedError("Pi stdin not writable"));
        return;
      }

      this.proc.stdin.write(JSON.stringify({ ...command, id }) + "\n", (err) => {
        if (err) {
          clearTimeout(timer);
          this.pending.delete(id);
          rejectCb(new Error(`Failed to write RPC request: ${err.message}`));
        }
      });
    });
  }

  /** Writes a line Pi expects no answer to (an answer to an extension's dialog). */
  private write(line: Record<string, unknown>): void {
    if (this.state !== "connected" || !this.proc?.stdin?.writable) return;
    this.proc.stdin.write(JSON.stringify(line) + "\n");
  }

  // ── Accessors ─────────────────────────────────────────────────────────

  get currentState(): RpcState { return this.state; }
  get processPid(): number | null { return this.proc?.pid ?? null; }

  get recentStderr(): string[] {
    const lines = [...this.stderrBuf];
    this.stderrBuf = [];
    return lines;
  }

  /** The last line Pi wrote on stderr, or null: why it stopped or waits, as often as not. */
  get lastStderr(): string | null { return this.lastStderrLine; }

  get pendingCount(): number { return this.pending.size; }

  // ── Event emitter overloads ──────────────────────────────────────────

  on(event: "state", listener: (state: RpcState) => void): this;
  on(event: "event", listener: (event: RpcEvent) => void): this;
  on(event: "stderr", listener: (line: string) => void): this;
  on(event: "ui-request", listener: (request: PiUiRequest) => void): this;
  on(event: "exit", listener: (exit: PiExit) => void): this;
  /** A line Pi wrote over the bound (`maxLineBytes`), not read: its size in bytes. */
  on(event: "dropped", listener: (bytes: number) => void): this;
  on(event: string, listener: (...args: any[]) => void): this {
    return super.on(event, listener);
  }

  // ── Internals ─────────────────────────────────────────────────────────

  private nextId(): RequestId {
    this.reqCounter += 1;
    return `rpc-${Date.now()}-${this.reqCounter}`;
  }

  private setState(newState: RpcState): void {
    if (this.state !== newState) {
      this.state = newState;
      this.emit("state", newState);
    }
  }

  private onDisconnect(code: number | null, signal: NodeJS.Signals | null): void {
    const wasConnected = this.state === "connected";
    this.setState("disconnected");
    // What Pi last said on stderr is why it stopped, as often as not ("No
    // models available"): it goes with the refusal of what was waiting.
    const last = this.stderrBuf.at(-1);
    const said = last ? `: ${last}` : "";

    for (const [, pen] of this.pending) {
      clearTimeout(pen.timer);
      pen.reject(new RpcDisconnectedError(`Pi process exited (code=${code}, signal=${signal})${said}`));
    }
    this.pending.clear();

    if (this.parser) {
      this.parser.close();
      this.parser = null;
    }

    this.emit("exit", { code, signal, said: last ?? null });
    if (wasConnected) this.setState("reconnecting");
  }

  private onLine(line: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(line) as Record<string, unknown>;
    } catch {
      this.emit("stderr", `RPC unparseable: ${line.slice(0, 200)}`);
      return;
    }
    if (!msg || typeof msg !== "object" || typeof msg.type !== "string") {
      this.emit("stderr", `RPC line without a type: ${line.slice(0, 200)}`);
      return;
    }

    // By its type first: an extension's request carries an id of its own,
    // which is not a command's.
    if (msg.type === "response") {
      this.onResponse(msg as unknown as PiResponse);
      return;
    }
    if (msg.type === "extension_ui_request") {
      this.onUiRequest(msg);
      return;
    }
    const { type, ...data } = msg;
    this.emit("event", { type, data } satisfies RpcEvent);
  }

  private onResponse(response: PiResponse): void {
    const pen = typeof response.id === "string" ? this.pending.get(response.id) : undefined;
    if (!pen || response.id === undefined) {
      // A line Pi could not read (`command: "parse"`), or an answer to a
      // command no one waits for any more.
      if (response.success === false) this.emit("stderr", `Pi refused a line: ${response.error ?? response.command ?? "no reason given"}`);
      return;
    }
    clearTimeout(pen.timer);
    this.pending.delete(response.id);
    try { pen.onAnswer?.(response); } catch { /* the caller's problem */ }
    if (response.success === true) pen.resolve(response.data);
    else pen.reject(new PiCommandError(response.command ?? pen.command, response.error));
  }

  /**
   * Nobody is there to answer an extension's dialog, and Pi waits for the
   * answer: it is refused at once (`cancelled: true`, which an extension
   * reads as no choice, or as `false` to a confirmation). The rest needs no
   * answer. Each is passed on, saying which was refused.
   */
  private onUiRequest(msg: Record<string, unknown>): void {
    const id = typeof msg.id === "string" ? msg.id : "";
    const method = typeof msg.method === "string" ? msg.method : "";
    const dialog = DIALOGS.has(method);
    if (dialog && id) this.write({ type: "extension_ui_response", id, cancelled: true });
    const request: PiUiRequest = {
      id,
      method,
      ...(typeof msg.title === "string" ? { title: msg.title } : {}),
      ...(typeof msg.message === "string" ? { message: msg.message } : {}),
      ...(typeof msg.notifyType === "string" ? { notifyType: msg.notifyType } : {}),
      dialog,
    };
    this.emit("ui-request", request);
  }
}

// ── Helpers ─────────────────────────────────────────────────────────────────

export function uuid(): string {
  return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === "x" ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}
