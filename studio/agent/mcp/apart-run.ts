// ---------------------------------------------------------------------------
// One run of a tool, in the process it runs apart in (ADR-0093)
// ---------------------------------------------------------------------------
// The other end of ./apart.ts, and the messages the two exchange. The tool is
// run by the function the gateway runs every other with (`openOperatorTools`),
// in the same run context, so that its words, its stop and what it leaves are
// said the same way. What it changes in the unit is told as it is changed: if
// this process is ended, the gateway knows what stays.
// ---------------------------------------------------------------------------

import type { RunAsset } from "@studio/contracts/bindings/ts/journal-event.ts";
import { reserveNothingHere } from "@studio/contracts/src/budget.mjs";
import { fileLocksAsked } from "@studio/contracts/src/file-locks.mjs";
import type { ChangeBy } from "@studio/contracts/src/unit-outputs.mjs";
import type { LostFile, RunContext } from "../src/run-context.js";
import { asJson, boundedAnswer, boundedUpdate, partsOf, withoutLibraryPlace } from "./answer-size.mjs";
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
  | { asset: RunAsset }
  | { log: [message: string, level: NoticeLevel] }
  | { placing: boolean }
  | { answer: OperatorResult };

/** Take the gateway's messages, and answer by `send`. */
export function openRun(send: (message: FromRun) => void): (message: ToRun) => void {
  const controller = new AbortController();
  let go: () => void;
  const told = new Promise<void>((resolve) => { go = resolve; });

  const perform = async ({ extension, cwd, name, params, context }: Extract<ToRun, { run: unknown }>["run"]) => {
    // Whatever a tool's code looks like, it pays by a reservation: this process makes none.
    reserveNothingHere("a tool that runs in a process of its own cannot pay (ADR-0093): it can be ended at any moment, and what it had reserved would stay open. Nothing was asked of the provider");
    // As the gateway does with a tool it runs itself, in the same order.
    const said = <T>(value: T): T => withoutLibraryPlace(value, cwd);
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
        asset: (asset) => send({ asset }),
      },
      onUpdate: ({ text, details }) => send({ update: boundedUpdate({ text: said(text), ...(details !== undefined ? { details: said(asJson(details)) } : {}) }) }),
    });
    await tools.close();
    const { content, details, cut } = boundedAnswer({ content: said(partsOf(answer.content)), details: said(asJson(answer.details)) });
    send({ answer: { ...answer, content, ...(answer.details === undefined ? {} : { details }), ...(cut.length > 0 ? { cut } : {}) } });
  };

  return (message) => {
    if ("run" in message) perform(message.run).catch((error: unknown) => send({ failed: error instanceof Error ? error.message : String(error) }));
    else if ("go" in message) go();
    else if ("stop" in message) controller.abort();
    else send({ placing: fileLocksAsked() > 0 });
  };
}
