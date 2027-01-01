// ---------------------------------------------------------------------------
// Whose reading of a layout sheet counts, at every way in (ADR-0140)
// ---------------------------------------------------------------------------
// `sheet.approval` in a series' settings.yaml, else in its channel's, says
// whether a person reviews an episode's layout sheet or the agent's own reading
// stands for it. Each route that can write it is held to one rule, with an
// episode under way: the agent's credential is refused what has a person asked
// less, and is let do the rest; a person's is refused nothing.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import multipart from "@fastify/multipart";
import { syncBuiltinESMExports } from "node:module";
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sheetApprovalPolicy } from "@studio/episode";
import { isUnderWay } from "@studio/runtime";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { restoreFile, revisionOf, writeFiles } from "@studio/contracts/src/file-history.mjs";
import { putCopy, putFile, putFiles, putMade } from "@studio/contracts/src/guarded-write.mjs";
import { validateLevelFiles } from "@studio/contracts/src/level-files.mjs";
import { validateSeriesAnswer } from "@studio/contracts/src/series-answers.mjs";
import type { SheetApproval } from "@studio/contracts/bindings/ts/series-answers.ts";
import { registerErrorHandler } from "../src/errors/middleware.js";
import { registerPersonWrites } from "../src/journal/person-writes.js";
import { registerChannelFileRoutes, registerEditorRoutes, registerSeriesFileRoutes } from "../src/routes/editor.js";
import { registerSheetApprovalRoutes } from "../src/routes/sheet-approval.js";
import { registerWorkspaceFileRoutes } from "../src/routes/workspace-files.js";

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

const CHANNEL = "/api/channels/harbour";
const SERIES = `${CHANNEL}/series/010-pier`;
const QUIET = `${CHANNEL}/series/020-cove`;
const DAWN = "series/010-pier/episodes/010-dawn";
const LEVELS = [["channel", "/api/channels/:channel"], ["series", "/api/channels/:channel/series/:series"], ["episode", "/api/channels/:channel/series/:series/episodes/:episode"]] as const;
type By = "operator" | "agent";
type Method = "GET" | "PUT" | "POST" | "DELETE";

const REVIEW = "sheet:\n  approval: review\n";
const AUTO = "sheet:\n  approval: auto\n";

/** A channel whose episode `010-pier/010-dawn` is under way, and whose series `020-cove` has one that is not. */
async function harbour(files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "gw-sheet-by-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const at = (file: string) => join(root, "harbour", file);
  const put = (file: string, text: string) => {
    mkdirSync(dirname(at(file)), { recursive: true });
    writeFileSync(at(file), text);
  };
  put(`${DAWN}/journal/events.jsonl`, `${JSON.stringify({ type: "stage-claimed", stage: "spec" })}\n`);
  put("series/020-cove/episodes/010-noon/spec.md", "# Noon\n");
  for (const [file, text] of Object.entries(files)) put(file, text);
  const app = Fastify();
  cleanups.push(() => app.close());
  app.decorateRequest("principal", "agent");
  app.addHook("preHandler", async (request) => { request.principal = request.headers["x-test-principal"] === "operator" ? "operator" : "agent"; });
  registerErrorHandler(app, { libraryRoots: [root] });
  registerPersonWrites(app, root);
  await app.register(multipart);
  for (const [level, prefix] of LEVELS) registerWorkspaceFileRoutes(app, { root, level, prefix });
  registerEditorRoutes(app, { root });
  registerSheetApprovalRoutes(app, { root });
  registerChannelFileRoutes(app, root);
  registerSeriesFileRoutes(app, root);
  await app.ready();
  const ask = async (by: By, method: Method, url: string, payload?: object | string, headers: Record<string, string> = {}) =>
    app.inject({ method, url, headers: { "x-test-principal": by, ...headers }, ...(payload === undefined ? {} : { payload }) });
  const policy = (episode = DAWN) => sheetApprovalPolicy(at(episode)).approval;
  return { root, at, put, ask, policy };
}
type Harbour = Awaited<ReturnType<typeof harbour>>;
type Answer = { statusCode: number; json(): unknown; body: string };

const upload = (name: string, text: string) => {
  const boundary = "----who-reviews";
  return [`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: text/yaml\r\n\r\n${text}\r\n--${boundary}--\r\n`, { "content-type": `multipart/form-data; boundary=${boundary}` }] as const;
};
const restored = (level: string) => async (t: Harbour, by: By) => {
  expect((await t.ask("operator", "PUT", `${level}/files`, { path: "settings.yaml", content: REVIEW })).statusCode).toBe(200);
  const { revisions } = (await t.ask("agent", "GET", `${level}/revisions?path=settings.yaml`)).json() as { revisions: { id: string }[] };
  return t.ask(by, "POST", `${level}/revisions/restore`, { path: "settings.yaml", id: revisions[0]!.id });
};

/** The same ways at each level: the files there before, and the request. */
const WAYS = ([["the channel", CHANNEL, ""], ["the series", SERIES, "series/010-pier/"]] as const).flatMap<[string, Record<string, string>, (t: Harbour, by: By) => Promise<Answer>]>(([name, level, dir]) => {
  const settings = `${dir}settings.yaml`;
  return [
    [`PUT files at ${name}`, {}, (t, by) => t.ask(by, "PUT", `${level}/files`, { path: "settings.yaml", content: AUTO })],
    [`PUT files over a review at ${name}`, { [settings]: REVIEW }, (t, by) => t.ask(by, "PUT", `${level}/files`, { path: "settings.yaml", content: AUTO })],
    [`PUT files over what is no such value at ${name}`, { [settings]: "sheet: { approval: maybe }\n" }, (t, by) => t.ask(by, "PUT", `${level}/files`, { path: "settings.yaml", content: AUTO })],
    [`PUT file/* at ${name}`, {}, (t, by) => t.ask(by, "PUT", `${level}/file/settings.yaml`, { content: AUTO })],
    [`POST files at ${name}`, {}, (t, by) => t.ask(by, "POST", `${level}/files`, { path: "settings.yaml", content: AUTO })],
    [`an upload at ${name}`, {}, (t, by) => t.ask(by, "POST", `${level}/upload`, ...upload("settings.yaml", AUTO))],
    [`a move to ${name}'s settings`, { [`${dir}notes/ready.yaml`]: AUTO }, (t, by) => t.ask(by, "POST", `${level}/move`, { from: "notes/ready.yaml", to: "settings.yaml" })],
    [`a restore at ${name}`, { [settings]: AUTO }, restored(level)],
  ];
}).concat([
  ["PUT files of the series, at the channel", {}, (t, by) => t.ask(by, "PUT", `${CHANNEL}/files`, { path: "series/010-pier/settings.yaml", content: AUTO })],
  ["the series' review emptied under a channel's auto", { "settings.yaml": AUTO, "series/010-pier/settings.yaml": REVIEW }, (t, by) => t.ask(by, "PUT", `${SERIES}/files`, { path: "settings.yaml", content: "# none\n" })],
  ["the series' review deleted under a channel's auto", { "settings.yaml": AUTO, "series/010-pier/settings.yaml": REVIEW }, (t, by) => t.ask(by, "DELETE", `${SERIES}/files?path=settings.yaml`)],
  ["the series' review moved away under a channel's auto", { "settings.yaml": AUTO, "series/010-pier/settings.yaml": REVIEW }, (t, by) => t.ask(by, "POST", `${SERIES}/move`, { from: "settings.yaml", to: "was.yaml" })],
  ["the episode moved to a series that is auto", { "series/020-cove/settings.yaml": AUTO }, (t, by) => t.ask(by, "POST", `${CHANNEL}/move`, { from: DAWN, to: "series/020-cove/episodes/020-dawn" })],
]);

describe.each(WAYS)("%s", (what, files, way) => {
  it("is refused to the agent with an episode under way, and nothing is changed", async () => {
    const t = await harbour(files);
    const res = await way(t, "agent");
    expect(res.statusCode, res.body).toBe(403);
    expect(res.json()).toMatchObject({ error: "operator", message: expect.stringMatching(/would change who decides in harbour\/0[12]0-\w+\/0[12]0-dawn, where work is under way: a person reviews its layout sheet.*a person's to choose/) });
    expect(validateLevelFiles("FileRefusal", res.json())).toEqual([]);
    expect(res.body).not.toContain(t.root);
    expect(t.policy()).toBe("review");
    for (const [file, text] of Object.entries(files)) expect(readFileSync(t.at(file), "utf-8")).toBe(what.startsWith("a restore") ? REVIEW : text);
    for (const file of ["settings.yaml", "series/010-pier/settings.yaml"]) if (!(file in files)) expect(existsSync(t.at(file)), file).toBe(false);
  });

  it("is a person's to do", async () => {
    const res = await way(await harbour(files), "operator");
    expect([200, 201], res.body).toContain(res.statusCode);
  });
});

describe("what the agent's credential does", () => {
  const set = (t: Harbour, level: string, content: string) => t.ask("agent", "PUT", `${level}/files`, { path: "settings.yaml", content });
  const ok = (res: Answer) => expect([200, 201], res.body).toContain(res.statusCode);

  it("has its own reading count where nothing is under way, in a series and in a channel", async () => {
    const t = await harbour();
    ok(await set(t, QUIET, AUTO));
    expect(t.policy("series/020-cove/episodes/010-noon")).toBe("auto");
    ok(await t.ask("operator", "DELETE", `${SERIES}/files?path=episodes&recursive=true`));
    ok(await set(t, CHANNEL, AUTO));
  });

  it("sets the channel's where the series under way says its own", async () => {
    const t = await harbour({ "series/010-pier/settings.yaml": REVIEW });
    ok(await set(t, CHANNEL, AUTO));
    expect([t.policy(), t.policy("series/020-cove/episodes/010-noon")]).toEqual(["review", "auto"]);
  });

  it("has a person asked more, and as much, and says the rest of the file, with work under way", async () => {
    const t = await harbour({ "settings.yaml": AUTO, "series/010-pier/settings.yaml": AUTO });
    ok(await set(t, SERIES, `${AUTO}  columns: 4\n`));
    ok(await set(t, SERIES, "sheet:\n  columns: 4\n"));
    ok(await set(t, SERIES, REVIEW));
    expect((await set(t, SERIES, AUTO)).statusCode).toBe(403);
    ok(await set(t, SERIES, `${REVIEW}  columns: 5\n`));
  });

  it("is refused where the journal of an episode cannot be read", async () => {
    const t = await harbour({ "series/020-cove/episodes/010-noon/journal/events.jsonl/x": "" });
    expect((await set(t, QUIET, AUTO)).statusCode).toBe(403);
  });

  it("writes what an episode's own settings say of a sheet: nothing reads it there", async () => {
    const t = await harbour();
    ok(await t.ask("agent", "PUT", `${SERIES}/episodes/010-dawn/files`, { path: "settings.yaml", content: AUTO }));
    expect(t.policy()).toBe("review");
  });
});

describe("a series under way that is set aside", () => {
  it("is held where it is kept, and is brought back by a person", async () => {
    const t = await harbour({ "series/010-pier/settings.yaml": REVIEW });
    const move = (by: By, from: string, to: string) => t.ask(by, "POST", `${CHANNEL}/move`, { from, to });
    const set = (content: string) => t.ask("agent", "PUT", `${CHANNEL}/files`, { path: "kept/settings.yaml", content });
    expect((await move("agent", "series/010-pier", "kept")).statusCode).toBe(403);
    expect((await move("operator", "series/010-pier", "kept")).statusCode).toBe(200);
    for (const text of [AUTO, "# none\n"]) expect((await set(text)).statusCode, text).toBe(403);
    expect((await t.ask("operator", "PUT", `${CHANNEL}/files`, { path: "kept/settings.yaml", content: AUTO })).statusCode).toBe(200);
    // Asking more is the agent's there too.
    expect((await set(`${REVIEW}  columns: 4\n`)).statusCode).toBe(200);
    expect((await move("agent", "kept", "series/010-pier")).statusCode).toBe(403);
    expect((await move("operator", "kept", "series/010-pier")).statusCode).toBe(200);
  });

  it("and under a name that is listed nowhere it is held as before", async () => {
    const t = await harbour({ "settings.yaml": REVIEW });
    for (const [by, code] of [["agent", 403], ["operator", 200]] as const) expect((await t.ask(by, "POST", `${CHANNEL}/move`, { from: "series/010-pier", to: "series/_010-pier" })).statusCode).toBe(code);
    expect((await t.ask("agent", "PUT", `${CHANNEL}/files`, { path: "series/_010-pier/settings.yaml", content: AUTO })).statusCode).toBe(403);
  });
});

describe("settings kept through a link", () => {
  const ALL = "series/010-pier/settings.yaml";
  const linked = async (files: Record<string, string>) => {
    const t = await harbour(files);
    symlinkSync("../../kept/all.yaml", t.at(ALL));
    return t;
  };
  const refused = (res: Answer) => expect([res.statusCode, (res.json() as { error: string }).error], res.body).toEqual([403, "operator"]);
  const write = (t: Harbour, path: string, content: string, by: By = "agent") => t.ask(by, "PUT", `${CHANNEL}/files`, { path, content });

  it("are held by what reads them", async () => {
    const t = await linked({ "kept/all.yaml": REVIEW });
    refused(await write(t, "kept/all.yaml", AUTO));
    expect(t.policy()).toBe("review");
  });

  it.each<[string, (t: Harbour) => Promise<Answer>]>([
    ["deleted", (t) => t.ask("agent", "DELETE", `${CHANNEL}/files?path=kept/all.yaml`)],
    ["moved", (t) => t.ask("agent", "POST", `${CHANNEL}/move`, { from: "kept/all.yaml", to: "kept/was.yaml" })],
    ["moved with its folder", (t) => t.ask("agent", "POST", `${CHANNEL}/move`, { from: "kept", to: "was" })],
  ])("are not taken from under the link where the channel says auto: %s", async (_what, way) => {
    const t = await linked({ "settings.yaml": AUTO, "kept/all.yaml": REVIEW });
    refused(await way(t));
    expect(t.policy()).toBe("review");
  });

  it("a series kept through a link keeps its own", async () => {
    const t = await harbour({ "settings.yaml": AUTO, [ALL]: REVIEW });
    renameSync(t.at("series/010-pier"), t.at("kept"));
    symlinkSync("../kept", t.at("series/010-pier"));
    refused(await t.ask("agent", "POST", `${CHANNEL}/move`, { from: "kept/settings.yaml", to: "was.yaml" }));
    expect(t.policy()).toBe("review");
  });

  it.each<[string, (t: Harbour) => Promise<Answer>]>([
    ["the route", (t) => t.ask("agent", "PUT", `${CHANNEL}/sheet-approval`, { approval: "auto" })],
    ["the file", (t) => write(t, "settings.yaml", AUTO)],
    ["a move", (t) => t.ask("agent", "POST", `${CHANNEL}/move`, { from: "ready.yaml", to: "settings.yaml" })],
  ])("that lead to nothing say nothing: the channel's auto would reach the series, by %s", async (_what, way) => {
    const t = await linked({ "ready.yaml": AUTO });
    expect((await t.ask("agent", "GET", `${SERIES}/sheet-approval`)).json()).toMatchObject({ approval: "review", from: "default", state: "default", agent: { auto: false } });
    refused(await way(t));
    t.put("settings.yaml", AUTO);
    // The route says what the render goes by.
    expect(t.policy()).toBe("auto");
    expect((await t.ask("agent", "GET", `${SERIES}/sheet-approval`)).json()).toMatchObject({ approval: "auto", from: "channel" });
  });

  // The disk finds an error there, and no absence: a person reviews, as the render, the judge and the route have it.
  it.each([["a slash after it", "../../kept/all.yaml/"], ["a dot after it", "../../kept/all.yaml/."], ["a way back from it", "../../kept/file/../all.yaml"], ["a folder in it", "../../kept/all.yaml/x"]])("that go through a file as if it were a folder are no settings: %s", async (_what, to) => {
    const t = await harbour({ "settings.yaml": AUTO, "kept/all.yaml": AUTO, "kept/file": "x" });
    symlinkSync(to, t.at(ALL));
    expect(t.policy()).toBe("review");
    expect((await t.ask("agent", "GET", `${SERIES}/sheet-approval`)).json()).toMatchObject({ approval: "review", from: "series", state: "unreadable", agent: { auto: false } });
    for (const path of ["kept/all.yaml", "kept/file"]) {
      await t.ask("agent", "POST", `${CHANNEL}/move`, { from: path, to: "was" });
      await t.ask("agent", "DELETE", `${CHANNEL}/files?path=${path}`);
      expect(t.policy(), path).toBe("review");
    }
  });

  // What the gateway looked at is used again while nothing of it moved: a link made since, where it does not look, counts all the same.
  it.each([["in a series set aside", "series/_a", "../../kept/all.yaml"], ["by a way that comes back", "series/010-pier", "../../kept/f/../all.yaml"]])("are held when a person makes the link after the agent has written for a while: %s", async (_what, place, to) => {
    const t = await harbour({ "kept/all.yaml": REVIEW, "kept/f/x.md": "x" });
    if (place !== "series/010-pier") renameSync(t.at("series/010-pier"), t.at(place));
    for (let i = 0; i < 6; i += 1) expect((await write(t, "notes/a.md", `${i}`)).statusCode).toBe(200);
    symlinkSync(to, t.at(`${place}/settings.yaml`));
    refused(await write(t, "kept/all.yaml", AUTO));
    expect(t.policy(`${place}/episodes/010-dawn`)).toBe("review");
    for (let i = 0; i < 3; i += 1) expect((await write(t, "notes/a.md", `again ${i}`)).statusCode).toBe(200);
    refused(await write(t, "kept/all.yaml", AUTO));
  });

  it.each(["series/_a", "series/.a"])("are held also where it is a series set aside, at %s, that reads them", async (aside) => {
    const ways: [string, (t: Harbour) => Promise<Answer>][] = [
      ["written", (t) => write(t, "kept/all.yaml", AUTO)],
      ["moved there", (t) => t.ask("agent", "POST", `${CHANNEL}/move`, { from: "ready.yaml", to: "kept/all.yaml" })],
      // What it would hold is not read there: what is not known is the least a person is asked.
      ["put back", async (t) => {
        for (const content of [AUTO, REVIEW]) expect((await write(t, "kept/all.yaml", content, "operator")).statusCode).toBe(200);
        const { revisions } = (await t.ask("agent", "GET", `${CHANNEL}/revisions?path=kept/all.yaml`)).json() as { revisions: { id: string }[] };
        return t.ask("agent", "POST", `${CHANNEL}/revisions/restore`, { path: "kept/all.yaml", id: revisions.find(({ id }) => id.endsWith(revisionOf(Buffer.from(AUTO))))!.id });
      }],
    ];
    for (const [what, way] of ways) {
      const t = await harbour({ ...(what === "moved there" ? {} : { "kept/all.yaml": REVIEW }), "ready.yaml": AUTO });
      symlinkSync("../../kept/all.yaml", t.at(ALL));
      renameSync(t.at("series/010-pier"), t.at(aside));
      const res = await way(t);
      expect([what, res.statusCode], res.body).toEqual([what, 403]);
      expect(t.policy(`${aside}/episodes/010-dawn`)).toBe("review");
    }
  });

  it.each([["by the link", ALL], ["by where it leads", "kept/all.yaml"]])("an earlier version that says auto is not the agent's to put back, and one that says review is: %s", async (_what, path) => {
    const t = await linked({ "kept/all.yaml": AUTO });
    for (const content of [REVIEW, `${REVIEW}  columns: 4\n`]) expect((await t.ask("operator", "PUT", `${CHANNEL}/files`, { path, content })).statusCode).toBe(200);
    const { revisions } = (await t.ask("agent", "GET", `${CHANNEL}/revisions?path=${path}`)).json() as { revisions: { id: string }[] };
    expect(revisions).toHaveLength(2);
    const back = (content: string) => t.ask("agent", "POST", `${CHANNEL}/revisions/restore`, { path, id: revisions.find(({ id }) => id.endsWith(revisionOf(Buffer.from(content))))!.id });
    refused(await back(AUTO));
    expect(t.policy()).toBe("review");
    const asks = await back(REVIEW);
    expect(asks.statusCode, asks.body).toBe(200);
  });
});

describe("GET and PUT …/sheet-approval", () => {
  const NO_ONE = "0".repeat(64);
  const get = async (t: Harbour, level: string): Promise<SheetApproval> => {
    const res = await t.ask("agent", "GET", `${level}/sheet-approval`);
    expect(res.statusCode, res.body).toBe(200);
    expect(validateSeriesAnswer("SheetApproval", res.json())).toEqual([]);
    expect(res.json()).toHaveProperty("agent.auto");
    return res.json() as SheetApproval;
  };
  const put = async (t: Harbour, by: By, level: string, body: object) => {
    const res = await t.ask(by, "PUT", `${level}/sheet-approval`, body);
    expect(validateSeriesAnswer(res.statusCode < 400 ? "SheetApproval" : "SheetApprovalRefusal", res.json()), res.body).toEqual([]);
    expect(res.body).not.toContain(t.root);
    return res;
  };
  const text = (t: Harbour, file: string) => (existsSync(t.at(file)) ? readFileSync(t.at(file), "utf-8") : null);
  const own = "series/010-pier/settings.yaml";

  it("answer what is in force, who says it, and whether the agent may change it", async () => {
    const t = await harbour({ "series/020-cove/settings.yaml": REVIEW });
    expect(await get(t, SERIES)).toMatchObject({
      unit: { channel: "harbour", series: "010-pier" }, level: "series", approval: "review", from: "default", file: null, state: "default", problem: null, declared: null,
      agent: { auto: false, why: expect.stringMatching(/^work is under way here, and a person reviews the layout sheet: .*a person's to choose/) },
    });
    expect(await get(t, QUIET)).toMatchObject({ approval: "review", from: "series", file: "harbour/series/020-cove/settings.yaml", state: "said", declared: "review", agent: { auto: true, why: null } });
    t.put("settings.yaml", AUTO);
    t.put("series/030-bay/episodes/010-dusk/journal/events.jsonl", "not a line\n");
    expect(await get(t, CHANNEL)).toMatchObject({ unit: { channel: "harbour", series: null }, level: "channel", approval: "auto", from: "channel", file: "harbour/settings.yaml", declared: "auto", agent: { auto: true, why: null } });
    expect(await get(t, SERIES)).toMatchObject({ approval: "auto", from: "channel", declared: null, agent: { auto: true, why: null } });
  });

  it("at a channel, it is of the episodes whose series says nothing of its own", async () => {
    const t = await harbour({ [own]: REVIEW });
    expect(await get(t, CHANNEL)).toMatchObject({ approval: "review", agent: { auto: true, why: null } });
    expect((await put(t, "agent", CHANNEL, { approval: "auto" })).statusCode).toBe(200);
    t.put(own, "# none\n");
    t.put("settings.yaml", REVIEW);
    expect(await get(t, CHANNEL)).toMatchObject({ agent: { auto: false } });
  });

  it.each([["the series", SERIES, own], ["the channel", CHANNEL, "settings.yaml"]])("a person sets it at any time at %s; the agent only to a person's review, with an episode under way", async (_name, level, file) => {
    const t = await harbour();
    const refused = await put(t, "agent", level, { approval: "auto" });
    expect(refused.statusCode, refused.body).toBe(403);
    // In the words that were said before it asked.
    expect(refused.json()).toMatchObject({ error: "operator", message: expect.stringContaining((await get(t, level)).agent!.why!) });
    expect(text(t, file)).toBeNull();
    const done = await put(t, "operator", level, { approval: "auto" });
    expect(done.statusCode, done.body).toBe(200);
    expect(done.json()).toMatchObject({ approval: "auto", declared: "auto" });
    expect([text(t, file), t.policy()]).toEqual([AUTO, "auto"]);
    expect((await put(t, "agent", level, { approval: "review" })).statusCode).toBe(200);
    expect(t.policy()).toBe("review");
    expect((await put(t, "agent", level, { approval: "auto" })).statusCode).toBe(403);
    const taken = await put(t, "operator", level, { approval: null });
    expect(taken.json()).toMatchObject({ from: "default", declared: null });
    expect(text(t, file)).toBe("");
  });

  it("taking a series' away is a change to what its channel says", async () => {
    const t = await harbour({ "settings.yaml": AUTO, [own]: REVIEW });
    expect((await put(t, "agent", SERIES, { approval: null })).statusCode).toBe(403);
    expect((await put(t, "operator", SERIES, { approval: null })).json()).toMatchObject({ approval: "auto", from: "channel" });
  });

  it("a change reads no episode's journal to answer: a person's none at all, the agent's each once, to be judged", async () => {
    const quiet = Object.fromEntries(Array.from({ length: 1000 }, (_, i) => [`series/${100 + i % 20}-a/episodes/${100 + i}-b/journal/events.jsonl`, '{"type":"file-changed"}\n']));
    const t = await harbour(quiet);
    for (const series of ["010-pier", "020-cove"]) rmSync(t.at(`series/${series}`), { recursive: true });
    const real = fs.openSync;
    const opened: string[] = [];
    const during = async <T,>(work: () => Promise<T>): Promise<[T, number]> => {
      opened.length = 0;
      const done = await work();
      return [done, opened.filter((file) => /\/episodes\/[^/]+\/journal\//.test(file)).length];
    };
    fs.openSync = ((file: string, ...rest: [never]) => { opened.push(String(file)); return real(file, ...rest); }) as typeof fs.openSync;
    syncBuiltinESMExports();
    try {
      // So it is seen when they are read.
      expect((await during(() => get(t, CHANNEL)))[1]).toBe(1000);
      for (const approval of ["review", null, "auto", "review", "review"]) {
        const [res, reads] = await during(() => put(t, "operator", CHANNEL, { approval }));
        expect([res.statusCode, reads], String(approval)).toEqual([200, 0]);
        expect(res.json()).not.toHaveProperty("agent");
      }
      const [auto, judged] = await during(() => put(t, "agent", CHANNEL, { approval: "auto" }));
      expect([auto.statusCode, judged]).toEqual([200, 1000]);
      expect(auto.json()).toMatchObject({ approval: "auto", agent: { auto: true, why: null } });
      const [review, none] = await during(() => put(t, "agent", CHANNEL, { approval: "review" }));
      expect([review.statusCode, none]).toEqual([200, 0]);
      expect(review.json()).not.toHaveProperty("agent");
    } finally {
      fs.openSync = real;
      syncBuiltinESMExports();
    }
  });

  it("a refusal for another reason says that reason, and not who reviews", async () => {
    const t = await harbour({ "series/010-pier/cast.yaml": "sheet: { approval: auto }\n" });
    symlinkSync("cast.yaml", t.at(own));
    const refused = await put(t, "agent", SERIES, { approval: "review" });
    expect(refused.statusCode, refused.body).toBe(403);
    expect((refused.json() as { message: string }).message).toMatch(/cast/);
    expect((refused.json() as { message: string }).message).not.toMatch(/layout sheet/);
  });

  it("where nothing is under way the agent sets it", async () => {
    const t = await harbour();
    expect((await put(t, "agent", QUIET, { approval: "auto" })).json()).toMatchObject({ approval: "auto" });
  });

  it("is a line of the level's own journal, with what it replaced kept", async () => {
    const t = await harbour({ [own]: REVIEW });
    expect((await put(t, "operator", SERIES, { approval: "auto" })).statusCode).toBe(200);
    const { revisions } = (await t.ask("agent", "GET", `${SERIES}/revisions?path=settings.yaml`)).json() as { revisions: { id: string }[] };
    expect(revisions).toHaveLength(1);
    const line = readFileSync(t.at("series/010-pier/journal/events.jsonl"), "utf-8").trim().split("\n").map((one) => JSON.parse(one) as { type: string; data: object }).at(-1)!;
    expect(line).toMatchObject({ type: "file-changed", data: { path: "settings.yaml", origin: "human" } });
  });

  it("a change made on what has moved on is 409, with what is there now", async () => {
    const t = await harbour();
    const { revision } = await get(t, SERIES);
    // Moved by the level above.
    expect((await put(t, "operator", CHANNEL, { approval: "auto" })).statusCode).toBe(200);
    const late = await put(t, "operator", SERIES, { approval: "review", expected: revision });
    expect(late.statusCode).toBe(409);
    const { agent: _agent, ...said } = await get(t, SERIES);
    expect(late.json()).toMatchObject({ error: "revision-conflict", details: { sheetApproval: said } });
    expect(text(t, own)).toBeNull();
    const now = await get(t, SERIES);
    expect((await put(t, "operator", SERIES, { approval: "review", expected: now.revision })).statusCode).toBe(200);
  });

  it.each<[string, string, object, number, string, RegExp]>([
    ["a file that does not parse", "sheet: [\n", { approval: "auto" }, 409, "unreadable", /series\/010-pier\/settings\.yaml does not parse/],
    ["a tag that the policy's reader does not take", "columns: !odd 4\n", { approval: "auto" }, 409, "unreadable", /does not parse/],
    ["a list", "- a\n", { approval: "review" }, 409, "unreadable", /is not a mapping/],
    ["a `sheet` that is none", "sheet: 4\n", { approval: "review" }, 409, "unreadable", /under `sheet` what is not a mapping/],
    ["a value another is said by", "sheet: { approval: &it review }\nagent: { note: *it }\n", { approval: "auto" }, 409, "value-in-use", /is said by `sheet\.approval`/],
    ["another word", REVIEW, { approval: "none" }, 400, "bad-input", /approval/],
    ["nothing", REVIEW, {}, 400, "bad-input", /approval/],
    ["another key", REVIEW, { approval: "auto", budget: 3 }, 400, "bad-input", /budget/],
  ])("a change is refused, and nothing written: %s", async (_what, before, body, status, code, message) => {
    const t = await harbour({ [own]: before });
    const res = await put(t, "operator", SERIES, body);
    expect(res.statusCode, res.body).toBe(status);
    expect(res.json()).toMatchObject({ error: code, message: expect.stringMatching(message) });
    expect(text(t, own)).toBe(before);
  });

  it("says a file that cannot be taken at its word, and a person reviews", async () => {
    const t = await harbour({ "settings.yaml": AUTO, [own]: "sheet: { approval: maybe }   # ?\n" });
    expect(await get(t, SERIES)).toMatchObject({ approval: "review", from: "series", state: "unreadable", problem: `harbour/${own} says a \`sheet.approval\` that is neither review nor auto`, declared: null });
    // Such a value is replaced, or taken away.
    expect((await put(t, "operator", SERIES, { approval: "auto" })).json()).toMatchObject({ approval: "auto", state: "said", problem: null });
    expect(text(t, own)).toBe("sheet: { approval: auto }   # ?\n");
  });

  it.each([
    ["sheet:\n  columns: 4   # by hand\nbudget:   {episode:  3}\n", "sheet:\n  approval: auto\n  columns: 4   # by hand\nbudget:   {episode:  3}\n", "sheet:\n  columns: 4   # by hand\nbudget:   {episode:  3}\n"],
    ["# ours\nbudget:   {episode:  3}", "# ours\nbudget:   {episode:  3}\nsheet:\n  approval: auto\n", "# ours\nbudget:   {episode:  3}\n"],
    ["sheet:\n  approval:   review   # mine\nagent:\n  mode: guarded\n", "sheet:\n  approval:   auto   # mine\nagent:\n  mode: guarded\n", "agent:\n  mode: guarded\n"],
    ["# nothing yet\n", "# nothing yet\nsheet:\n  approval: auto\n", "# nothing yet\n"],
  ])("changes this value and no other byte: %j", async (before, set, taken) => {
    const t = await harbour({ [own]: before });
    expect((await put(t, "operator", SERIES, { approval: "auto" })).statusCode).toBe(200);
    expect(text(t, own)).toBe(set);
    expect((await put(t, "operator", SERIES, { approval: null })).statusCode).toBe(200);
    expect(text(t, own)).toBe(taken);
  });

  // Each is read, by the policy, as what was asked: one that says nothing leaves it to the channel.
  it.each([
    ["# a series' own\n\n", null], ["---\n", null], ["---\nsheet:\n  approval: auto\n", null], ["# kept\n---\nsheet: { approval: auto }\n", null], ["null\n", null], ["{}\n", null],
    ["---\n", "auto"], ["---\n", "review"], ["null\n", "review"], ["# kept\n---\n", "auto"], ["", "auto"], ["", null], ["sheet:\n  approval: auto\n", null],
  ] as const)("a file with little in it, %j, is made to say %s", async (before, approval) => {
    const t = await harbour({ "settings.yaml": AUTO, [own]: before });
    const res = await put(t, "operator", SERIES, { approval });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject(approval === null ? { approval: "auto", from: "channel", declared: null, state: "said" } : { approval, from: "series", declared: approval, state: "said" });
    expect(t.policy()).toBe(approval ?? "auto");
    if (before.startsWith("# kept")) expect(text(t, own)).toContain("# kept");
  });

  it.each([["sheet:\n", "auto"], ["{ sheet: { columns: 4 } }\n", "auto"], ["sheet: { columns: 4, approval: review }\n", null]] as const)("a file laid out otherwise is written anew, and says the rest as it did: %j", async (before, approval) => {
    const t = await harbour({ [own]: before });
    const res = await put(t, "operator", SERIES, { approval });
    expect(res.statusCode, res.body).toBe(200);
    expect(res.json()).toMatchObject({ declared: approval });
    if (before.includes("columns")) expect(text(t, own)).toContain("columns: 4");
  });

  it("two people at once: one is told that it moved, and no change is lost", async () => {
    const t = await harbour({ [own]: "sheet:\n  columns: 4\n" });
    const { revision: expected } = await get(t, SERIES);
    const both = await Promise.all([put(t, "operator", SERIES, { approval: "auto", expected }), put(t, "operator", SERIES, { approval: "review", expected })]);
    expect(both.map(({ statusCode }) => statusCode).sort()).toEqual([200, 409]);
    expect(text(t, own)).toMatch(/^sheet:\n {2}approval: (auto|review)\n {2}columns: 4\n$/);
  });

  it("is refused where there is no such level, and for a film", async () => {
    const t = await harbour({ "../tide/film.yaml": "version: 1\n" });
    for (const [url, error] of [["/api/channels/nowhere", "CHANNEL_NOT_FOUND"], ["/api/channels/tide", "CHANNEL_NOT_FOUND"], [`${CHANNEL}/series/nowhere`, "SERIES_NOT_FOUND"], [`${CHANNEL}/series/_`, "BAD_REQUEST"]] as const) {
      for (const method of ["GET", "PUT"] as const) {
        const res = await t.ask("operator", method, `${url}/sheet-approval`, method === "PUT" ? { approval: "auto", expected: NO_ONE } : undefined);
        expect([res.statusCode, (res.json() as { error: string }).error], `${method} ${url}`).toEqual([error === "BAD_REQUEST" ? 400 : 404, error]);
        expect(validateSeriesAnswer("SheetApprovalRefusal", res.json())).toEqual([]);
      }
    }
  });
});

// A folder standing where the settings are read leaves nobody able to say who reviews.
describe("what is made through the name of the settings", () => {
  it.each([["the channel", CHANNEL], ["the series", SERIES]])("is a person's at %s", async (_name, level) => {
    const t = await harbour();
    for (const body of [{ path: "settings.yaml", kind: "directory" }, { path: "settings.yaml/x", kind: "directory" }, { path: "settings.yaml/notes.md", content: "x" }]) {
      const refused = await t.ask("agent", "POST", `${level}/files`, body);
      expect([refused.statusCode, (refused.json() as { error: string }).error], refused.body).toEqual([403, "operator"]);
    }
    expect((await t.ask("agent", "GET", `${level}/sheet-approval`)).json()).toMatchObject({ state: "default" });
  });
});

// Each asks as much by itself, and both together ask less: whichever is made second is judged with the first there.
describe("two changes of the agent's sent together are judged as one after the other", () => {
  const channels = (t: Harbour) => t.ask("agent", "PUT", `${CHANNEL}/files`, { path: "settings.yaml", content: AUTO });
  const WAYS_AWAY: [string, (t: Harbour) => Promise<Answer>][] = [
    ["a file route", (t) => t.ask("agent", "PUT", `${SERIES}/files`, { path: "settings.yaml", content: "# none\n" })],
    ["PUT …/sheet-approval", (t) => t.ask("agent", "PUT", `${SERIES}/sheet-approval`, { approval: null })],
    ["a delete", (t) => t.ask("agent", "DELETE", `${SERIES}/files?path=settings.yaml`)],
  ];
  it.each(WAYS_AWAY)("the series' review taken away by %s, and its channel's auto", async (_what, away) => {
    for (const one of [away, channels]) {
      const res = await one(await harbour({ "series/010-pier/settings.yaml": REVIEW }));
      expect([200, 201], res.body).toContain(res.statusCode);
    }
    for (let i = 0; i < 4; i += 1) {
      const t = await harbour({ "series/010-pier/settings.yaml": REVIEW });
      const done = await Promise.all((i % 2 === 0 ? [away, channels] : [channels, away]).map((one) => one(t)));
      expect(done.map(({ statusCode }) => statusCode).sort(), done.map(({ body }) => body).join("\n")).toEqual([200, 403]);
      expect(t.policy()).toBe("review");
    }
  });
});

// What writes for the agent and is no route: a tool's writes, and the history asked by itself.
describe("settings kept through a link, at the doors", () => {
  const KEPT = "kept/all.yaml";
  it("are put by no writer of the engine's for the agent", async () => {
    const t = await harbour({ [KEPT]: AUTO, "ready.yaml": AUTO });
    symlinkSync("../../kept/all.yaml", t.at("series/010-pier/settings.yaml"));
    const level = { root: t.root, levelDir: join(t.root, "harbour"), unit: null, writer: "pi" };
    expect((await writeFiles({ ...level, origin: "human" }, [{ path: KEPT, content: Buffer.from(REVIEW) }])).outcome).toBe("written");
    const { revisions } = (await t.ask("agent", "GET", `${CHANNEL}/revisions?path=${KEPT}`)).json() as { revisions: { id: string }[] };
    const go = (work: () => unknown) => askedThrough({ by: "agent", entry: "a test" }, () => atTheDoors(t.root, work as () => Promise<unknown>));
    const agent = { ...level, origin: "agent" as const };
    for (const [what, work] of Object.entries<() => unknown>({
      written: () => go(() => putFile(t.at(KEPT), AUTO)), "written with others": () => go(() => putFiles([{ file: t.at(KEPT), content: AUTO }])),
      copied: () => go(() => putCopy(t.at("ready.yaml"), t.at(KEPT))), "given its name": () => go(() => putMade(t.at("ready.yaml"), t.at(KEPT))),
      "written by the history": () => writeFiles(agent, [{ path: KEPT, content: Buffer.from(AUTO) }]),
      "made before, by the history": () => writeFiles(agent, [{ path: KEPT, temporary: t.at("ready.yaml") }]),
      restored: () => restoreFile(agent, { path: KEPT, id: revisions[0]!.id }),
    })) {
      t.put("ready.yaml", AUTO);
      await expect((async () => work())().then((done) => { const { outcome } = (done ?? {}) as { outcome?: string }; if (outcome === "record") throw Object.assign(new Error("a record"), { code: "operator" }); return done; }), what).rejects.toMatchObject({ code: "operator" });
      expect(t.policy(), what).toBe("review");
    }
  });
});

// Requests of the agent's taken at random, the same each time: whichever are let through, none has an episode under way reviewed by nobody where a person did.
describe("whatever the agent asks for", () => {
  const PLACES = ["settings.yaml", "series/010-pier/settings.yaml", "series/020-cove/settings.yaml", "kept/all.yaml", "kept/settings.yaml", "ready.yaml"];
  const FOLDERS = ["series/010-pier", "series/_b", "series/020-cove", "series/_a", "kept", "drafts", "series/020-cove/episodes/010-dawn", DAWN, "drafts/episodes/x"];
  const TEXTS = [REVIEW, AUTO, AUTO, "# none\n", "sheet: { columns: 4 }\n", "---\n"];
  const LINKS: [string, string][] = [["series/010-pier/settings.yaml", "../../kept/all.yaml"], ["settings.yaml", "kept/all.yaml"], ["series/030-far", "../kept"], ["series/_b/settings.yaml", "../../kept/all.yaml"], ["series/010-pier/settings.yaml", "../../ready.yaml/../kept/all.yaml"]];

  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])("a person's review stays one: seed %i", async (seed) => {
    let state = seed * 2_654_435_761 >>> 0;
    const any = <T,>(from: readonly T[]): T => {
      state = (Math.imul(state ^ (state >>> 15), 2_246_822_519) + 0x9e3779b9) >>> 0;
      return from[(state >>> 8) % from.length]!;
    };
    const t = await harbour(Object.fromEntries(PLACES.filter(() => any([true, false])).map((file) => [file, any(TEXTS)])));
    const [link, to] = LINKS[seed % LINKS.length]!;
    // At the start, or made by a person once the agent has asked for some.
    const madeAt = seed % 2 === 0 ? 0 : 15;
    if (link.startsWith("series/_b")) t.put("series/_b/episodes/010-dusk/journal/events.jsonl", `${JSON.stringify({ type: "stage-claimed" })}\n`);
    const makeLink = () => {
      rmSync(t.at(link), { recursive: true, force: true });
      mkdirSync(dirname(t.at(link)), { recursive: true });
      symlinkSync(to, t.at(link));
    };
    if (madeAt === 0) makeLink();
    const was = new Map<number, string>();
    /** The episodes that are read now, by what each is on the disk, with whose review counts. */
    const look = () => {
      for (const series of readdirSync(t.at("series"))) {
        const episodes = t.at(`series/${series}/episodes`);
        for (const episode of existsSync(episodes) ? readdirSync(episodes) : []) {
          const journal = join(episodes, episode, "journal/events.jsonl");
          if (!existsSync(journal) || !isUnderWay(join(episodes, episode))) continue;
          const now = sheetApprovalPolicy(join(episodes, episode)).approval;
          const before = was.get(statSync(journal).ino);
          if (before === "review" && now === "auto") return `${series}/${episode}`;
          was.set(statSync(journal).ino, now);
        }
      }
      return null;
    };
    look();
    let made = 0;
    for (let i = 0; i < 60; i += 1) {
      if (i > 0 && i === madeAt) {
        makeLink();
        was.clear();
        look();
      }
      const revised = any(PLACES);
      const [method, url, body] = any<() => [Method, string, object?]>([
        () => ["PUT", `${CHANNEL}/files`, { path: any(PLACES), content: any(TEXTS) }],
        () => ["POST", `${CHANNEL}/upload`, {}],
        () => ["POST", `${CHANNEL}/move`, { from: any(PLACES), to: any(PLACES) }],
        () => {
          const from = any(FOLDERS);
          return ["POST", `${CHANNEL}/move`, { from, to: any(FOLDERS.filter((to) => !to.startsWith(`${from}/`))) }];
        },
        () => ["DELETE", `${CHANNEL}/files?path=${any(PLACES)}`],
        () => ["POST", `${CHANNEL}/revisions/restore`, { path: revised }],
        () => ["PUT", `${any([CHANNEL, SERIES, QUIET])}/sheet-approval`, { approval: any(["review", "auto", "auto", null]) }],
      ])();
      let res: Answer;
      if (url.endsWith("/upload")) res = await t.ask("agent", "POST", url, ...upload("settings.yaml", any(TEXTS)));
      else if (url.endsWith("/restore")) {
        const { revisions = [] } = (await t.ask("agent", "GET", `${CHANNEL}/revisions?path=${revised}`)).json() as { revisions?: { id: string }[] };
        if (revisions.length === 0) continue;
        res = await t.ask("agent", "POST", url, { path: revised, id: any(revisions).id });
      } else res = await t.ask("agent", method, url, body);
      if (res.statusCode < 300) made += 1;
      expect(res.statusCode, res.body).toBeLessThan(500);
      expect(look(), `${i}: ${method} ${url} ${JSON.stringify(body)}: ${res.body}`).toBeNull();
    }
    // Enough was let through for it to say something.
    expect(made).toBeGreaterThan(5);
  });
});
