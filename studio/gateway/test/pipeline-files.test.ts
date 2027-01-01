// A pipeline's file is read up to one length, by what runs it and by what judges a
// change of it. Nobody puts one where it is read that the engine would not read, and
// where one is there all the same, no other pipeline is run in its place.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { GatewayApart, LEVELS, type Who } from "./support/gateway-apart.js";

const gateway = new GatewayApart();
beforeAll(async () => {
  gateway.library();
  await gateway.start();
}, 60_000);
afterAll(() => gateway.close());

const engines = (id: string) => readFileSync(fileURLToPath(new URL(`../../pipelines/pipelines/${id}.yaml`, import.meta.url)), "utf-8");
/** A film's own, by the name of one of the engine's that asks nobody: it has a person asked of its plan, its takes and its cut. */
const ASKS = engines("film-shot").replace("id: film-shot", "id: film-shot-auto").replaceAll(/review: none/g, "review: human").replace("autopilot: false", "autopilot: true");
const MOST = 2 ** 20;
const long = (text: string, bytes = MOST + 1) => `${text}# ${"x".repeat(bytes - Buffer.byteLength(text) - 3)}\n`;
const SHOT = LEVELS["a shot"]!, FILM = LEVELS["a film"]!;
const MANIFEST = "pipelines/film-shot-auto.yaml";
const REFUSED = /would be a pipeline the engine cannot read.*over the 1048576 that one is read to\. Nothing was changed/;

beforeEach(() => {
  gateway.library();
  gateway.put(`tide/${MANIFEST}`, ASKS);
  gateway.put("tide/pipeline.yaml", "shots: film-shot-auto\n");
});
const ask = async (who: Who, method: string, url: string, body?: object) => gateway.answered(`${method} ${url} by the ${who}`, gateway.ask(who, { method, url, ...(body ? { body } : {}) }));
const claim = async (stage: string) => (await ask("agent", "POST", `${SHOT.unit}/stages/${stage}/claim`, {})).body;
const perform = async (stage: string, file: string) => {
  const { outcome } = await claim(stage);
  expect(outcome, stage).toMatchObject({ status: "claimed" });
  gateway.put(`${SHOT.at}/artifacts/${file}`, "# what was made\n");
  return (await ask("agent", "POST", `${SHOT.unit}/stages/${stage}/complete`, { leaseId: outcome.leaseId, outputs: [`artifacts/${file}`] })).body.outcome;
};

describe("a review that a library's own pipeline asks of a person", () => {
  it.each([["its manifest", MANIFEST, ASKS], ["what declares it", "pipeline.yaml", "shots: film-shot-auto\n"]])("waits for them, whatever length the agent writes %s at", async (_what, path, text) => {
    expect((await claim("plan")).outcome).toMatchObject({ status: "claimed" });
    for (const who of ["agent", "person"] as const) {
      const answer = await ask(who, "PUT", `${FILM.files}/files`, { path, content: long(text) });
      expect([answer.status, answer.body.message]).toEqual([403, expect.stringMatching(REFUSED)]);
    }
    expect(readFileSync(gateway.at("tide", path), "utf-8")).toBe(text);
    const { outcome } = (await ask("person", "GET", `${SHOT.unit}/status`)).body;
    expect(outcome).toBeUndefined();
  });

  it("is asked for once its stage is done, and the next does not begin", async () => {
    expect(await perform("plan", "shot-plan.md")).toMatchObject({ status: "awaiting_review" });
    expect((await ask("agent", "PUT", `${FILM.files}/files`, { path: MANIFEST, content: long(ASKS) })).status).toBe(403);
    expect((await claim("media")).outcome).toMatchObject({ status: "blocked" });
  });

  it.each<[string, () => void]>([
    ["longer than one is read to", () => writeFileSync(gateway.at("tide", MANIFEST), long(ASKS))],
    ["a folder", () => gateway.stand(`tide/${MANIFEST}`, (at) => void mkdirSync(at))],
  ])("is not passed by where its manifest is %s: nothing is run, the unit is blocked and says by what, and a person decides once it is mended", async (_what, stand) => {
    expect(await perform("plan", "shot-plan.md")).toMatchObject({ status: "awaiting_review" });
    stand();
    const says = /tide\/pipelines\/film-shot-auto\.yaml is there and cannot be read: .*until a person mends it, or takes it away/;
    for (const who of ["agent", "person"] as const) {
      for (const [method, what, body] of [["POST", "stages/media/claim", {}], ["POST", "execute", {}], ["GET", "status"], ["POST", "stages/plan/approve", { note: "yes" }]] as const) {
        const answer = await ask(who, method, `${SHOT.unit}/${what}`, body);
        expect([answer.body.ok, JSON.stringify(answer.body)], what).toEqual([false, expect.stringMatching(says)]);
      }
    }
    expect((await ask("person", "GET", SHOT.unit!)).body).toMatchObject({ status: "blocked", blocked: true, blockedReason: expect.stringMatching(says) });
    const listed = (await ask("person", "GET", "/api/channels/tide/series/shore/episodes")).body as { slug: string; status: string }[];
    expect(listed.map(({ status }) => status)).toEqual(["blocked", "blocked"]);
    gateway.stand(`tide/${MANIFEST}`, (at) => writeFileSync(at, ASKS));
    const { stages } = (await ask("person", "GET", `${SHOT.unit}/status`)).body.data as { stages: { id?: string; stageId: string; reviewOf?: string }[] };
    const { reviewOf } = stages.find(({ stageId }) => stageId === "plan")!;
    const decided = await ask("person", "POST", `${SHOT.unit}/stages/plan/approve`, { note: "yes", reviewOf });
    expect(decided.body.outcome, JSON.stringify(decided.body)).toMatchObject({ status: "approved" });
    expect((await claim("media")).outcome).toMatchObject({ status: "claimed" });
  });
});

describe.each(["agent", "person"] as const)("the %s", (who) => {
  it("puts one that is as long as it may be, and none that is longer, by whichever way a file is put", async () => {
    gateway.put("tide/long.txt", long(ASKS));
    gateway.put("tide/bag/film-shot-auto.yaml", long(ASKS));
    const PLACES = ["pipelines/more.yaml", "pipeline.yaml", "pipelines/in/more.yml", "scenes/shore/pipelines/more.yaml", "scenes/shore/shots/one/pipeline.yaml"];
    for (const path of PLACES) {
      if (path === "pipeline.yaml") gateway.stand("tide/pipeline.yaml", () => undefined);
      const put = { "a write": ["PUT", `${FILM.files}/files`, { path, content: long(ASKS) }], "a file made": ["POST", `${FILM.files}/files`, { path, content: long(ASKS) }], "a move": ["POST", `${FILM.files}/move`, { from: "long.txt", to: path }] } as const;
      for (const [what, [method, url, body]] of Object.entries(put)) {
        const answer = await ask(who, method, url, body);
        expect([what, path, answer.status, existsSync(gateway.at("tide", path))]).toEqual([what, path, 403, false]);
      }
      const at = path.lastIndexOf("/");
      const upload = await gateway.upload(who, `${FILM.files}/upload`, at < 0 ? "" : path.slice(0, at), path.slice(at + 1), long(ASKS));
      expect([path, upload === "no answer" ? 0 : upload.status, existsSync(gateway.at("tide", path))]).toEqual([path, 403, false]);
    }
    const folder = await ask(who, "POST", `${FILM.files}/move`, { from: "bag", to: "scenes/shore/pipelines" });
    expect([folder.status, folder.body.message]).toEqual([403, expect.stringMatching(REFUSED)]);
    // As long as one is read to: it is there, and it is read.
    gateway.put("tide/long.txt", long(ASKS, MOST));
    expect((await ask(who, "POST", `${FILM.files}/move`, { from: "long.txt", to: "pipelines/more.yaml" })).status).toBe(200);
    expect((await claim("plan")).outcome).toMatchObject({ status: "claimed" });
  });
});

it("a person moves one that is too long away, and its unit is run again", async () => {
  writeFileSync(gateway.at("tide", MANIFEST), long(ASKS));
  expect((await claim("plan")).ok).toBe(false);
  expect((await ask("person", "POST", `${FILM.files}/move`, { from: MANIFEST, to: "kept.txt" })).status).toBe(200);
  expect((await claim("plan")).outcome).toMatchObject({ status: "claimed" });
});

it.each(["an episode", "a film", "a scene", "a shot"])("what %s declares stays as it is where work is under way, whatever length another is written at", async (level) => {
  const { at, files, unit } = LEVELS[level]!;
  const text = "# nothing yet\n";
  gateway.put(`${at}/pipeline.yaml`, text);
  gateway.put(`${at}/journal/events.jsonl`, '{"type":"stage-leased"}\n');
  for (const who of ["agent", "person"] as const) {
    expect((await ask(who, "PUT", `${files}/files`, { path: "pipeline.yaml", content: long(text) })).status).toBe(403);
    expect((await ask(who, "PUT", `${files}/file/pipeline.yaml`, { content: long(text) })).status).toBe(403);
    expect(readFileSync(gateway.at(at, "pipeline.yaml"), "utf-8")).toBe(text);
  }
  expect((await ask("person", "GET", unit!)).body.blockedReason ?? "").not.toMatch(/pipeline/);
});

it.each(["agent", "person"] as const)("settings longer than one is read to, which say who reviews a layout sheet, are put nowhere by the %s", async (who) => {
  const { files, at } = LEVELS["a series"]!, SETTINGS = "sheet: { approval: review }\n", said = /would be settings the engine cannot read.*over the 1048576 that one is read to\. Nothing was changed/;
  gateway.put(`${at}/long.txt`, long(SETTINGS));
  const there = { path: "settings.yaml", content: long(SETTINGS) };
  for (const [method, url, body] of [["PUT", "files", there], ["POST", "files", there], ["POST", "move", { from: "long.txt", to: "settings.yaml" }]] as const) {
    const answer = await ask(who, method, `${files}/${url}`, body);
    expect([method, url, answer.status, existsSync(gateway.at(at, "settings.yaml"))]).toEqual([method, url, 403, false]);
    if (who === "person") expect(answer.body.message).toMatch(said);
  }
  const upload = await gateway.upload(who, `${files}/upload`, "", "settings.yaml", long(SETTINGS));
  expect([upload === "no answer" ? 0 : upload.status, existsSync(gateway.at(at, "settings.yaml"))]).toEqual([403, false]);
  gateway.put(`${at}/settings.yaml`, long(SETTINGS, MOST));
  expect((await ask("person", "GET", `${files}/sheet-approval`)).body).toMatchObject({ approval: "review", state: "said" });
});
