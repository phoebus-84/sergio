// A stand-in for `codex app-server` that speaks its JSON-RPC over stdio as
// Codex 0.179.0 does (its generated schema, `codex app-server
// generate-json-schema`, and its source at rust-v0.179.0), for the gateway's
// tests: no model, no login, no network. JSON-RPC 2.0 without the "jsonrpc"
// field, one object per line. Each turn says something, runs a shell command
// and a `pva` tool given a marker in their input and output (the tool fails),
// reports its tokens once per model response, says something else, and
// completes; a steer goes into the turn in progress, as Codex's does.
//
//   node scripted-codex.mjs <control directory> [codex's own arguments…]
//
// The test steers it through files in the control directory (one it looks for
// over and over and reads, `die`, is written by `writeWhole` of whole-file.ts, so that
// it is never read before it is filled):
//   version           what `--version` prints after `codex-cli ` (0.179.0 when absent)
//   fail-start        exit at once, code 1, saying this file's text on stderr (removed)
//   logged-out        account/read answers no account, `requiresOpenaiAuth: true`
//   hold-login        leave account/read unanswered until this file is removed
//   login-holding     written by this script while it leaves one unanswered (removed after)
//   hold              hold each turn before its end, until `release` or an interrupt
//   holding           written by this script while it holds (removed after)
//   release           written by the test to end the turn held
//   refuse            answer turn/start and turn/steer with an error, this file's text
//   fail-turn         complete each turn as failed, with this file's text as its error
//   interrupt-refuse  answer turn/interrupt with an error, this file's text
//   interrupt-silent  never answer turn/interrupt (the turn goes on)
//   approval          ask for a command's approval in each turn, and go on once answered
//   elicitation       ask for an MCP elicitation in each turn, and go on once answered
//   subagent          a sub-agent's thread says something in each turn
//   picture           n: the pva tool's result carries a picture whose base64 is n bytes
//   die               exit, code 2, saying this file's text on stderr (removed)
//   order             where the answer to turn/start falls among the turn's notifications:
//                     answer-first (when absent), started-first (after turn/started),
//                     answer-last (after turn/completed), completed-only (no turn/started
//                     and no work: turn/completed, then the answer)
//   item-after-end    the turn's last message is said again after its turn/completed
//   stray-end         each turn begins with a turn/completed of another turn of the thread
//   steer-ended       refuse a turn/steer as if the turn had just ended, and end it then (its
//                     turn/completed after the refusal)
//   config-toml       JSON: what the operator's config.toml sets under [mcp_servers.pva], merged
//                     under the command line's `-c mcp_servers.pva.*` (which win), as config/read says
//   hold-answer       hold each turn/start, unanswered and its turn not begun, until `answer-release`
//   answer-holding    written by this script while it holds a turn/start (removed after)
//   files             JSON: what each message has the agent do to files by itself (support/file-work.mjs)
//   models            JSON: the models `model/list` answers (two when absent)
// and it writes:
//   starts.jsonl      each start: {args, cwd, env} (env: the names it was given, and a few values)
//   received.jsonl    each message it took: {text, via: "start" | "steer"}
//   requests.jsonl    each request and notification it read: {method, params}
//   answers.jsonl     each answer to a request of its own: {id, result?, error?}
//   interrupts        one line per turn/interrupt
//   threads           one line per thread id it started (shared by its processes)

import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { workOn } from "./file-work.mjs";

const dir = process.argv[2];
const args = process.argv.slice(3);
const MARKER = "TOOL-INPUT-AND-OUTPUT-MARKER";
const at = (name) => join(dir, name);
const has = (name) => existsSync(at(name));
const text = (name) => readFileSync(at(name), "utf-8");
const take = (name) => {
  const value = text(name);
  rmSync(at(name), { force: true });
  return value;
};
const lines = (name) => (has(name) ? text(name).trim().split("\n").filter(Boolean) : []);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const version = has("version") ? text("version").trim() : "0.179.0";

if (args.includes("--version")) {
  process.stdout.write(`codex-cli ${version}\n`);
  process.exit(0);
}

appendFileSync(at("starts.jsonl"), `${JSON.stringify({
  args,
  cwd: process.cwd(),
  env: {
    names: Object.keys(process.env).sort(),
    CODEX_HOME: process.env.CODEX_HOME ?? null,
    AVG_LIBRARY_ROOT: process.env.AVG_LIBRARY_ROOT ?? null,
    AVG_HEADLESS: process.env.AVG_HEADLESS ?? null,
    AVG_CLAUDE_STATE_DIR: process.env.AVG_CLAUDE_STATE_DIR ?? null,
  },
})}\n`);

if (has("fail-start")) {
  process.stderr.write(`${take("fail-start")}\n`);
  process.exit(1);
}

const out = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const answer = (id, result) => out({ id, result });
const refuse = (id, message, code = -32600) => out({ id, error: { code, message } });
const notify = (method, params) => {
  if (optedOut.has(method)) return;
  out({ method, params });
};

let initialized = false;
let optedOut = new Set();
let threadId = null;
/** The turn in progress: {id, aborted, steering: [], interrupts: [], wake}. */
let turn = null;
let turns = 0;
let requestIds = 0;
const waiting = new Map();
const total = { totalTokens: 0, inputTokens: 0, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 0, reasoningOutputTokens: 0 };

/** Asks the client something and waits for its answer, as Codex waits for an approval. */
function ask(method, params) {
  const id = `server-${++requestIds}`;
  out({ id, method, params });
  return new Promise((resolve) => waiting.set(id, resolve));
}

function received(message, via) {
  appendFileSync(at("received.jsonl"), `${JSON.stringify({ text: message, via })}\n`);
  return lines("received.jsonl").length;
}

/** One report of tokens, as Codex sends after each model response. */
function tokens() {
  const last = { totalTokens: 110, inputTokens: 100, cachedInputTokens: 40, cacheWriteInputTokens: 0, outputTokens: 10, reasoningOutputTokens: 4 };
  for (const key of Object.keys(total)) total[key] += last[key];
  notify("thread/tokenUsage/updated", { threadId, turnId: turn.id, tokenUsage: { total: { ...total }, last, modelContextWindow: 200000 } });
}

const item = (method, value) => notify(method, { item: value, threadId, turnId: turn.id, ...(method === "item/started" ? { startedAtMs: Date.now() } : { completedAtMs: Date.now() }) });
const agentMessage = (id, words, phase) => ({ type: "agentMessage", id, text: words, phase, moderation: null, memoryCitation: null, delivery: null, questions: null });

/** One message answered: a model response that says something and calls two tools, and one that says it is done. */
async function round(message, via) {
  const n = received(message, via);
  if (has("files")) workOn(JSON.parse(text("files")));
  item("item/started", { type: "userMessage", id: `user-${n}`, clientId: null, content: [{ type: "text", text: message, text_elements: [] }] });
  item("item/completed", { type: "userMessage", id: `user-${n}`, clientId: null, content: [{ type: "text", text: message, text_elements: [] }] });
  notify("item/agentMessage/delta", { threadId, turnId: turn.id, itemId: `said-${n}-a`, delta: "On" });
  item("item/completed", agentMessage(`said-${n}-a`, `On it (${n}).`, "commentary"));
  const command = { type: "commandExecution", id: `ce-${n}`, pluginId: null, scriptPath: null, command: `cat ${MARKER}`, cwd: process.cwd(), processId: null, source: "agent", commandActions: [], durationMs: null };
  const tool = { type: "mcpToolCall", id: `mc-${n}`, server: "pva", environmentId: null, tool: "pva_journal", arguments: { note: MARKER }, appContext: null, mcpAppResourceUri: undefined };
  item("item/started", { ...command, status: "inProgress", aggregatedOutput: null, exitCode: null });
  item("item/started", { ...tool, status: "inProgress", result: null, error: null, durationMs: null });
  tokens();
  if (has("approval")) {
    const answered = await ask("item/commandExecution/requestApproval", { threadId, turnId: turn.id, itemId: `ce-${n}`, reason: "It wants to write outside the unit's folder.", command: `cat ${MARKER}` });
    appendFileSync(at("answers.jsonl"), `${JSON.stringify(answered)}\n`);
  }
  if (has("elicitation")) {
    const answered = await ask("mcpServer/elicitation/request", { threadId, turnId: turn.id, serverName: "pva", mode: "form", message: "Which take?", requestedSchema: { type: "object", properties: {} } });
    appendFileSync(at("answers.jsonl"), `${JSON.stringify(answered)}\n`);
  }
  notify("item/commandExecution/outputDelta", { threadId, turnId: turn.id, itemId: `ce-${n}`, delta: MARKER });
  item("item/completed", { ...command, status: "completed", aggregatedOutput: MARKER, exitCode: 0, durationMs: 3 });
  const picture = has("picture") ? [{ type: "image", data: "A".repeat(Number(text("picture"))), mimeType: "image/png" }] : [];
  item("item/completed", { ...tool, status: "failed", result: { content: [{ type: "text", text: MARKER }, ...picture], structuredContent: null }, error: { message: MARKER }, durationMs: 5 });
  if (has("subagent")) {
    notify("item/completed", { item: agentMessage(`helper-${n}`, `A helper says (${n}).`, "final_answer"), threadId: "helper-thread", turnId: "helper-turn", completedAtMs: Date.now() });
  }
  item("item/completed", agentMessage(`said-${n}-b`, `Done (${n}).`, "final_answer"));
  tokens();
}

async function hold(mine) {
  if (!has("hold")) return;
  writeFileSync(at("holding"), "");
  try {
    while (!mine.aborted && !mine.finished && !has("release")) {
      if (has("die")) {
        process.stderr.write(`${take("die")}\n`);
        process.exit(2);
      }
      await Promise.race([sleep(5), new Promise((resolve) => { mine.wake = resolve; })]);
      mine.wake = null;
    }
    rmSync(at("release"), { force: true });
  } finally {
    rmSync(at("holding"), { force: true });
  }
}

const turnOf = (id, status, error = null, items = []) => ({ id, clientTurnId: null, rootTurnId: id, items, itemsView: items.length ? "summary" : "notLoaded", status, error, startedAt: Math.floor(Date.now() / 1000), completedAt: status === "inProgress" ? null : Math.floor(Date.now() / 1000), durationMs: null });

/** A turn: it works until nothing is steered into it, then completes; the answer to its turn/start where `order` says. */
async function run(message, startId) {
  const order = has("order") ? text("order").trim() : "answer-first";
  const queue = order === "completed-only" ? [] : [[message, "start"]];
  if (order === "answer-first") answer(startId, { turn: turnOf(turn.id, "inProgress") });
  if (order !== "completed-only") notify("turn/started", { threadId, turn: turnOf(turn.id, "inProgress") });
  if (order === "started-first") answer(startId, { turn: turnOf(turn.id, "inProgress") });
  if (has("stray-end")) out({ method: "turn/completed", params: { threadId, turn: turnOf(`${turn.id}-stray`, "completed") } });
  if (order === "completed-only") received(message, "start");
  const mine = turn;
  while (!mine.aborted && !mine.finished && order !== "completed-only") {
    if (queue.length === 0) {
      await hold(mine);
      if (mine.aborted || mine.finished || mine.steering.length === 0) break;
      queue.push(...mine.steering.splice(0).map((m) => [m, "steer"]));
      continue;
    }
    const [next, how] = queue.shift();
    await round(next, how);
    queue.push(...mine.steering.splice(0).map((m) => [m, "steer"]));
  }
  if (mine.finished) return;
  const done = turn;
  turn = null;
  const failure = has("fail-turn") ? text("fail-turn") : null;
  if (failure && !done.aborted) notify("error", { error: { message: failure, codexErrorInfo: null, additionalDetails: null }, willRetry: false, threadId, turnId: done.id });
  const status = done.aborted ? "interrupted" : failure ? "failed" : "completed";
  out({ method: "turn/completed", params: { threadId, turn: turnOf(done.id, status, failure && !done.aborted ? { message: failure, codexErrorInfo: null, additionalDetails: null } : null) } });
  if (order === "answer-last" || order === "completed-only") answer(startId, { turn: turnOf(done.id, "inProgress") });
  if (has("item-after-end")) notify("item/completed", { item: agentMessage(`late-${done.id}`, "Said after the end.", "final_answer"), threadId, turnId: done.id, completedAtMs: Date.now() });
  for (const id of done.interrupts) answer(id, {});
}

/** What `model/list` answers: Codex's Model objects (its generated schema, ModelListResponse). */
const effortsOf = (levels) => levels.map((reasoningEffort) => ({ reasoningEffort, description: `${reasoningEffort} reasoning` }));
const MODELS = has("models") ? JSON.parse(text("models")) : [
  { id: "gpt-6.3-astra", model: "gpt-6.3-astra", displayName: "GPT-6.3-Astra", description: "Our most capable model.", hidden: false, isDefault: true, supportedReasoningEfforts: effortsOf(["low", "medium", "high", "xhigh"]), defaultReasoningEffort: "low", inputModalities: ["text", "image"], upgrade: null },
  { id: "gpt-6.2-sol", model: "gpt-6.2-sol", displayName: "GPT-6.2-Sol", description: "Fast.", hidden: false, isDefault: false, supportedReasoningEfforts: effortsOf(["low", "medium", "high"]), defaultReasoningEffort: "medium", inputModalities: ["text", "image"], upgrade: null },
];
/** The thread's model and effort, as thread/start says them and a turn/start's overrides change them. */
const settings = { model: "scripted", effort: "medium" };

function handle(message) {
  const { id, method, params = {} } = message;
  if (method === undefined) {
    // An answer to a request of this script's.
    waiting.get(id)?.(message);
    waiting.delete(id);
    return;
  }
  if (!message.released) appendFileSync(at("requests.jsonl"), `${JSON.stringify({ method, params })}\n`);
  if (id === undefined) return; // a notification: `initialized`
  if (method !== "initialize" && !initialized) return refuse(id, "Not initialized");
  switch (method) {
    case "initialize":
      initialized = true;
      optedOut = new Set(params.capabilities?.optOutNotificationMethods ?? []);
      return answer(id, { userAgent: `${params.clientInfo?.name ?? "client"}/${version} (scripted)`, codexHome: process.env.CODEX_HOME ?? `${process.env.HOME}/.codex`, platformFamily: "unix", platformOs: "linux" });
    case "account/read":
      if (has("hold-login")) {
        writeFileSync(at("login-holding"), "");
        void (async () => {
          while (has("hold-login")) await sleep(5);
          rmSync(at("login-holding"), { force: true });
          handle({ ...message, released: true });
        })();
        return;
      }
      return answer(id, has("logged-out")
        ? { account: null, userId: null, requiresOpenaiAuth: true }
        : { account: { type: "apiKey" }, userId: null, requiresOpenaiAuth: true });
    case "skills/extraRoots/set":
      return answer(id, {});
    case "config/read": {
      // The command line's `-c mcp_servers.pva.<key>=<value>` over the operator's file, with where each came from.
      const file = `${process.env.CODEX_HOME ?? `${process.env.HOME}/.codex`}/config.toml`;
      const fromFile = has("config-toml") ? JSON.parse(text("config-toml")) : {};
      const pva = { ...fromFile };
      const origins = Object.fromEntries(Object.keys(fromFile).map((key) => [`mcp_servers.pva.${key}`, { name: { type: "user", file, profile: null }, version: "sha256:0" }]));
      for (let i = 0; i < args.length - 1; i++) {
        const match = args[i] === "-c" ? /^mcp_servers\.pva\.([a-z_]+)=(.*)$/.exec(args[i + 1]) : null;
        if (!match) continue;
        pva[match[1]] = JSON.parse(match[2]);
        origins[`mcp_servers.pva.${match[1]}`] = { name: { type: "sessionFlags" }, version: "sha256:1" };
      }
      return answer(id, { config: { model: null, ...(Object.keys(pva).length ? { mcp_servers: { pva } } : {}) }, origins, layers: null });
    }
    case "thread/start":
    case "thread/resume": {
      if (method === "thread/resume" && !lines("threads").includes(params.threadId)) return refuse(id, `thread not found: ${params.threadId}`);
      threadId = method === "thread/resume" ? params.threadId : `thread-${process.pid}-${Date.now()}`;
      if (method === "thread/start") appendFileSync(at("threads"), `${threadId}\n`);
      if (typeof params.model === "string") settings.model = params.model;
      return answer(id, { thread: { id: threadId, preview: "", ephemeral: false, modelProvider: "openai", model: settings.model, status: { type: "idle" }, cwd: params.cwd }, model: settings.model, modelProvider: "openai", serviceTier: null, cwd: params.cwd, approvalPolicy: params.approvalPolicy, sandbox: { type: "workspaceWrite", writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false }, reasoningEffort: settings.effort });
    }
    case "model/list": {
      const visible = MODELS.filter((model) => params.includeHidden || !model.hidden);
      return answer(id, { data: visible, nextCursor: null });
    }
    case "turn/start": {
      if (has("hold-answer") && !message.released) {
        writeFileSync(at("answer-holding"), "");
        void (async () => {
          while (!has("answer-release")) await sleep(5);
          rmSync(at("answer-release"), { force: true });
          rmSync(at("answer-holding"), { force: true });
          handle({ ...message, released: true });
        })();
        return;
      }
      if (has("refuse")) return refuse(id, text("refuse"));
      if (params.threadId !== threadId) return refuse(id, `thread not found: ${params.threadId}`);
      const words = params.input?.[0]?.text;
      if (turn) {
        // A turn/start on a thread with a turn in progress steers into it.
        turn.steering.push(words);
        return answer(id, { turn: turnOf(turn.id, "inProgress") });
      }
      // "Override the model (the effort) for this turn and subsequent turns": said back as the thread's settings.
      if ("model" in params || "effort" in params) {
        if (typeof params.model === "string") settings.model = params.model;
        if ("effort" in params) settings.effort = params.effort ?? null;
        notify("thread/settings/updated", { threadId, threadSettings: { model: settings.model, modelProvider: "openai", effort: settings.effort, cwd: params.cwd ?? "/", approvalPolicy: "never", approvalsReviewer: "user", collaborationMode: { mode: "default", settings: {} }, sandboxPolicy: { type: "workspaceWrite" } } });
      }
      turn = { id: `turn-${++turns}`, aborted: false, steering: [], interrupts: [], wake: null };
      void run(words, id);
      return;
    }
    case "turn/steer": {
      if (has("refuse")) return refuse(id, text("refuse"));
      if (!turn) return refuse(id, "no active turn to steer");
      if (has("steer-ended")) {
        const done = turn;
        done.finished = true;
        turn = null;
        refuse(id, "no active turn to steer");
        out({ method: "turn/completed", params: { threadId, turn: turnOf(done.id, "completed") } });
        done.wake?.();
        return;
      }
      if (params.expectedTurnId !== turn.id) return refuse(id, `expected turn ${params.expectedTurnId}, but the active turn is ${turn.id}`);
      turn.steering.push(params.input?.[0]?.text);
      return answer(id, { turnId: turn.id });
    }
    case "turn/interrupt": {
      appendFileSync(at("interrupts"), "interrupt\n");
      if (has("interrupt-silent")) return;
      if (has("interrupt-refuse")) return refuse(id, text("interrupt-refuse"));
      if (!turn || params.turnId !== turn.id) return refuse(id, "no active turn to interrupt");
      turn.aborted = true;
      turn.interrupts.push(id);
      turn.wake?.();
      return;
    }
    default:
      return refuse(id, `Invalid request: unknown variant \`${method}\``);
  }
}

out({ method: "remoteControl/status/changed", params: { status: "disabled", serverName: "scripted", installationId: "scripted", environmentId: null } });

let buffer = "";
process.stdin.setEncoding("utf-8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, index);
    buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    let message;
    try {
      message = JSON.parse(line);
    } catch (error) {
      process.stderr.write(`ERROR codex_app_server_transport: Failed to deserialize JSONRPCMessage: ${error.message}\n`);
      continue;
    }
    handle(message);
  }
});
process.stdin.on("end", () => process.exit(0));

setInterval(() => {
  if (has("die") && !has("hold")) {
    process.stderr.write(`${take("die")}\n`);
    process.exit(2);
  }
}, 5);
