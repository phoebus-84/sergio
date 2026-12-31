// A series or a scene kept elsewhere through a link, and the folder it is really
// in moved: what the engine keeps in it, its journal, would be read by no door.
// That is refused to either credential, whatever a person's records it has too.
// And the paths that no file can have, or that go through what is no folder, which the file routes refuse in words.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";

const savedRoot = process.env.AVG_LIBRARY_ROOT;
const LEVELS = {
  "a series": { project: "lessons", place: "lessons/series/physics" },
  "a scene": { project: "tide", place: "tide/scenes/shore" },
} as const;
const JOURNAL = "journal/events.jsonl";
/** What a person may change by its file and the agent may not, of each kind of level. */
const CAST = ["a cast", "cast.yaml"], CHARACTER = ["a character", "characters/owl/character.yaml"];
const RECORDS = {
  "a series": [CAST, CHARACTER, ["a place", "locations/quay/location.yaml"], ["a reference picture", "references/a.reference.json"]],
  "a scene": [CAST, CHARACTER, ["a cut's record", "artifacts/cut-record.json"]],
} as Record<string, [string, string][]>;
let gateway: GatewayInstance;
let box: string;
let root: string;
const tokens = { agent: "", person: "" };
const at = (...parts: string[]) => join(root, ...parts);
const put = (file: string, text: string) => { mkdirSync(dirname(at(file)), { recursive: true }); writeFileSync(at(file), text); };
const move = async (who: "agent" | "person", project: string, from: string, to: string) => {
  const answer = await gateway.app.inject({ method: "POST", url: `/api/channels/${project}/move`, headers: { authorization: `Bearer ${tokens[who]}` }, payload: { from, to } });
  return { status: answer.statusCode, error: answer.json().error as string | undefined, body: answer.body };
};

beforeAll(async () => {
  delete process.env.AVG_LIBRARY_ROOT;
  box = mkdtempSync(join(tmpdir(), "gw-linked-level-"));
  root = join(box, "library");
  mkdirSync(root);
  const config = loadConfig();
  config.token.file = join(box, "token");
  config.operatorKey.file = join(box, "operator-key");
  config.libraryRoots = [root];
  config.logging.level = "fatal";
  tokens.agent = resolveToken(config.token);
  gateway = await createGateway(config, tokens.agent);
  tokens.person = readFileSync(config.operatorKey.file, "utf-8").trim();
  await gateway.app.ready();
}, 60_000);
beforeEach(() => {
  for (const name of readdirSync(root)) if (!name.startsWith(".")) rmSync(at(name), { recursive: true, force: true });
  put("lessons/channel.md", "# Lessons\n");
  put("tide/film.yaml", "title: Tide\n");
});
afterAll(async () => {
  await gateway.stop?.();
  await gateway.app.close();
  rmSync(box, { recursive: true, force: true });
  if (savedRoot === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = savedRoot;
});

describe.each(Object.entries(LEVELS))("%s kept elsewhere through a link", (what, { project, place }) => {
  /** The level, with these files, really in `kept/` of its project. */
  const kept = (files: (string | null)[]) => {
    for (const file of files) if (file) put(`${place}/${file}`, "{}\n");
    mkdirSync(at(place), { recursive: true });
    renameSync(at(place), at(project, "kept"));
    symlinkSync(at(project, "kept"), at(place));
  };

  it.each([["nothing of a person's", null], ...RECORDS[what]!])("with a journal and %s: its folder is moved by neither credential", async (_record, file) => {
    kept([JOURNAL, file]);
    expect(await move("person", project, "kept", "aside")).toMatchObject({ status: 403, error: "ENGINE_RECORD" });
    expect((await move("agent", project, "kept", "aside")).status).toBe(403);
    expect(existsSync(at(place, JOURNAL))).toBe(true);
    // The link itself, at another place of its kind, takes all of it with it.
    const [, container, id] = place.split("/");
    const renamed = await move("person", project, `${container}/${id}`, `${container}/other`);
    expect(renamed.status, renamed.body).toBe(200);
  });

  it.each(RECORDS[what]!)("with %s and nothing the engine keeps: a person moves its folder, and the agent does not", async (_record, file) => {
    kept([file]);
    expect(await move("agent", project, "kept", "aside")).toMatchObject({ status: 403, error: "operator" });
    const persons = await move("person", project, "kept", "aside");
    expect(persons.status, persons.body).toBe(200);
  });
});

describe.each(["characters/owl/character.yaml", "cast.yaml", "notes.md"])("a move to a path that goes on under %s, a file", (file) => {
  it.each([["the agent's", "agent"], ["a person's", "person"]] as const)("is refused to %s credential, and nothing is changed, its folder kept through a link or not", async (_whose, who) => {
    const level = "lessons/series/physics";
    put(`${level}/${file}`, "as it was");
    put("lessons/notes/a.md", "a note");
    const refused = async (to: string) => {
      const answer = await move(who, "lessons", from, to);
      // A record's own place is refused to the agent before the disk is asked.
      const held = who === "agent" && file !== "notes.md" && !to.startsWith("kept/");
      expect([answer.status, answer.error], `${from} ${to} ${answer.body}`).toEqual(held ? [403, "operator"] : [400, "BAD_REQUEST"]);
    };
    let from = "";
    for (from of ["notes/a.md", "notes"]) for (const below of ["a.md", "b/a.md"]) await refused(`series/physics/${file}/${below}`);
    renameSync(at(level), at("lessons/kept"));
    symlinkSync(at("lessons/kept"), at(level));
    for (from of ["notes/a.md", "notes"]) for (const below of ["a.md", "b/a.md"]) for (const at of ["kept", "series/physics"]) await refused(`${at}/${file}/${below}`);
    expect([readFileSync(at("lessons/kept", file), "utf-8"), readFileSync(at("lessons/notes/a.md"), "utf-8")]).toEqual(["as it was", "a note"]);
  });
});

it.each(["agent", "person"] as const)("a move into a folder that is kept through a link, and one it makes there, is still allowed to the %s's credential", async (who) => {
  put("lessons/kept/a.md", "x");
  mkdirSync(at("lessons/series"));
  symlinkSync(at("lessons/kept"), at("lessons/series/physics"));
  for (const to of ["series/physics/b.md", "series/physics/new/c.md"]) {
    put("lessons/notes/a.md", "a note");
    const answer = await move(who, "lessons", "notes/a.md", to);
    expect(answer.status, answer.body).toBe(200);
    expect(readFileSync(at("lessons", to), "utf-8")).toBe("a note");
  }
});

it.each(["agent", "person"] as const)("a folder is not made under a file, and that is said plainly to the %s's credential", async (who) => {
  put("lessons/notes.md", "as it was");
  for (const path of ["notes.md/a", "notes.md/a/b"]) {
    const answer = await gateway.app.inject({ method: "POST", url: "/api/channels/lessons/files", headers: { authorization: `Bearer ${tokens[who]}` }, payload: { path, kind: "directory" } });
    expect([answer.statusCode, answer.json().error], answer.body).toEqual([400, "BAD_REQUEST"]);
  }
  expect(readFileSync(at("lessons/notes.md"), "utf-8")).toBe("as it was");
});

describe.each(["agent", "person"] as const)("with the %s's credential", (who) => {
  const long = "n".repeat(300);
  const send = (method: "GET" | "POST" | "PUT" | "DELETE", url: string, payload?: object | string, headers = {}) =>
    gateway.app.inject({ method, url: `/api/channels/lessons${url}`, headers: { authorization: `Bearer ${tokens[who]}`, ...headers }, ...(payload ? { payload } : {}) });
  const upload = (dir: string, name: string) => send("POST", "/upload", ["--b", 'Content-Disposition: form-data; name="dir"', "", dir, "--b", `Content-Disposition: form-data; name="file"; filename="${name}"`, "Content-Type: text/plain", "", "x", "--b--", ""].join("\r\n"), { "content-type": "multipart/form-data; boundary=b" });
  const names = () => (readdirSync(at("lessons"), { recursive: true }) as string[]).filter((name) => !/^\.(locks|cache)/.test(name)).sort();

  it.each([
    ["a character no name has", "a\0b"], ["one in a folder's name", "a\0b/c.md"], ["a name longer than one can be", long], ["a folder's", `${long}/c.md`], ["one in a folder that is not there", `newer/${long}`],
    ["a path longer than one can be", Array(1100).fill("abcd").join("/")], ["a link that leads to itself on the way", "loop/c.md"],
  ])("a path with %s is refused by every file route, in words, and nothing is changed", async (_what, path) => {
    put("lessons/notes/a.md", "a note");
    symlinkSync("loop", at("lessons/loop"));
    const before = names();
    const folder = dirname(path);
    // An address with a NUL in it is no address, whatever is asked at it.
    const made = [400, "BAD_REQUEST"], lookedFor = [404, "NOT_FOUND"];
    for (const [what, answer, refusal = made] of [
      ["a folder", await send("POST", "/files", { path, kind: "directory" })], ["a file", await send("POST", "/files", { path, content: "x" })], ["a write", await send("PUT", "/files", { path, content: "x" })],
      ["a move there", await send("POST", "/move", { from: "notes/a.md", to: path })], ["a move from there", await send("POST", "/move", { from: path, to: "notes/b.md" }), lookedFor],
      ["a restore", await send("POST", "/revisions/restore", { path, id: "1" }), lookedFor], ["a delete", await send("DELETE", `/files?path=${encodeURIComponent(path)}`), lookedFor], ["a read", await send("GET", `/file/${encodeURIComponent(path)}`), path.includes("\0") ? made : lookedFor],
      ["an upload", await upload(folder === "." ? "" : folder, path.split("/").at(-1)!)],
    ] as [string, Awaited<ReturnType<typeof send>>, [number, string]?][]) {
      expect([what, answer.statusCode, answer.json().error], answer.body).toEqual([what, ...refusal]);
      expect(answer.body).not.toContain(box);
    }
    expect(names()).toEqual(before);
  });

  it("a name as long as one can be is written, and a link that leads to itself is taken away", async () => {
    for (const _again of [1, 2]) expect((await send("PUT", "/files", { path: `notes/${"n".repeat(255)}`, content: "x" })).statusCode).toBe(200);
    symlinkSync("loop", at("lessons/loop"));
    expect((await send("POST", "/move", { from: "loop", to: "notes/loop" })).statusCode).toBe(200);
  });

  it("such a path keeps the refusal it had where it is not to be asked for, and a long one is not said whole", async () => {
    const all = (path: string) => Promise.all([send("PUT", "/files", { path, content: "x" }), send("POST", "/files", { path, kind: "directory" }), send("POST", "/move", { from: "channel.md", to: path }), send("DELETE", `/files?path=${encodeURIComponent(path)}`)]);
    for (const [path, error] of [[`../other/${long}`, "FORBIDDEN"], [`.making/x/${long}`, "ENGINE_RECORD"], [`.revisions/x/${long}`, "ENGINE_RECORD"]] as const) {
      expect((await all(path)).map((answer) => [answer.statusCode, answer.json().error]), path.slice(0, 30)).toEqual(Array(4).fill([403, error]));
    }
    const record = (await all(`cast.yaml/${long}`)).map((answer) => answer.json().error), inSeries = await send("PUT", "/files", { path: `series/physics/cast.yaml/${long}`, content: "x" });
    expect(record).not.toContain("INTERNAL");
    expect([inSeries.statusCode, inSeries.json().error]).toEqual(who === "agent" ? [403, "operator"] : [400, "BAD_REQUEST"]);
    for (const answer of await all(Array(1100).fill("abcd").join("/"))) expect(answer.body.length).toBeLessThan(600);
  });

  it("such a path is told before the job of a 3D set in what would be moved there, and after a set's record", async () => {
    put("lessons/locations/quay/sets/a/set.json", "{}");
    put("lessons/.place-jobs/quay/a.json", JSON.stringify({ version: 1, step: "pose", by: { channel: "lessons", series: "physics", episode: "tides" }, over: null }));
    const moved = async (to: string) => { const answer = await send("POST", "/move", { from: "locations/quay", to }); return [answer.statusCode, answer.json().error]; };
    expect(await moved("elsewhere")).toEqual([409, "SET_JOB_UNDER_WAY"]);
    expect(await moved(long)).toEqual([400, "BAD_REQUEST"]);
    expect(await moved(`locations/pier/sets/b/jobs/${long}`)).toEqual([403, "ENGINE_RECORD"]);
  });

  it("a link that leads to itself is not there to be read, by its own name", async () => {
    put("lessons/notes/a.md", "x");
    symlinkSync("loop", at("lessons/loop"));
    const answer = await send("GET", "/file/loop");
    expect([answer.statusCode, answer.json().error]).toEqual([404, "NOT_FOUND"]);
  });

  it("a move is judged by regular files alone", async () => {
    mkdirSync(at("lessons/notes"), { recursive: true });
    execFileSync("mkfifo", [at("lessons/notes/pipe")]);
    for (const [from, to] of [["notes/pipe", "notes/other"], ["notes", "aside"], ["aside/other", "pipe"]] as const) expect((await send("POST", "/move", { from, to })).statusCode, from).toBe(200);
  });
});
