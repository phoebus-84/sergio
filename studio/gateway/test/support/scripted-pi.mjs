// A stand-in for `pi --mode rpc` that speaks Pi's RPC as docs/rpc.md of
// @earendil-works/pi-coding-agent says it, for the gateway's tests: no model,
// no key, no network. It answers each message by saying something, calling
// two tools (the second fails) given a marker in their input and output,
// saying something else, and settling, as Pi does.
//
//   node scripted-pi.mjs <control directory> [pi's own arguments…]
//
// The test steers it through files in the control directory (one it looks for
// over and over and reads, `die` or `self-turn`, is written by `writeWhole` of whole-file.ts, so that
// it is never read before it is filled):
//   hold        hold each run before its end, until `release` or an abort
//   holding     written by this script while it holds (removed after)
//   release     written by the test to end the run held
//   handled     take the next prompts without a run (`success: true`, nothing else), as Pi
//               does for an extension's command or an `input` handler that handles it
//   refuse      answer the next prompts `success: false`, with this file's text
//   version     what `--version` prints (0.84.2 when absent)
//   fail-start  exit at once, code 1, saying this file's text on stderr (removed)
//   dialog      open a confirm dialog in each run, and go on once it is answered (an extension's
//               tool asks); never at start: Pi reads no stdin until its extensions have started
//   self-turn   {"unit": folder, "text": …}: the process whose --session-dir ends with that
//               folder starts a run of its own with the text (the file is removed), as an
//               extension does
//   die         exit, code 2, saying this file's text on stderr (removed)
//   picture     n: the first tool's result carries a picture whose base64 is n bytes, as
//               Pi's `tool_execution_end` carries a tool's whole result
//   models      JSON: the models `get_available_models` answers, as Pi's Model objects (three
//               when absent: one with xhigh, one without, one that does not reason)
//   files       JSON: what each message has the agent do to files by itself (support/file-work.mjs)
//   preflight   ms a prompt's preflight takes, as Pi's does (it is asynchronous): Pi asks
//               whether a run is streaming before it, and answers and starts the run after
//               it, so a second prompt inside the window passes the same check; it is then
//               answered `success: true`, never run, and its failed start settles at once
//               (`agent_settled`) while the first run goes on
// and it writes:
//   argv.jsonl       each start: the arguments it was given after the control directory
//   received.jsonl   each message it answered: {text, via: "prompt" | "steer" | "followUp" | "self"}
//   commands.jsonl   each command it was sent
//   wire.jsonl       in order, each command read ("in:<type>") and each answer written ("out:<command>")
//   swallowed        one line per prompt answered and never run
//   aborts           one line per abort
//   ui-answers.jsonl each answer to a dialog

import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { workOn } from "./file-work.mjs";

const dir = process.argv[2];
const sessionDir = process.argv[process.argv.indexOf("--session-dir") + 1] ?? "";
const MARKER = "TOOL-INPUT-AND-OUTPUT-MARKER";
const at = (name) => join(dir, name);
const has = (name) => existsSync(at(name));
const text = (name) => readFileSync(at(name), "utf-8");
const take = (name) => {
  const value = text(name);
  rmSync(at(name), { force: true });
  return value;
};
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// `pi --version`: the version in `version`, else the one installed with the repository at the time of writing.
if (process.argv.includes("--version")) {
  process.stdout.write(`${has("version") ? text("version").trim() : "0.84.2"}\n`);
  process.exit(0);
}

appendFileSync(at("argv.jsonl"), `${JSON.stringify(process.argv.slice(3))}\n`);

/** Pi's Model objects, as `get_available_models` answers them (docs/rpc.md, Model). */
const MODELS = has("models") ? JSON.parse(text("models")) : [
  { id: "claude-opus-5-5", name: "Claude Opus 5.5", api: "anthropic-messages", provider: "anthropic", baseUrl: "https://example.invalid", reasoning: true, thinkingLevelMap: { xhigh: "xhigh", max: null }, input: ["text", "image"], contextWindow: 200000, maxTokens: 64000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
  { id: "gpt-6.2-sol", name: "GPT-6.2-Sol", api: "openai-responses", provider: "openai", baseUrl: "https://example.invalid", reasoning: true, input: ["text"], contextWindow: 200000, maxTokens: 64000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
  { id: "tiny", name: "Tiny", api: "openai-completions", provider: "local", baseUrl: "http://127.0.0.1:1", reasoning: false, input: ["text"], contextWindow: 8000, maxTokens: 1000, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } },
];
/** The model and level this Pi runs: `--model provider/id` and `--thinking`, else the first model at medium, as Pi's defaults would. */
const argument = (flag) => (process.argv.includes(flag) ? process.argv[process.argv.indexOf(flag) + 1] : undefined);
const running = (() => {
  const named = argument("--model");
  const model = named ? MODELS.find((m) => `${m.provider}/${m.id}` === named) ?? null : MODELS[0] ?? null;
  return { model, thinkingLevel: argument("--thinking") ?? "medium" };
})();

if (has("fail-start")) {
  process.stderr.write(`${take("fail-start")}\n`);
  process.exit(1);
}

const out = (line) => {
  if (line.type === "response") appendFileSync(at("wire.jsonl"), `${JSON.stringify(`out:${line.command}`)}\n`);
  process.stdout.write(`${JSON.stringify(line)}\n`);
};
const answer = (id, command, fields = {}) => out({ ...(id !== undefined ? { id } : {}), type: "response", command, success: true, ...fields });
const refuse = (id, command, error) => out({ ...(id !== undefined ? { id } : {}), type: "response", command, success: false, error });

let streaming = false;
let aborted = false;
let wake = null;
const steering = [];
const followUps = [];
/** Answers to aborts, given once the run has settled (Pi answers an abort when idle). */
let idle = [];

function received(message, via) {
  appendFileSync(at("received.jsonl"), `${JSON.stringify({ text: message, via })}\n`);
  return readFileSync(at("received.jsonl"), "utf-8").trim().split("\n").length;
}

function cost(n) {
  return { input: 1, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 2, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: (0.01 * n) / 2 } };
}

function assistant(n, content, stopReason) {
  return { role: "assistant", content, api: "scripted", provider: "scripted", model: "scripted", usage: cost(n), stopReason, timestamp: Date.now() };
}

/** One message answered: a user message, a round of two tools, and the words after. */
function round(message, via) {
  const n = received(message, via);
  if (has("files")) workOn(JSON.parse(text("files")));
  const user = { role: "user", content: [{ type: "text", text: message }], timestamp: Date.now() };
  out({ type: "turn_start" });
  out({ type: "message_start", message: user });
  out({ type: "message_end", message: user });
  const first = assistant(n, [
    { type: "text", text: `On it (${n}).` },
    { type: "toolCall", id: `tc-${n}-a`, name: "read", arguments: { path: MARKER } },
    { type: "toolCall", id: `tc-${n}-b`, name: "pva_journal", arguments: { note: MARKER } },
  ], "toolUse");
  out({ type: "message_start", message: { ...first, content: [] } });
  out({ type: "message_update", usage: first.usage, assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta: "On it" } });
  out({ type: "message_end", message: first });
  out({ type: "tool_execution_start", toolCallId: `tc-${n}-a`, toolName: "read", args: { path: MARKER } });
  out({ type: "tool_execution_start", toolCallId: `tc-${n}-b`, toolName: "pva_journal", args: { note: MARKER } });
  out({ type: "tool_execution_update", toolCallId: `tc-${n}-a`, toolName: "read", args: { path: MARKER }, partialResult: { content: [{ type: "text", text: MARKER }] } });
  const picture = has("picture") ? [{ type: "image", data: "A".repeat(Number(text("picture"))), mimeType: "image/png" }] : [];
  out({ type: "tool_execution_end", toolCallId: `tc-${n}-a`, toolName: "read", result: { content: [{ type: "text", text: MARKER }, ...picture] }, isError: false });
  out({ type: "tool_execution_end", toolCallId: `tc-${n}-b`, toolName: "pva_journal", result: { content: [{ type: "text", text: MARKER }] }, isError: true });
  const results = ["a", "b"].map((x) => ({ role: "toolResult", toolCallId: `tc-${n}-${x}`, toolName: x === "a" ? "read" : "pva_journal", content: [{ type: "text", text: MARKER }], isError: x === "b", timestamp: Date.now() }));
  for (const result of results) out({ type: "message_end", message: result });
  out({ type: "turn_end", message: first, toolResults: results });
  out({ type: "turn_start" });
  const last = assistant(n, [{ type: "text", text: `Done (${n}).` }], "stop");
  out({ type: "message_end", message: last });
  out({ type: "turn_end", message: last, toolResults: [] });
}

async function hold() {
  if (!has("hold")) return;
  writeFileSync(at("holding"), "");
  try {
    while (!aborted && !has("release")) {
      if (has("die")) {
        process.stderr.write(`${take("die")}\n`);
        process.exit(2);
      }
      await Promise.race([sleep(5), new Promise((resolve) => { wake = resolve; })]);
      wake = null;
    }
    rmSync(at("release"), { force: true });
  } finally {
    rmSync(at("holding"), { force: true });
  }
}

/** A run: Pi works until nothing is left, steered and followed-up messages included, then settles. */
async function run(message, via) {
  streaming = true;
  aborted = false;
  out({ type: "agent_start" });
  if (has("dialog")) {
    const answered = new Promise((resolve) => { dialogAnswered = resolve; });
    out({ type: "extension_ui_request", id: "dialog-1", method: "confirm", title: "Allow the scripted extension?", message: "It waits for an answer." });
    await answered;
  }
  const queue = [[message, via]];
  while (!aborted) {
    if (queue.length === 0) queue.push(...followUps.splice(0).map((m) => [m, "followUp"]));
    if (queue.length === 0) {
      await hold();
      if (aborted || (steering.length === 0 && followUps.length === 0)) break;
      queue.push(...steering.splice(0).map((m) => [m, "steer"]));
      continue;
    }
    const [next, how] = queue.shift();
    round(next, how);
    queue.push(...steering.splice(0).map((m) => [m, "steer"]));
    out({ type: "queue_update", steering: [...steering], followUp: [...followUps] });
  }
  if (aborted) {
    out({ type: "message_end", message: { ...assistant(0, [], "aborted"), errorMessage: "Request was aborted" } });
    steering.length = 0;
    followUps.length = 0;
  }
  out({ type: "agent_end", messages: [], willRetry: false });
  streaming = false;
  out({ type: "agent_settled" });
  const waiting = idle;
  idle = [];
  for (const id of waiting) answer(id, "abort");
}

async function prompt(id, command) {
  const streamingAtCheck = streaming;
  if (streamingAtCheck && !command.streamingBehavior) return refuse(id, "prompt", "Agent is already processing. Specify streamingBehavior ('steer' or 'followUp') to queue the message.");
  if (has("preflight")) await sleep(Number(text("preflight")));
  answer(id, "prompt");
  if (has("handled")) return;
  if (streamingAtCheck) {
    (command.streamingBehavior === "followUp" ? followUps : steering).push(command.message);
    out({ type: "queue_update", steering: [...steering], followUp: [...followUps] });
    return;
  }
  if (streaming) {
    // Another prompt's run started inside this one's preflight: Pi's agent
    // refuses a second run, and the failed start settles all the same.
    appendFileSync(at("swallowed"), `${command.message}\n`);
    streaming = false;
    out({ type: "agent_settled" });
    return;
  }
  void run(command.message, "prompt");
}

function handle(command) {
  appendFileSync(at("commands.jsonl"), `${JSON.stringify(command)}\n`);
  appendFileSync(at("wire.jsonl"), `${JSON.stringify(`in:${command.type}`)}\n`);
  const { id, type } = command;
  switch (type) {
    case "get_state":
      return answer(id, "get_state", { data: { model: running.model, thinkingLevel: running.thinkingLevel, isStreaming: streaming, isCompacting: false, steeringMode: "one-at-a-time", followUpMode: "one-at-a-time", sessionId: "scripted-session", autoCompactionEnabled: false, messageCount: 0, pendingMessageCount: steering.length + followUps.length } });
    case "prompt": {
      if (has("refuse")) return refuse(id, "prompt", text("refuse"));
      if (typeof command.message !== "string") return refuse(id, "prompt", "a prompt has a message");
      void prompt(id, command);
      return;
    }
    case "abort":
      appendFileSync(at("aborts"), "abort\n");
      if (!streaming) return answer(id, "abort");
      aborted = true;
      wake?.();
      idle.push(id);
      return;
    case "get_available_models":
      return answer(id, "get_available_models", { data: { models: MODELS } });
    case "extension_ui_response":
      appendFileSync(at("ui-answers.jsonl"), `${JSON.stringify(command)}\n`);
      if (command.id === "dialog-1") dialogAnswered();
      return;
    default:
      return refuse(id, type, `Unknown command: ${type}`);
  }
}

/** Resolves the dialog a run waits on. */
let dialogAnswered = () => {};

out({ type: "extension_ui_request", id: "status-1", method: "setStatus", statusKey: "pva", statusText: "pva (ready)" });

let buffer = "";
process.stdin.setEncoding("utf-8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let index;
  while ((index = buffer.indexOf("\n")) !== -1) {
    const line = buffer.slice(0, index).replace(/\r$/, "");
    buffer = buffer.slice(index + 1);
    if (!line.trim()) continue;
    let command;
    try {
      command = JSON.parse(line);
    } catch (error) {
      refuse(undefined, "parse", `Failed to parse command: ${error.message}`);
      continue;
    }
    handle(command);
  }
});
process.stdin.on("end", () => process.exit(0));

// A run of its own, as the studio extension starts one on review activity.
setInterval(() => {
  if (has("self-turn") && !streaming) {
    const own = JSON.parse(text("self-turn"));
    if (sessionDir.endsWith(own.unit)) {
      rmSync(at("self-turn"), { force: true });
      void run(own.text, "self");
    }
  }
  if (has("die") && !has("hold")) {
    process.stderr.write(`${take("die")}\n`);
    process.exit(2);
  }
}, 5);
