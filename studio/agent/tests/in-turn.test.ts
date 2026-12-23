/** Renders of one thing take turns that end: a stopped run leaves the line, and a long wait is refused (ADR-0088). */

import { expect, it } from "vitest";
import { withFileMutationQueue } from "@earendil-works/pi-coding-agent";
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
  const a = inTurn(AT, async () => { await first.until; order.push("a"); });
  const b = inTurn(AT, async () => { order.push("b"); });
  await withFileMutationQueue(AT, async () => { order.push("an edit of the file"); });
  await inTurn(`${AT}.other`, async () => { order.push("another's"); });
  first.done();
  await Promise.all([a, b]);
  expect(order).toEqual(["an edit of the file", "another's", "a", "b"]);
});

it("is left by a run that is stopped, and refused after a while, with nothing done", async () => {
  const first = held();
  const a = inTurn(AT, () => first.until);
  let begun = 0;
  const work = async () => { begun += 1; };
  const stop = new AbortController();
  const stopped = withRunContext({ origin: "agent", actor: "pi", correlationId: newStepId(), signal: stop.signal }, () => inTurn(AT, work));
  stop.abort();
  await expect(stopped).rejects.toThrow(/cancelled while it waited/);
  await expect(inTurn(AT, work, { waitMs: 20 })).rejects.toThrow(/another tool is at work on the same render.*nothing was done/);
  first.done();
  await a;
  await inTurn(AT, work);
  expect(begun).toBe(1);
});
