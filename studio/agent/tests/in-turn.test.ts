/** Renders of one thing take turns that end: a stopped run leaves the line, and a long wait is refused (ADR-0088). */

import { expect, it } from "vitest";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";
import { FilesBusyError } from "@studio/contracts/src/file-locks.mjs";
import { inTurn } from "../src/in-turn.js";
import { newStepId } from "@studio/contracts/src/unit-outputs.mjs";
import { withRunContext } from "../src/run-context.js";

const AT = "/library/channel/series/s/episodes/e/output/current.json";
const held = () => {
  let done!: () => void;
  return { until: new Promise<void>((resolve) => { done = resolve; }), done: () => done() };
};

it("goes one after the other, and holds no change of the file itself", async () => {
  const order: string[] = [];
  const first = held();
  const a = inTurn(AT, "a render", async () => { await first.until; order.push("a"); });
  const b = inTurn(AT, "a render", async () => { order.push("b"); });
  await withFileMutationQueue(AT, async () => { order.push("an edit of the file"); });
  await inTurn(`${AT}.other`, "a render", async () => { order.push("another's"); });
  first.done();
  await Promise.all([a, b]);
  expect(order).toEqual(["an edit of the file", "another's", "a", "b"]);
});

it("is left by a run that is stopped, and refused after a while, with nothing done; each says what is really at work", async () => {
  const first = held();
  const a = inTurn([AT, `${AT}.b`], "the ingest of storm.mov into tide's footage", () => first.until);
  let begun = 0;
  const work = async () => { begun += 1; };
  const stop = new AbortController();
  const stopped = withRunContext({ origin: "agent", actor: "pi", correlationId: newStepId(), signal: stop.signal }, () => inTurn(AT, "a note on a clip", work));
  stop.abort();
  await expect(stopped).rejects.toThrow("a note on a clip was cancelled while it waited for the ingest of storm.mov into tide's footage: nothing was started or spent");
  // Two of them ask for the turn at once, and neither is what is at work.
  await Promise.all(["the render of tide", "the layout sheet"].map((what) => expect(inTurn(`${AT}.b`, what, work, { waitMs: 20 }))
    .rejects.toThrow(`the ingest of storm.mov into tide's footage is still at work: ${what} was not started, and nothing was started or spent. Ask again once it has ended`)));
  first.done();
  await a;
  await inTurn(AT, "a render", work);
  expect(begun).toBe(1);
});

it("a failure of the work itself is its own, a busy file's too", async () => {
  await expect(inTurn(AT, "a render", async () => { throw new FilesBusyError("busy within"); })).rejects.toThrow("busy within");
});
