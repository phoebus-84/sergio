// A file that an episode's or a film's unit is judged by, there and not to be read:
// the unit is blocked, and its detail says by what. It is never taken for a file
// that is not there: a pipeline.yaml for none declared, a report for none made.
// Nothing is judged or run there until a person mends it, or takes it away.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import { GatewayApart, LEVELS, type Request } from "./support/gateway-apart.js";

const gateway = new GatewayApart();
beforeAll(async () => {
  gateway.library();
  await gateway.start();
}, 60_000);
beforeEach(() => gateway.library());
afterAll(() => gateway.close());

/** What stands in the file's place: a folder, which every system has, and a file longer than any. */
const STANDS: Record<string, (file: string) => void> = {
  "a folder": (file) => gateway.stand(file, (at) => void mkdirSync(at)),
  "longer than any": (file) => gateway.long(file, 9 * 2 ** 20),
};
const LISTS: Record<string, [string, string]> = {
  "an episode": ["/api/channels/lessons/series/physics/episodes", "one"],
  "a shot": ["/api/channels/tide/series/shore/episodes", "one"],
};
const get = async (url: string) => gateway.answered(url, gateway.ask("person", { method: "GET", url }));
const listed = async (level: string) => {
  const [url, slug] = LISTS[level]!;
  const all = (await get(url)).body as { slug: string; status: string; pipeline: string }[];
  return { own: all.find((one) => one.slug === slug)!, beside: all.find((one) => one.slug === "two")! };
};

describe.each(Object.entries(STANDS))("%s", (_what, stand) => {
  it.each(["artifacts/qa-report.json", "output/current.json"])("where an episode's %s is: the episode is blocked, and its detail says by what", async (file) => {
    stand(`${LEVELS["an episode"]!.at}/${file}`);
    const { own, beside } = await listed("an episode");
    expect([own.status, beside.status]).toEqual(["blocked", "idle"]);
    const detail = (await get(LEVELS["an episode"]!.unit!)).body;
    expect(detail).toMatchObject({ status: "blocked", blocked: true, blockedReason: expect.stringMatching(new RegExp(`^${file} cannot be read: .*A person mends it or takes it away$`)) });
    rmSync(gateway.at(LEVELS["an episode"]!.at, file), { recursive: true });
    expect((await get(LEVELS["an episode"]!.unit!)).body).toMatchObject({ status: "idle" });
  });

  it.each([
    ["an episode", "an episode"], ["a series", "an episode"], ["a channel", "an episode"], ["a shot", "a shot"], ["a scene", "a shot"], ["a film", "a shot"],
  ])("where the pipeline.yaml of %s is: who runs by it is blocked, by that file", async (level, of) => {
    stand(`${LEVELS[level]!.at}/pipeline.yaml`);
    const { own } = await listed(of);
    expect(own).toMatchObject({ status: "blocked", pipeline: expect.any(String) });
    const detail = (await get(LEVELS[of]!.unit!)).body;
    expect(detail).toMatchObject({ status: "blocked", blocked: true, blockedReason: expect.stringContaining(`${LEVELS[level]!.at}/pipeline.yaml is there and cannot be read`) });
    expect(detail.stages).toBeUndefined();
  });

  it.each(["an episode", "a shot"])("where the pipeline.yaml of %s is: no route judges or runs a stage of it, by whoever asks, and its journal has no new line", async (level) => {
    const { at, unit } = LEVELS[level]!;
    stand(`${at}/pipeline.yaml`);
    const asked: Request[] = [
      { method: "GET", url: `${unit}/status` }, { method: "GET", url: `${unit}/takes` },
      ...["claim", "execute"].map((what) => ({ method: "POST", url: `${unit}/stages/plan/${what}`, body: {} })),
      { method: "POST", url: `${unit}/stages/plan/reject`, body: { reviewOf: `1:${"0".repeat(64)}`, note: "no" } },
      { method: "POST", url: `${unit}/stages/plan/approve`, body: { reviewOf: `1:${"0".repeat(64)}` } },
      { method: "POST", url: `${unit}/stages/plan/select`, body: { attempt: 1 } },
      { method: "POST", url: `${unit}/execute`, body: {} }, { method: "POST", url: `${unit}/execute`, body: { dryRun: true } },
      { method: "POST", url: `${unit}/rerun-plan`, body: {} }, { method: "POST", url: `${unit}/snapshot`, body: {} },
    ];
    for (const request of asked) {
      for (const who of ["agent", "person"] as const) {
        const { status, body } = await gateway.answered(request.url, gateway.ask(who, request));
        const said = `${who}: ${request.method} ${request.url}: ${status} ${JSON.stringify(body)}`;
        expect(status >= 400 || body.ok === false, said).toBe(true);
        expect(JSON.stringify(body), said).toMatch(/pipeline\.yaml is there and cannot be read/);
      }
    }
    expect(readFileSync(gateway.at(at, "journal/events.jsonl"), "utf-8")).toBe("");
  });
});
