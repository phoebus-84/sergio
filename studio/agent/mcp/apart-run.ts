// ---------------------------------------------------------------------------
// One run of a tool, in the process it runs apart in (ADR-0093)
// ---------------------------------------------------------------------------
// The other end of ./apart.ts, and the messages the two exchange. The tool is
// run by the function the gateway runs every other with (`openOperatorTools`),
// in the same run context, so that its words, its stop and what it leaves are
// said the same way. What it changes in the unit is told as it is changed: if
// this process is ended, the gateway knows what stays.
// ---------------------------------------------------------------------------

import { realpathSync } from "node:fs";
import { reserveNothingHere } from "@studio/contracts/src/budget.mjs";
import { fileLocksAsked } from "@studio/contracts/src/file-locks.mjs";
import type { ChangeBy } from "@studio/contracts/src/unit-outputs.mjs";
import type { LostFile, RunContext } from "../src/run-context.js";
import { boundedAnswer, boundedUpdate } from "./answer-size.mjs";
import type { NoticeLevel } from "./host.js";
import { openOperatorTools, type OperatorResult } from "./operator-tools.js";

/** What the gateway says to a run apart. */
export type ToRun =
  /** First: what is run. It is loaded, and waits for `go`. */
  | { run: { extension?: string; cwd: string; name: string; params: Record<string, unknown>; context: Pick<RunContext, "origin" | "actor" | "correlationId"> } }
  | { go: true }
  | { stop: true }
  /** Whether it is putting files in place: answered at once by a tool that does not hold its process. */
  | { placing: true };

/** What a run apart says. */
export type FromRun =
  /** Loaded: nothing of the tool has run. */
  | { ready: true }
  | { failed: string }
  /** An error nobody caught: the tool answers nothing more. */
  | { broke: string }
  | { update: { text: string | null; details?: unknown; cut?: true } }
  | { placed: Parameters<NonNullable<ChangeBy["placed"]>> }
  | { recovered: string }
  | { lost: LostFile }
  | { log: [message: string, level: NoticeLevel] }
  | { placing: boolean }
  | { answer: OperatorResult };

/** A value as the gateway keeps it: what JSON does not carry is left out, and one it cannot carry is null. */
function plain<T>(value: T): T {
  try {
    const text = JSON.stringify(value);
    return (text === undefined ? null : JSON.parse(text)) as T;
  } catch {
    return null as T;
  }
}

/** Take the gateway's messages, and answer by `send`. */
export function openRun(send: (message: FromRun) => void): (message: ToRun) => void {
  const controller = new AbortController();
  let go: () => void;
  const told = new Promise<void>((resolve) => { go = resolve; });

  const perform = async ({ extension, cwd, name, params, context }: Extract<ToRun, { run: unknown }>["run"]) => {
    // Whatever a tool's code looks like, it pays by a reservation: this process makes none.
    reserveNothingHere("a tool that runs in a process of its own cannot pay (ADR-0093): it can be ended at any moment, and what it had reserved would stay open. Nothing was asked of the provider");
    // The library's place, which the gateway takes out of what a tool says: not to be cut through.
    const places = [cwd, realpathSync(cwd)];
    const tools = await openOperatorTools({
      ...(extension ? { extension } : {}), cwd, here: true,
      // A login of the machine's user is a key as another is, and this run was given those it declared.
      modelRegistry: { getApiKeyForProvider: async () => undefined },
      log: (message, level) => send({ log: [message, level] }),
    });
    send({ ready: true });
    await told;
    const answer = await tools.run(name, params, {
      signal: controller.signal,
      context: {
        ...context,
        placed: (...placed) => send({ placed }),
        recovered: (path) => send({ recovered: path }),
        lost: (file) => send({ lost: file }),
      },
      onUpdate: ({ text, details }) => send({ update: boundedUpdate({ text, ...(details !== undefined ? { details: plain(details) } : {}) }, places) }),
    });
    await tools.close();
    const { content, details, cut } = boundedAnswer({ content: (answer.content ?? []).map((part) => (part.type === "text" ? part : plain(part))).filter(Boolean), details: plain(answer.details) }, places);
    send({ answer: { ...answer, content: plain(content) ?? [], ...(answer.details === undefined ? {} : { details }), ...(cut.length > 0 ? { cut } : {}) } });
  };

  return (message) => {
    if ("run" in message) perform(message.run).catch((error: unknown) => send({ failed: error instanceof Error ? error.message : String(error) }));
    else if ("go" in message) go();
    else if ("stop" in message) controller.abort();
    else send({ placing: fileLocksAsked() > 0 });
  };
}
