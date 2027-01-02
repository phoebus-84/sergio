// A full journal set aside through the gateway: a person's alone to ask, with what
// it would leave said before; after it the agent may do what it might and no more,
// what is older is read in the journal that is kept, and a file is put back from
// its own versions as before (ADR-0142).

import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { appendFileSync, cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, truncateSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { reserveSpend } from "@studio/contracts/src/budget.mjs";
import { validateGenerations } from "@studio/contracts/src/generations.mjs";
import { editCut } from "@studio/film";
import { validateJournalAnswer } from "@studio/contracts/src/journal-answers.mjs";
import { buildJournalEvent, parseJournal } from "@studio/contracts/src/journal.mjs";
import { validateProductionAnswer } from "@studio/contracts/src/production-answers.mjs";
import { validateSeriesAnswer } from "@studio/contracts/src/series-answers.mjs";
import { GatewayApart, LEVELS, type Who } from "./support/gateway-apart.js";

const MiB = 2 ** 20, AT = "journal/events.jsonl";
const UNITS = { "an episode": { channel: "lessons", series: "physics", episode: "one" }, "a film": { channel: "tide", series: "_", episode: "_" }, "a scene": { channel: "tide", series: "shore", episode: "_" }, "a shot": { channel: "tide", series: "shore", episode: "one" } };
type Unit = keyof typeof UNITS;
/** Two stages that are a person's to decide, and one that is not. */
const OWN = `pipeline:\n  id: own\n  version: "1.0.0"\n  description: "Three, one after another."\n  stages:\n${[["plan", "human", ""], ["media", "none", "plan"], ["cut", "human", "media"]].map(([id, review, after]) => `    - id: ${id}\n      name: "${id}"\n      type: editorial\n      description: "One."\n      inputs: []\n      outputs: []\n      gates: { autopilot: true, review: ${review}, retry_on_failure: 2 }\n      depends_on: [${after}]\n`).join("")}`;

const gateway = new GatewayApart();
const library = (): void => {
  gateway.library();
  for (const channel of ["lessons", "tide"]) gateway.put(`${channel}/pipelines/own.yaml`, OWN);
  gateway.put("lessons/pipeline.yaml", "pipeline: own\n");
  gateway.put("tide/pipeline.yaml", "pipeline: own\nscenes: own\nshots: own\n");
};
beforeAll(async () => {
  library();
  gateway.put("lessons/series/physics/episodes/one/journal/events.jsonl", `${"x".repeat(1_000)}\n`.repeat(32_000));
  // A journal is read several times one after another here, as its unit's work is.
  gateway.holdReadings(`lessons/series/physics/episodes/one/${AT}`, 24);
  library();
  await gateway.start();
}, 60_000);
beforeEach(library);
afterAll(() => gateway.close());

const unit = (what: Unit) => {
  const level = LEVELS[what]!, file = gateway.at(level.at, AT);
  const ask = async (who: Who, method: string, url: string, body?: object) => gateway.answered(`${method} ${url}`, gateway.ask(who, { method, url: url.startsWith("/") ? url : `${level.unit}/${url}`, ...(body ? { body } : {}) }, ...(url.endsWith("/aside") ? [30_000] : [])));
  const fill = (to = 31 * MiB): void => {
    for (let left = to - statSync(file).size; left > 0; left = to - statSync(file).size) {
      appendFileSync(file, Array.from({ length: Math.ceil(Math.min(MiB, left) / 4_400) }, () => `${JSON.stringify(buildJournalEvent({ type: "file-changed", actor: "human", episode: UNITS[what], data: { change: "written", path: "x".repeat(4_000), kind: "file", previous: null, origin: "human" } }))}\n`).join(""));
    }
  };
  const stages = async (who: Who) => (await ask(who, "GET", "status")).body.data.stages as { stageId: string; state: string; reviewOf?: string }[];
  const claim = async (stage: string): Promise<string> => {
    const { outcome } = (await ask("agent", "POST", `stages/${stage}/claim`, { rerun: true })).body;
    expect(outcome?.leaseId, JSON.stringify(outcome)).toBeTypeOf("string");
    return outcome.leaseId;
  };
  const done = async (stage: string, file = `${stage}.md`) => {
    const leaseId = await claim(stage);
    if (file !== "cut.json") gateway.put(`${level.at}/artifacts/${file}`, file.endsWith(".json") ? { of: leaseId } : `of ${leaseId}`);
    const { status, body } = await ask("agent", "POST", `stages/${stage}/complete`, { leaseId, outputs: [`artifacts/${file}`] });
    expect([status, ["completed", "awaiting_review"].includes(body.outcome?.status)], JSON.stringify(body)).toEqual([200, true]);
  };
  const decide = async (stage: string, how: "approve" | "reject") => {
    const { reviewOf } = (await stages("person")).find(({ stageId }) => stageId === stage)!;
    const { status, body } = await ask("person", "POST", `stages/${stage}/${how}`, { note: "said", reviewOf });
    expect([status, body.outcome?.status], JSON.stringify(body)).toEqual([200, how === "approve" ? "approved" : "rejected"]);
  };
  return { ...level, ref: UNITS[what], file, ask, fill, stages, claim, done, decide, events: () => parseJournal(readFileSync(file, "utf-8"), { strict: true }) };
};
const LONG = { timeout: 90_000 };

it.each(Object.keys(UNITS) as Unit[])("%s: a person sets its journal aside, once it is told what would be, and its history goes on with the older part named", LONG, async (what) => {
  const u = unit(what);
  const early = [await u.ask("person", "POST", "journal/aside", {}), await u.ask("person", "POST", "journal/aside", { dryRun: true })];
  for (const { status, body } of early) expect([status, body.error]).toEqual([409, "JOURNAL_HAS_ROOM"]);
  for (let i = 0; i < 3; i += 1) await u.done("plan");
  u.fill();
  const was = readFileSync(u.file);
  for (const body of [{}, { dryRun: true }]) expect((await u.ask("agent", "POST", "journal/aside", body))).toMatchObject({ status: 403, body: { error: "OPERATOR_REQUIRED" } });
  expect((await u.ask("person", "POST", "journal/aside", { sure: true })).status).toBe(400);
  expect((await u.ask("person", "POST", `${u.unit!.slice(0, u.unit!.lastIndexOf("/"))}/none/journal/aside`, {})).status).toBe(404);
  const would = await u.ask("person", "POST", "journal/aside", { dryRun: true });
  expect([would.status, validateJournalAnswer("JournalSetAside", would.body)], JSON.stringify(would.body)).toEqual([200, []]);
  // A stage's last success and its choice go; the takes before are said before they can be chosen no more.
  expect(would.body).toMatchObject({ dryRun: true, carried: { stages: [{ stageId: "plan", attempts: 1, claimOpen: false, takesLeft: [1, 2] }] }, inGit: false });
  expect(readFileSync(u.file).equals(was)).toBe(true);
  expect(readdirSync(join(u.file, "..")).filter((name) => name.startsWith("events"))).toEqual(["events.jsonl"]);

  const pages = (await u.ask("person", "GET", "journal?limit=5")).body;
  const { status, body } = await u.ask("person", "POST", "journal/aside", {});
  expect([status, validateJournalAnswer("JournalSetAside", body)]).toEqual([200, []]);
  expect(body.carried).toEqual(would.body.carried);
  expect(readFileSync(gateway.at(u.at, body.aside.file)).equals(was)).toBe(true);

  const now = (await u.ask("person", "GET", "journal?limit=5")).body;
  expect(validateJournalAnswer("UnitJournal", now)).toEqual([]);
  expect(now.aside).toEqual([{ file: body.aside.file, bytes: was.length, state: "kept" }]);
  const made = (await u.ask("person", "GET", "generations")).body;
  expect([validateGenerations("Generations", made), made.aside]).toEqual([[], now.aside]);
  const query = `journal?limit=5&aside=${encodeURIComponent(body.aside.file)}`;
  const kept = (await u.ask("person", "GET", query)).body;
  expect([kept.events, kept.earlier, kept.malformed]).toEqual([pages.events, pages.earlier, 0]);
  expect([kept.undo, kept.noLongerKept, kept.cutStep]).toEqual(Array(3).fill(kept.events.map(() => null)));
  const before = (await u.ask("person", "GET", `${query}&before=${encodeURIComponent(kept.earlier)}`)).body;
  expect(before.events.at(-1).id < kept.events[0].id).toBe(true);
  // A page named before is not in the one in use: that is said, and where it is.
  expect((await u.ask("person", "GET", `journal?before=${encodeURIComponent(pages.earlier)}`))).toMatchObject({ status: 400, body: { message: expect.stringMatching(/does not hold.*A person set an earlier one aside/) } });
  // A file that no journal says was set aside is named, and not read as the unit's.
  const stray = "journal/events-20200101T000000000Z.jsonl";
  writeFileSync(gateway.at(u.at, stray), was.subarray(0, was.indexOf(0x0a) + 1));
  expect((await u.ask("person", "GET", "journal")).body.aside.at(-1)).toMatchObject({ file: stray, state: "unnamed" });
  for (const [aside, why] of [[stray, /does not say it was set aside/], ["journal/events-20200102T000000000Z.jsonl", /has no journal set aside/], ["journal/agent-session.jsonl", /not one this route takes/], ["../events.jsonl", /not one this route takes/]] as const) {
    expect((await u.ask("person", "GET", `journal?aside=${encodeURIComponent(aside)}`))).toMatchObject({ status: 400, body: { message: expect.stringMatching(why) } });
  }
  rmSync(gateway.at(u.at, stray));
  rmSync(gateway.at(u.at, body.aside.file));
  expect((await u.ask("person", "GET", "journal")).body.aside).toEqual([{ file: body.aside.file, bytes: null, state: "gone" }]);

  // The lists of several units name it, and hold none of its lines.
  const ids = new Set(u.events().map(({ id }) => id));
  const name = `${u.ref.channel}/${u.ref.series}/${u.ref.episode}`;
  for (const url of what === "an episode" ? ["/api/channels/lessons/journal", "/api/channels/lessons/series/physics/journal"] : ["/api/films/tide/journal"]) {
    const list = (await u.ask("person", "GET", `${url}?limit=200`)).body;
    expect(what === "an episode" ? validateSeriesAnswer(list.series ? "SeriesJournal" : "ChannelJournal", list) : validateJournalAnswer("FilmJournal", list)).toEqual([]);
    expect(list.aside).toEqual([{ unit: name, journals: [expect.objectContaining({ file: body.aside.file })] }]);
    for (const entry of list.entries) if (entry.unit === name) expect(ids).toContain(entry.event.id);
  }
});

it.each(["an episode", "a shot"] as Unit[])("%s: its status says that the journal is near its end, and that it is full, before its work stops and after", LONG, async (what) => {
  const u = unit(what);
  const journals = async (who: Who) => {
    const { body } = await u.ask(who, "GET", "status");
    expect(validateProductionAnswer("StatusAnswer", body)).toEqual([]);
    return body.data.journals;
  };
  u.fill();
  expect(await journals("agent")).toBeUndefined();
  for (const [to, state] of [[46, "near"], [61, "full"]] as const) {
    u.fill(to * MiB);
    for (const who of ["agent", "person"] as const) expect(await journals(who)).toEqual([{ unit: Object.values(u.ref).join("/"), bytes: statSync(u.file).size, room: 60 * MiB, state }]);
  }
  expect((await u.ask("agent", "POST", "stages/plan/claim", {})).body.outcome).toMatchObject({ status: "blocked", reason: expect.stringMatching(/its journal is full.*A person sets a unit's aside/) });
  expect((await u.ask("person", "POST", "journal/aside", {})).status).toBe(200);
  expect(await journals("agent")).toBeUndefined();
  expect(await u.claim("plan")).toBeTypeOf("string");
});

/** What an agent may try that somebody judges by the unit's journal, and what is told of it. Each on the library as it was. */
const TRIES = (u: ReturnType<typeof unit>): [string, string, object?][] => {
  const up = u.parent!, top = `/api/channels/${u.ref.channel}`;
  return [
    ["PUT", `${u.files}/files`, { path: "settings.yaml", content: "mode: autopilot\n" }],
    ["PUT", `${top}/files`, { path: "settings.yaml", content: "mode: autopilot\n" }],
    ["PUT", `${u.files}/files`, { path: "pipeline.yaml", content: "extends: own\n" }],
    ["PUT", `${top}/files`, { path: "pipeline.yaml", content: "# none\n" }],
    ["PUT", `${top}/files`, { path: "pipelines/own.yaml", content: OWN.replaceAll("review: human", "review: none") }],
    ["DELETE", `${up.url}/files?path=${encodeURIComponent(up.path)}&recursive=true`],
    ["POST", `${up.url}/move`, { from: up.path, to: `${up.path}-b` }],
    ["DELETE", `${u.files}/files?path=${encodeURIComponent(AT)}`],
    ["PUT", `${u.files}/files`, { path: "journal/events-20200101T000000000Z.jsonl", content: "{}\n" }],
    ...["plan", "media", "cut"].flatMap((stage): [string, string, object?][] => [
      ["POST", `stages/${stage}/claim`, {}], ["POST", `stages/${stage}/claim`, { rerun: true }], ["POST", `stages/${stage}/approve`, { note: "mine" }], ["POST", `stages/${stage}/approve`, { note: "please", request: true }], ["POST", `stages/${stage}/reject`, { note: "mine" }],
      ["POST", `stages/${stage}/select`, { attempt: 1 }],
    ]),
    ["POST", "execute", {}], ["GET", "status"], ["GET", "budget"], ["GET", "journal?type=approval-granted&limit=1"], ["GET", u.ref.channel === "tide" ? "/api/films/tide/reviews/waiting" : "/api/channels/lessons/series/physics/waiting"],
  ];
};
const STANDS: Record<string, (u: ReturnType<typeof unit>) => Promise<void>> = {
  "begun, and nothing decided": async (u) => void await u.claim("plan"),
  "waiting for a person": (u) => u.done("plan"),
  "sent back": async (u) => { await u.done("plan"); await u.decide("plan", "reject"); },
  "approved, and the next done": async (u) => { await u.done("plan"); await u.decide("plan", "approve"); await u.done("media"); },
  "approved to the end": async (u) => { for (const stage of ["plan", "media", "cut"]) { await u.done(stage); if (stage !== "media") await u.decide(stage, "approve"); } },
  "with nothing but what was spent": async (u) => { await reserveSpend(gateway.at(u.at), { root: gateway.at(), episode: u.ref, capability: "image.generate", provider: "one", estimate: { currency: "USD", micros: 10 } }); },
};
/** What an answer says, without what is another at each request. */
const said = ({ status, body }: { status: number; body: unknown }) => JSON.stringify([status, body], (key, value: unknown) => (["correlationId", "durationMs", "totalDurationMs", "leaseId", "expiresAt", "at", "aside", "journals", "retryAfter", "earlier", "signature"].includes(key) ? undefined : value)).replace(/\([\d.]+s\)/g, "").replace(/\b[0-9a-f]{8}-[0-9a-f-]{27}\b/g, "<lease>").replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, "<time>");
/** What each of `tries` is answered to who asks it, each on the library as it was, which it is left as. */
const answersTo = async (u: ReturnType<typeof unit>, tries: [string, string, object?][], who: Who = "agent"): Promise<Record<string, string>> => {
  const copy = join(gateway.box, "as-it-was");
  const back = () => { for (const name of readdirSync(gateway.at())) rmSync(gateway.at(name), { recursive: true }); cpSync(copy, gateway.at(), { recursive: true, preserveTimestamps: true }); };
  rmSync(copy, { recursive: true, force: true });
  cpSync(gateway.at(), copy, { recursive: true, preserveTimestamps: true });
  const all: Record<string, string> = {};
  for (const [method, url, body] of tries) {
    const answer = await u.ask(who, method, url, body);
    all[`${method} ${url} ${JSON.stringify(body)}`] = said(answer);
    if (method !== "GET" && answer.status === 200) back();
  }
  back();
  return all;
};
it.each((["an episode", "a shot"] as Unit[]).flatMap((what) => Object.keys(STANDS).map((stands) => [what, stands] as const)))("%s %s: what the agent asks of it is answered the same before its journal is set aside and after", LONG, async (what, stands) => {
  const u = unit(what);
  await STANDS[stands]!(u);
  u.fill();
  const answers = () => answersTo(u, TRIES(u));
  const before = await answers();
  expect((await u.ask("person", "POST", "journal/aside", {})).status).toBe(200);
  const after = await answers();
  // Nothing of a unit that no stage was begun in holds who decides there; once its journal is set aside it is work under way, and that is a person's to change, and the unit a person's to move or delete.
  const held = stands !== "with nothing but what was spent" ? [] : Object.keys(after).filter((one) => after[one] !== before[one]);
  for (const one of held) expect([before[one], after[one]], one).toEqual([expect.stringMatching(/^\[200/), expect.stringMatching(/^\[403,.*(work is under way|already under way)/)]);
  expect(held.length).toBe(stands === "with nothing but what was spent" ? 4 : 0);
  expect({ ...after, ...Object.fromEntries(held.map((one) => [one, before[one]])) }).toEqual(before);
});

it.each(["an episode", "a shot"] as Unit[])("%s that asks a person, under way before its journal was set aside, is not the agent's to move or delete after: by the new journal alone, with what was carried or none of it", LONG, async (what) => {
  const u = unit(what), { url, path } = u.parent!;
  const taken = async (when: string) => {
    for (const [method, at, body] of [["DELETE", `${url}/files?path=${encodeURIComponent(path)}&recursive=true`], ["POST", `${url}/move`, { from: path, to: `${path}-b` }]] as const) {
      expect(await u.ask("agent", method, at, body), `${method}, ${when}`).toMatchObject({ status: 403, body: { message: expect.stringMatching(/under way/) } });
    }
    expect(statSync(u.file).isFile()).toBe(true);
  };
  await u.done("plan");
  await taken("before");
  u.fill();
  const { body: { aside } } = await u.ask("person", "POST", "journal/aside", {});
  await taken("after");
  // What is kept says nothing of it: not even that it cannot be read.
  rmSync(gateway.at(u.at, aside.file));
  mkdirSync(gateway.at(u.at, aside.file));
  await taken("with the kept journal no file");
  rmSync(gateway.at(u.at, aside.file), { recursive: true });
  const text = readFileSync(u.file, "utf-8");
  writeFileSync(u.file, text.slice(0, text.indexOf("\n") + 1));
  await taken("with its first line alone");
});

const SHA = (text: string) => `sha256:${createHash("sha256").update(text).digest("hex")}`;
it.each((["nobody", "a person, who approved it", "a person, who sent it back"]).flatMap((by) => ["nothing said of it", "the channel lets the agent's own count, and the series does not", "the agent's own counts"].map((says) => [by, says] as const)))("a layout sheet read by %s, with %s: who may read it, and what its review is, are answered the same after", LONG, async (by, says) => {
  const u = unit("an episode"), [channel, series] = ["/api/channels/lessons", "/api/channels/lessons/series/physics"];
  await u.claim("plan");
  for (const [file, text] of Object.entries({
    "episode-spec.json": "{}", "artifacts/edit-timeline.json": "timeline", "artifacts/layout-sheet/sheet.jpg": "grid", "artifacts/layout-sheet/frames/000.jpg": "still",
    "artifacts/layout-sheet/sheet.json": JSON.stringify({
      createdAt: "2026-10-08T18:24:18.796Z", inputsHash: SHA("inputs"), scale: 0.25, timeline: { path: "artifacts/edit-timeline.json", hash: SHA("timeline") }, rules: { source: "rules@1.0.0" },
      sheet: { path: "sheet.jpg", hash: SHA("grid"), columns: 1, rows: 1 }, frames: [{ index: 0, frame: 0, seconds: 0, label: "first", path: "frames/000.jpg", hash: SHA("still") }],
    }),
  })) gateway.put(`${u.at}/${file}`, text);
  if (says !== "nothing said of it") gateway.put("lessons/settings.yaml", "sheet:\n  approval: auto\n");
  if (says.startsWith("the channel")) gateway.put("lessons/series/physics/settings.yaml", "sheet:\n  approval: review\n");
  if (by !== "nobody") expect((await u.ask("person", "POST", "layout-sheet/review", { decision: by.endsWith("approved it") ? "approved" : "rejected", note: "read", sheetHash: SHA("grid") })).status).toBe(200);
  u.fill();
  const tries: [string, string, object?][] = [
    ["GET", "layout-sheet"], ["GET", "status"], ["POST", "layout-sheet/review", { decision: "approved", sheetHash: SHA("grid") }], ["POST", "execute", {}],
    ...[channel, series].flatMap((level): [string, string, object?][] => [
      ["GET", `${level}/sheet-approval`], ["PUT", `${level}/sheet-approval`, { approval: "auto" }], ["PUT", `${level}/sheet-approval`, { approval: "review" }],
      ["PUT", `${level}/files`, { path: "settings.yaml", content: "sheet:\n  approval: auto\n" }], ["PUT", `${level}/files`, { path: "settings.yaml", content: "# none\n" }], ["DELETE", `${level}/files?path=settings.yaml`],
    ]),
  ];
  const before = [await answersTo(u, tries), await answersTo(u, tries, "person")];
  // Where a person reads it, the agent does not have its own count.
  if (says !== "the agent's own counts") expect(before[0]![`PUT ${series}/sheet-approval {"approval":"auto"}`]).toMatch(/^\[403/);
  expect((await u.ask("person", "POST", "journal/aside", {})).status).toBe(200);
  expect([await answersTo(u, tries), await answersTo(u, tries, "person")]).toEqual(before);
});

/** A film's shot asked of a person at every stage, as the engine's own pipeline has them, its render last. */
const ASKS = readFileSync(new URL("../../pipelines/pipelines/film-shot.yaml", import.meta.url), "utf-8").replace("id: film-shot", "id: film-shot-own").replaceAll("review: none", "review: human").replaceAll("autopilot: false", "autopilot: true");
it.each(["waits for a person", "was sent back", "was approved", "was approved, and run again"])("a shot whose cut %s: its render is begun, or refused, the same after", LONG, async (stands) => {
  gateway.put("tide/pipelines/film-shot-own.yaml", ASKS);
  gateway.put("tide/pipeline.yaml", "shots: film-shot-own\n");
  const u = unit("a shot");
  for (const [stage, file] of [["plan", "shot-plan.md"], ["media", "shot-takes.json"]] as const) { await u.done(stage, file); await u.decide(stage, "approve"); }
  gateway.put("tide/film.yaml", "apiVersion: studio.video/v1alpha1\nkind: FilmProject\ntitle: Tide\nformat: { id: tiny-24, width: 160, height: 90, fps: 24 }\n");
  editCut(gateway.at(), u.ref, [{ op: "add-clip", track: "v1", clip: { id: "c1", source: { color: "#203050" }, duration: 1 } }]);
  await u.done("cut", "cut.json");
  if (stands !== "waits for a person") await u.decide("cut", stands === "was sent back" ? "reject" : "approve");
  if (stands.endsWith("run again")) await u.done("cut", "cut.json");
  u.fill();
  const tries: [string, string, object?][] = [["POST", "stages/render/claim", {}], ["POST", "stages/render/execute", {}], ["POST", "execute", {}], ["GET", "status"]];
  const before = [await answersTo(u, tries), await answersTo(u, tries, "person")];
  const isFree = stands === "was approved";
  expect(before[0]!["POST stages/render/claim {}"]!.includes('"status":"claimed"')).toBe(isFree);
  expect(before[0]!["POST stages/render/execute {}"]!.includes('"status":"blocked"')).toBe(!isFree);
  expect((await u.ask("person", "POST", "journal/aside", {})).status).toBe(200);
  expect([await answersTo(u, tries), await answersTo(u, tries, "person")]).toEqual(before);
});

it.each(["an episode", "a shot"] as Unit[])("%s: what a person kept of a file before is put back after, and no route writes the line that says a journal was set aside", LONG, async (what) => {
  const u = unit(what);
  const write = async (content: string) => (await u.ask("person", "PUT", `${u.files}/files`, { path: "notes.md", content })).body;
  await write("the first");
  await write("the second");
  u.fill();
  const { body: page } = await u.ask("person", "GET", "journal?type=file-changed&limit=1");
  expect(page.events).toHaveLength(1);
  const { body } = await u.ask("person", "POST", "journal/aside", {});
  const { body: kept } = await u.ask("person", "GET", `${u.files}/revisions?path=notes.md`);
  const first = kept.revisions[0];
  const restored = await u.ask("person", "POST", `${u.files}/revisions/restore`, { path: "notes.md", id: first.id });
  expect(restored.status, JSON.stringify(restored.body)).toBe(200);
  expect(readFileSync(gateway.at(u.at, "notes.md"), "utf-8")).toBe("the first");
  // And that is undone in the new one.
  const { body: now } = await u.ask("person", "GET", "journal?limit=1");
  expect(now.undo[0]).toMatchObject({ kind: "restore" });

  const line = JSON.stringify(u.events()[0]);
  for (const who of ["agent", "person"] as const) {
    for (const path of [AT, "journal/./events.jsonl"]) expect((await u.ask(who, "PUT", `${u.files}/files`, { path, content: `${line}\n` })).status, `${who} ${path}`).toBeGreaterThanOrEqual(400);
  }
  // The one that is kept is nobody's but a person's to take away.
  for (const [method, url, given] of [["DELETE", `${u.files}/files?path=${encodeURIComponent(body.aside.file)}`], ["PUT", `${u.files}/files`, { path: body.aside.file, content: "" }], ["POST", `${u.files}/move`, { from: body.aside.file, to: "notes/old.jsonl" }]] as const) {
    expect((await u.ask("agent", method, url, given)).status, `${method} ${url}`).toBe(403);
  }
  expect(u.events().filter(({ type }) => type === "journal-set-aside")).toHaveLength(1);
  expect(statSync(gateway.at(u.at, body.aside.file)).size).toBe(body.aside.bytes);
});

it.each(["an episode", "a shot"] as Unit[])("%s: a step of its cut is taken back after, a comment is answered, and a step that only the kept journal tells of is not undone, which is said", LONG, async (what) => {
  const u = unit(what), step = "stp_before";
  if (what === "a shot") gateway.put("tide/film.yaml", "apiVersion: studio.video/v1alpha1\nkind: FilmProject\ntitle: Tide\nformat: { id: tiny-24, width: 160, height: 90, fps: 24 }\n");
  const cut = (id: string) => editCut(gateway.at(), u.ref, [{ op: "add-clip", track: "v1", clip: { id, source: { color: "#203050" }, duration: 4 } }]);
  cut("c1");
  cut("c2");
  const thread = await u.ask("person", "POST", "reviews", { anchor: "script/scene-1", body: "Slower here." });
  expect(thread.status, JSON.stringify(thread.body)).toBe(201);
  appendFileSync(u.file, `${JSON.stringify(buildJournalEvent({ type: "file-changed", actor: "human", episode: u.ref, correlationId: step, data: { change: "written", path: "notes.md", kind: "file", previous: null, origin: "human" } }))}\n`);
  u.fill();
  expect((await u.ask("person", "POST", "journal/aside", {})).status).toBe(200);
  const cuts = what === "a shot" ? "/api/films/tide/units/shore/one/cut" : "cut";
  const { body: now } = await u.ask("person", "GET", cuts);
  const undone = await u.ask("person", "POST", `${cuts}/undo`, { expectedRevision: now.revision ?? now.cut.revision });
  expect([undone.status, JSON.stringify(undone.body.cut?.tracks ?? undone.body)]).toEqual([200, expect.not.stringContaining("c2")]);
  const id = (thread.body.thread ?? thread.body).id;
  expect((await u.ask("person", "POST", `reviews/${id}/messages`, { author: "operator", body: "And here." })).status).toBe(201);
  expect(await u.ask("person", "POST", "generations/undo", { step })).toMatchObject({ status: 404, body: { error: "STEP_NOT_FOUND", message: expect.stringMatching(/set aside.*Nothing was changed/) } });
});

/** As git merges a journal: each side's lines. */
const unionOf = (base: Buffer, ours: Buffer, theirs: Buffer): Buffer => {
  const at = mkdtempSync(join(gateway.box, "merge-"));
  for (const [name, bytes] of Object.entries({ ours, base, theirs })) writeFileSync(join(at, name), bytes);
  return execFileSync("git", ["merge-file", "-p", "--union", "ours", "base", "theirs"], { cwd: at, maxBuffer: 256 * MiB });
};
/** The gateway ended and started again: nothing it only remembered is left. */
const again = async () => { gateway.end(); await gateway.start(); };

it.each([["ours first, the kept journal there", false, false], ["ours first, the kept journal deleted", false, true], ["theirs first, the kept journal there", true, false], ["theirs first, the kept journal deleted", true, true]] as const)("a unit under git whose journal was set aside in two copies that were then merged waits for a person, who is told what to do, and works when it is done: %s", LONG, async (_how, isTheirsFirst, isDeleted) => {
  const u = unit("an episode"), dir = gateway.at(u.at);
  const pay = () => reserveSpend(dir, { root: gateway.at(), episode: u.ref, capability: "image.generate", provider: "one", estimate: { currency: "USD", micros: 10 } });
  /** Whatever the order of the file. */
  const spent = async () => { const { open, ...sums } = (await u.ask("person", "GET", "budget")).body; return { ...sums, open: open.map((one: { reserveId: string }) => one.reserveId).sort() }; };
  mkdirSync(gateway.at("lessons/.git"));
  await u.done("plan");
  await u.decide("plan", "reject");
  await pay();
  u.fill();
  const base = readFileSync(u.file);
  const { body: first } = await u.ask("person", "POST", "journal/aside", {});
  await pay();
  const other = readFileSync(u.file);
  writeFileSync(u.file, base);
  const { body } = await u.ask("person", "POST", "journal/aside", {});
  expect(body.inGit).toBe(true);
  await pay();
  const own = readFileSync(u.file);
  writeFileSync(`${u.file}.made`, isTheirsFirst ? unionOf(base, other, own) : unionOf(base, own, other));
  renameSync(`${u.file}.made`, u.file);
  if (isDeleted) for (const { aside } of [first, body]) rmSync(gateway.at(u.at, aside.file));
  await again();
  const before = await spent();
  for (const who of ["agent", "person"] as const) {
    const { body: said } = await u.ask(who, "GET", "status");
    expect(said).toMatchObject({ ok: false, error: { code: "JOURNAL_MERGED", message: expect.stringMatching(/two copies of the channel were merged.*"A journal that two copies were merged in", in docs\/running.md/) } });
  }
  const merged = readFileSync(u.file);
  for (const body of [{ dryRun: true }, {}]) {
    const refused = await u.ask("person", "POST", "journal/aside", body);
    expect([refused.status, refused.body.error, validateJournalAnswer("JournalRefusal", refused.body)]).toEqual([409, "JOURNAL_MERGED", []]);
  }
  expect((await u.ask("agent", "POST", "journal/aside", {})).status).toBe(403);
  expect(readFileSync(u.file).equals(merged)).toBe(true);
  // What docs/running.md has a person do: one copy's journal, and what the other one spent.
  const has = new Set(own.toString("utf-8").split("\n"));
  writeFileSync(u.file, `${own.toString("utf-8")}${other.toString("utf-8").split("\n").filter((line) => line.includes('"type":"spend-') && !has.has(line)).map((line) => `${line}\n`).join("")}`);
  await again();
  expect(await spent()).toEqual(before);
  expect((await u.stages("agent")).find(({ stageId }) => stageId === "plan")!.state).toBe("awaiting_review");
  await u.done("plan");
  await u.decide("plan", "approve");
  await u.done("media");
});

it("a unit that is one journal's is never held for a merge: after its kept journal is deleted, with lines from a clock that was behind, and with what another copy paid put at its end by hand", LONG, async () => {
  const u = unit("a shot"), dir = gateway.at(u.at);
  await u.done("plan");
  u.fill();
  const length = statSync(u.file).size;
  await reserveSpend(dir, { root: gateway.at(), episode: u.ref, capability: "image.generate", provider: "one", estimate: { currency: "USD", micros: 10 } });
  const theirs = readFileSync(u.file).subarray(length);
  writeFileSync(u.file, readFileSync(u.file).subarray(0, length));
  const { body } = await u.ask("person", "POST", "journal/aside", {});
  appendFileSync(u.file, theirs);
  appendFileSync(u.file, `${JSON.stringify({ ...buildJournalEvent({ type: "approval-requested", actor: "pi", episode: u.ref, data: { stageId: "plan" } }), id: `evt_0${"1".repeat(25)}` })}\n`);
  rmSync(gateway.at(u.at, body.aside.file));
  for (let round = 0; round < 2; round += 1) {
    await u.decide("plan", round === 0 ? "reject" : "approve");
    if (round === 0) await u.done("plan");
    await again();
  }
  await u.done("media");
  expect((await u.ask("person", "POST", "journal/aside", {})).body.error).toBe("JOURNAL_HAS_ROOM");
});

it("a kept journal with a line that has no end is not read to its end, and says so", LONG, async () => {
  const u = unit("a shot");
  u.fill();
  const { body } = await u.ask("person", "POST", "journal/aside", {});
  const at = gateway.at(u.at, body.aside.file);
  for (const [bytes, why] of [[200 * MiB, /a line of more than \d+ bytes/], [2 ** 30 + 1, /read up to 1073741824/]] as const) {
    truncateSync(at, 0);
    truncateSync(at, bytes);
    expect(await u.ask("person", "GET", `journal?aside=${encodeURIComponent(body.aside.file)}`)).toMatchObject({ status: 500, body: { error: "JOURNAL_UNREADABLE", message: expect.stringMatching(why) } });
  }
});
