// A series or a scene kept elsewhere through a link, and the folder it is really
// in moved: what the engine keeps in it, its journal, would be read by no door.
// That is refused to either credential, whatever a person's records it has too.
// And a move to a path that goes through a file, wherever that is kept.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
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
