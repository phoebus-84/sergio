// A stand-in for `pi --mode rpc` that runs the part of the studio's extension
// that hears the gateway's events (studio/agent/src/rpc-hardening.ts), as it is,
// with the environment the gateway started this process with and nothing else:
// no model, no key, no network. A turn the extension asks for is written down,
// never run.
//
//   events-pi.ts <folder it writes in> [pi's own arguments…]
//
// It writes one file, named by `heardFile` of the folder it was started in. A line of it, in JSON: {status}, the status bar; {notice}, what a person
// is told; {turn}, a turn asked of the model; {said}, what the agent is told;
// {library, environment}, first, the library the studio's tools work on in this
// process and its environment, each value as its hash: a developer's keys are in it.
//
// While there is a file `writes-back` in that folder, each turn does what an agent
// might: with the gateway's token it opens a thread on its unit, and answers it
// under a person's name. {wrote} is the status of the two, once both are answered.
// It stops by itself after a hundred rounds.

import { createHash } from "node:crypto";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { heardFile } from "./heard-file.js";
import { createInterface } from "node:readline";
import { resolveConfig } from "../../../agent/src/config.js";
import { registerRpcHardening } from "../../../agent/src/rpc-hardening.js";

const file = heardFile(process.argv[2]!, process.argv[process.argv.indexOf("--session-dir") + 1]!);
const say = (line: object) => appendFileSync(file, `${JSON.stringify(line)}\n`);
say({
  library: (await resolveConfig()).libraryRoot,
  environment: Object.fromEntries(Object.entries(process.env).map(([name, value]) => [name, createHash("sha256").update(value!).digest("hex")])),
});

let rounds = 0;
async function writeBack(): Promise<void> {
  if (!existsSync(join(process.argv[2]!, "writes-back")) || ++rounds > 100) return;
  const [channel, series, episode] = process.env.AVG_AGENT_UNIT!.split("/");
  const post = (path: string, body: object) => fetch(`${process.env.AVG_GATEWAY_URL}/api/channels/${channel}/series/${series}/episodes/${episode}/reviews${path}`, {
    method: "POST", headers: { authorization: `Bearer ${process.env.AVG_GATEWAY_TOKEN}`, "content-type": "application/json" }, body: JSON.stringify(body),
  });
  const opened = await post("", { anchor: "of-the-agent", body: "Done." });
  const answered = await post(`/${((await opened.json()) as { id: string }).id}/messages`, { author: "operator", body: "And this too." });
  say({ wrote: [opened.status, answered.status] });
}
const on: Record<string, (event: unknown, context: unknown) => unknown> = {};
registerRpcHardening({
  on: (name: string, act: (typeof on)[string]) => { on[name] = act; },
  registerTool: () => undefined,
  sendUserMessage: (turn: string) => { say({ turn }); void writeBack(); },
  sendMessage: (message: { content: string }) => say({ said: message.content }),
} as never);
await on.session_start!({}, { ui: { setStatus: (_key: string, status: string) => say({ status }), notify: (notice: string) => say({ notice }) } });

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, type } = JSON.parse(line) as { id?: string; type: string };
  process.stdout.write(`${JSON.stringify({ id, type: "response", command: type, success: true, data: type === "get_state" ? { sessionId: "events-pi", isStreaming: false } : {} })}\n`);
}).on("close", () => process.exit(0));
