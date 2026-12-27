// A stage's outputs are never a person's files, through the routes a client
// uses: a thread that a completion names, or that a take recorded before names,
// is as its people left it, whoever makes the stage again or chooses a take.
// And a gateway whose operator key was set by hand goes on as it was.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { appendJournalEvent } from "@studio/contracts/src/journal.mjs";
import { candidatePath } from "@studio/contracts/src/takes.mjs";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { NO_AGENT } from "./support/no-agent.js";

const savedRoot = process.env.AVG_LIBRARY_ROOT;
const REF = { channel: "harbour", series: "boats", episode: "one" };
/** The episode that a test is of. */
let episode = REF.episode;
const STAGE = "brief";
const BY_HAND = "a short key";
let gateway: GatewayInstance;
let root: string;
let keys: string;
const tokens = { agent: "", person: BY_HAND };
const at = (...parts: string[]) => join(root, "harbour/series/boats/episodes", episode, ...parts);
const put = (file: string, text: string) => { mkdirSync(dirname(at(file)), { recursive: true }); writeFileSync(at(file), text); };
const ask = async (who: keyof typeof tokens, method: "GET" | "POST", path: string, payload?: object) => {
  const res = await gateway.app.inject({ method, url: `/api/channels/harbour/series/boats/episodes/${episode}${path}`, headers: { authorization: `Bearer ${tokens[who]}` }, ...(payload ? { payload } : {}) });
  return { status: res.statusCode, body: res.json(), text: res.body };
};

beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  root = mkdtempSync(join(tmpdir(), "gw-outputs-"));
  keys = mkdtempSync(join(tmpdir(), "gw-outputs-keys-"));
  writeFileSync(join(keys, "operator-key"), `${BY_HAND}\n`, { mode: 0o600 });
  for (episode of ["two", "one"]) {
    put("episode.json", "{}");
    put("pipeline.yaml", "pipeline:\n  extends: narrated-illustrated-video\n");
  }
  const config = loadConfig();
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "fatal";
  tokens.agent = resolveToken(config.token);
  gateway = await createGateway(config, tokens.agent, undefined, NO_AGENT);
  await gateway.app.ready();
}, 60_000);
afterAll(async () => {
  await gateway?.app.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(keys, { recursive: true, force: true });
  if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
});

/** The stage claimed and completed with these files, by one or the other. */
const complete = async (who: keyof typeof tokens, outputs: string[]) => {
  const claimed = await ask(who, "POST", `/stages/${STAGE}/claim`, { rerun: true });
  expect(claimed.body.outcome?.leaseId, claimed.text).toBeTruthy();
  return ask(who, "POST", `/stages/${STAGE}/complete`, { leaseId: claimed.body.outcome.leaseId, outputs });
};

describe("a thread and the takes of a stage", () => {
  it("is not the stage's by the agent's word, and what is said in it stays when a person makes the stage again or chooses a take", async () => {
    const opened = await ask("person", "POST", "/reviews", { anchor: "script", body: "Slower." });
    const thread = `reviews/${opened.body.id}.json`;
    // A take from before: it holds the thread as it was.
    const files = { "artifacts/brief.md": "the first", [thread]: readFileSync(at(thread), "utf-8") };
    for (const [file, text] of Object.entries(files)) { put(file, text); put(candidatePath(STAGE, 1, file), text); }
    const common = { stageId: STAGE, leaseId: "from-before", attemptNumber: 1 };
    const digests = Object.entries(files).map(([path, text]) => ({ path, sha256: createHash("sha256").update(text).digest("hex") }));
    await appendJournalEvent(at(), { type: "stage-leased", actor: "runtime", episode: REF, data: { ...common, ttlMs: 60_000, expiresAt: new Date(Date.now() + 60_000).toISOString(), holder: "before" } });
    await appendJournalEvent(at(), { type: "stage-started", actor: "runtime", episode: REF, data: common });
    await appendJournalEvent(at(), { type: "stage-completed", actor: "runtime", episode: REF, data: { ...common, outputs: Object.keys(files), digests } });

    expect((await ask("person", "POST", `/reviews/${opened.body.id}/messages`, { body: "And quieter." })).status).toBe(201);
    const said = readFileSync(at(thread), "utf-8");
    const stands = (when: string) => expect(existsSync(at(thread)) && readFileSync(at(thread), "utf-8"), when).toBe(said);

    const named = await complete("agent", ["artifacts/brief.md", thread]);
    expect(named.body.outcome, named.text).toMatchObject({ status: "failed" });
    expect(named.body.outcome.reason).toContain(thread);
    stands("named by the agent");

    put("artifacts/brief.md", "the second");
    const again = await complete("person", ["artifacts/brief.md"]);
    expect(["completed", "awaiting_review"], again.text).toContain(again.body.outcome.status);
    expect(again.body.outcome.reason).toContain(thread);
    stands("made again by a person");

    const attempt = again.body.outcome.attemptNumber as number;
    for (const chosen of [1, attempt, 1]) {
      const answer = await ask("person", "POST", `/stages/${STAGE}/select`, { attempt: chosen });
      expect(answer.body.outcome, answer.text).toMatchObject({ status: "selected", outputs: ["artifacts/brief.md"] });
      expect(readFileSync(at("artifacts/brief.md"), "utf-8")).toBe(chosen === 1 ? "the first" : "the second");
      stands(`attempt ${chosen} chosen by a person`);
    }
    // The copy an old take keeps is no thread to anyone.
    expect(existsSync(at(candidatePath(STAGE, 1, thread)))).toBe(true);
    expect((await ask("person", "GET", "/reviews")).body.threads.map((one: { id: string }) => one.id)).toEqual([opened.body.id]);
  });

  it("a person signs with the key they set by hand, and it is checked, as before", async () => {
    const journal = readFileSync(at("journal/events.jsonl"), "utf-8").trim().split("\n").map((line) => JSON.parse(line) as { type: string; data: { origin?: string; signature?: string } });
    const chosen = journal.filter((event) => event.type === "take-selected");
    expect(chosen.every(({ data }) => data.origin === "human" && /^[0-9a-f]{64}$/.test(data.signature ?? ""))).toBe(true);
    const takes = (await ask("person", "GET", "/takes")).body;
    expect(JSON.stringify(takes)).toContain('"locked":true');
  });
});

describe("a render that a golden reference names", () => {
  it("is put back with the take a person chose, over what the agent's completion wrote again", async () => {
    episode = "two";
    const files = ["artifacts/brief.md", "output/gold.mp4"];
    const write = (n: number) => files.forEach((file) => put(file, `${file}, ${n}`));
    const there = () => files.map((file) => readFileSync(at(file), "utf-8"));
    put("../../templates/look/references/r.json", JSON.stringify({ episodeRef: { episode: "two" }, render: { path: files[1] } }));
    write(1);
    const first = await complete("person", files);
    expect(first.body.outcome.attemptNumber, first.text).toBe(1);
    const chosen = await ask("person", "POST", `/stages/${STAGE}/select`, { attempt: 1 });
    expect(chosen.body.outcome, chosen.text).toMatchObject({ status: "selected", outputs: files });

    write(2);
    const again = await complete("agent", files);
    expect(there()).toEqual(files.map((file) => `${file}, 1`));
    expect(again.body.outcome.reason, again.text).toContain("the operator's take, attempt 1, stays selected");
    expect(again.body.outcome.reason).not.toContain(files[1]);
  });
});
