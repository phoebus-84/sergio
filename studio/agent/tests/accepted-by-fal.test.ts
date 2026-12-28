// Money for a job fal has taken stays counted. fal refuses a request when it is
// sent: then nothing was made, and what was reserved is released. Once it has
// answered with the request's id the job is its own, and may be charged,
// whatever its status or its result answers later: the reservation is settled at
// its estimate, and the error names the request, by which it can still be had.
// One table for every tool that asks fal's queue (falWork, which is of a model
// not here yet, is held to the same in packages/fal-media/test/work.test.ts).

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { askingTools } from "./asking-tools.js";
import { ASKS, canAsk, closeStudio, make, openStudio } from "./fixtures/every-ask.js";

const TOOLS = ["a clip, H3", "a clip, FLUX 3", "a clip, Wan", "a picture that speaks", "a model", "a rig", "a motion"];
const at = {
  "its status": (url: string) => url.endsWith("/status"),
  "its result": (url: string) => url.includes("/requests/") && !url.endsWith("/status"),
  "the request itself": (url: string) => !url.includes("/requests/"),
};

describe.skipIf(!canAsk)("a request to fal", () => {
  beforeAll(openStudio, 60_000);
  afterAll(closeStudio);

  async function answering(status: number, where: keyof typeof at, name: string) {
    const others = globalThis.fetch;
    vi.stubGlobal("fetch", async (input: string | URL, init?: RequestInit) => (String(input).startsWith("https://queue.fal.run/") && at[where](String(input)) ? Response.json({ detail: "no" }, { status }) : others(input, init)));
    try { return await make(`${name} ${status} ${where}`, ASKS[name]!); } finally { vi.stubGlobal("fetch", others); }
  }

  const taken = TOOLS.flatMap((name) => ([401, 404, 422] as const).flatMap((status) => (["its status", "its result"] as const).map((where) => [name, status, where] as const)));
  it.each(taken)("%s: taken by fal, then %i at %s: the money stays counted, and the request is named", async (name, status, where) => {
    const { failed, said, reserved, closed } = await answering(status, where, name);
    expect(failed, said).toBe(true);
    expect(closed).toMatchObject([{ type: "spend-settled", basis: "estimate", cost: (reserved[0] as { estimate: unknown }).estimate }]);
    expect(said).toContain("req-1");
  }, 60_000);

  it.each(TOOLS)("%s: refused when it is sent: nothing was made, and the money is released", async (name) => {
    const { failed, closed } = await answering(422, "the request itself", name);
    expect(failed).toBe(true);
    expect(closed).toMatchObject([{ type: "spend-released" }]);
  }, 60_000);

  it("and every tool that asks fal's queue is in the table", () => {
    const queued = [...askingTools()].filter(([, asks]) => asks.includes("fal-media.submitAndWait")).map(([name]) => name).sort();
    expect(queued).toEqual([...new Set(TOOLS.map((name) => ASKS[name]!.tool))].sort());
  }, 120_000);
});
