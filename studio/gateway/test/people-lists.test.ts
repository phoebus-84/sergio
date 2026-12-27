// The lists of what waits for a person, in a channel that several people decide
// in (ADR-0127): each answer says whose it is, and an approval that does not
// count hides no rejection.

import { afterAll, beforeAll, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendJournalEvent } from "@studio/contracts/src/journal.mjs";
import { buildGateReview } from "@studio/contracts/src/gate-review.mjs";
import { validateLibraryAnswer } from "@studio/contracts/src/library-answers.mjs";
import { validateSeriesAnswer } from "@studio/contracts/src/series-answers.mjs";
import { accept, decidedBy, listBy, newKey, putList } from "../../contracts/test/lib/shared-channel.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { NO_AGENT } from "./support/no-agent.js";

const savedRoot = process.env.AVG_LIBRARY_ROOT;
let gateway: GatewayInstance;
let root: string;
let keys: string;
let token: string;
beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  root = realpathSync(mkdtempSync(join(tmpdir(), "gw-people-lists-")));
  keys = mkdtempSync(join(tmpdir(), "gw-people-lists-keys-"));
  const config = loadConfig();
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "fatal";
  token = resolveToken(config.token);
  gateway = await createGateway(config, token, undefined, NO_AGENT);
  await gateway.app.ready();
}, 60_000);
afterAll(async () => {
  await gateway?.app.close();
  for (const dir of [root, keys]) rmSync(dir, { recursive: true, force: true });
  if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
});

it("a rejection stands beside an approval of nobody's, and says whose it is, in a film's list and in a series'", async () => {
  const mine = readFileSync(join(keys, "operator-key"), "utf-8").trim();
  const [ada, eve] = [newKey(), newKey()];
  const UNITS = [
    { ref: { channel: "tide", series: "_", episode: "_" }, dir: join(root, "tide"), waiting: "/api/films/tide/reviews/waiting", holds: (answer: unknown) => validateLibraryAnswer("ReviewsWaiting", answer) },
    { ref: { channel: "harbour", series: "boats", episode: "one" }, dir: join(root, "harbour/series/boats/episodes/one"), waiting: "/api/channels/harbour/series/boats/waiting", holds: (answer: unknown) => validateSeriesAnswer("SeriesWaiting", answer) },
  ];
  const stages = [{ id: "draft", name: "Draft", type: "editorial", description: "d", inputs: [], outputs: [], gates: { autopilot: true, review: "human", retry_on_failure: 0 }, depends_on: [] }];
  mkdirSync(join(root, "pipelines"));
  writeFileSync(join(root, "pipelines/lists.yaml"), JSON.stringify({ pipeline: { id: "lists", version: "1.0.0", description: "For this test.", stages } }));
  for (const { ref, dir, waiting, holds } of UNITS) {
    mkdirSync(join(dir, "artifacts"), { recursive: true });
    if (ref.channel === "tide") writeFileSync(join(dir, "film.yaml"), "title: Tide\n");
    else writeFileSync(join(dir, "episode.json"), "{}");
    writeFileSync(join(dir, "pipeline.yaml"), "pipeline: lists\n");
    writeFileSync(join(dir, "artifacts/a.md"), "a");
    const unit = `/api/channels/${ref.channel}/series/${ref.series}/episodes/${ref.episode}`;
    const ask = async (method: "GET" | "POST", url: string, payload?: object) => (await gateway.app.inject({ method, url, headers: { authorization: `Bearer ${mine}` }, ...(payload ? { payload } : {}) })).json();
    const claimed = await ask("POST", `${unit}/stages/draft/claim`, {});
    expect(claimed.outcome?.leaseId, JSON.stringify(claimed)).toBeTruthy();
    const done = await ask("POST", `${unit}/stages/draft/complete`, { leaseId: claimed.outcome.leaseId, outputs: ["artifacts/a.md"] });
    expect(done.outcome.status, JSON.stringify(done)).toBe("awaiting_review");
    const list = listBy(ada, [{ key: ada, name: "Ada" }, { key: mine, name: "Me" }], { id: ref.channel.padEnd(26, "x") });
    putList(root, ref.channel, list);
    const lists = [["tide", listBy(ada, [{ key: ada, name: "Ada" }, { key: mine, name: "Me" }], { id: "tide".padEnd(26, "x") })], ["harbour", list]].filter(([name]) => ref.channel === "harbour" || name === "tide");
    accept(root, mine, lists as never);
    const say = (key: string, decision: "approved" | "rejected") => appendJournalEvent(dir, {
      type: decision === "approved" ? "approval-granted" : "approval-rejected", actor: "runtime", episode: ref,
      data: decidedBy(buildGateReview({ stageId: "draft", decision, origin: "human", actor: "runtime", episode: `${ref.channel}/${ref.series}/${ref.episode}`, note: "Dull.", binding: { planHash: "a".repeat(64), outputs: [{ path: "artifacts/a.md", sha256: "b".repeat(64) }] } }), key, list),
    });
    await say(ada, "rejected");
    await say(eve, "approved");
    const answer = await ask("GET", waiting);
    expect(holds(answer)).toEqual([]);
    expect(answer.unread).toEqual([]);
    expect(answer.waiting.map((one: { rejection: unknown }) => one.rejection)).toEqual([{ at: expect.any(String), origin: "human", note: "Dull.", who: { standing: "trusted", permits: true, by: list.owner, name: "Ada" } }]);
  }
});
