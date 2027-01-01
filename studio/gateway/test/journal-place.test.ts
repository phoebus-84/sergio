// Where a level's journal is kept is the engine's: whatever the files' routes are
// asked, nothing is written, moved, made or taken away in `journal/` by the agent,
// whether or not there is a journal yet. A person puts nothing at the journal's name
// or below it, keeps the rest of the folder, and may move or take away what stands
// in the journal's place and is none.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GatewayApart, LEVELS, NO_FILE, hasPipes, type Answer, type Who } from "./support/gateway-apart.js";

const gateway = new GatewayApart();
beforeAll(async () => {
  gateway.library();
  await gateway.start();
}, 60_000);
beforeEach(() => gateway.library());
afterAll(() => gateway.close());

const JOURNAL = "journal/events.jsonl";
/** What is there of a level's `journal`: the kind and the name of each thing, and what a file holds. */
const there = (folder: string, name = "journal"): unknown => {
  const at = gateway.at(folder, name);
  const stat = lstatSync(at, { throwIfNoEntry: false });
  if (!stat) return null;
  if (stat.isDirectory()) return Object.fromEntries(readdirSync(at).filter((one) => !(one === "turns" || one === "steps")).map((one) => [one, there(folder, join(name, one))]));
  return stat.isFile() ? readFileSync(at, "utf-8") : stat.isFIFO() ? "a pipe" : "a link";
};
/** What stands at a level's journal. */
const STANDS: Record<string, (folder: string) => void> = {
  "a journal": () => undefined,
  "no folder yet": (folder) => rmSync(gateway.at(folder, "journal"), { recursive: true }),
  "an empty folder": (folder) => rmSync(gateway.at(folder, JOURNAL)),
};
/** What is no journal, and stands in its place. */
const NO_JOURNAL: Record<string, (folder: string) => void> = {
  "a folder": (folder) => {
    rmSync(gateway.at(folder, JOURNAL));
    mkdirSync(gateway.at(folder, JOURNAL, "kept"), { recursive: true });
  },
  ...(hasPipes ? Object.fromEntries(Object.entries(NO_FILE).map(([kind, make]) => [kind, (folder: string) => gateway.stand(`${folder}/${JOURNAL}`, make)])) : {}),
};
type Change = (who: Who, files: string) => Promise<Answer>;
const ask = (method: string, path: string, body?: object): Change => (who, files) => gateway.ask(who, { method, url: `${files}${path}`, ...(body ? { body } : {}) });
/** What would put something in its folder, and not at its name: a person's to do. */
const IN_FOLDER: Record<string, Change> = {
  "a write of a file by the folder's name": ask("PUT", "/files", { path: "journal", content: "x" }),
  "a write of another file in its folder": ask("PUT", "/files", { path: "journal/notes.md", content: "x" }),
  "the folder itself made": ask("POST", "/files", { path: "journal", kind: "directory" }),
  "an upload by the folder's name": (who, files) => gateway.upload(who, `${files}/upload`, "", "journal"),
  "a file moved to the folder's name": ask("POST", "/move", { from: "notes.md", to: "journal" }),
  "a folder moved to the folder's name": ask("POST", "/move", { from: "bag", to: "journal" }),
};
/** What would put something at its name, or below it. */
const PUTS: Record<string, Change> = {
  "a write of the journal": ask("PUT", "/files", { path: JOURNAL, content: "" }),
  "a write of it by its address": ask("PUT", `/file/${JOURNAL}`, { content: "" }),
  "a write below its name": ask("PUT", "/files", { path: `${JOURNAL}/kept.md`, content: "x" }),
  "a file made by its name": ask("POST", "/files", { path: JOURNAL, content: "x" }),
  "a folder made by its name": ask("POST", "/files", { path: JOURNAL, kind: "directory" }),
  "a folder made below its name": ask("POST", "/files", { path: `${JOURNAL}/kept`, kind: "directory" }),
  "an upload by its name": (who, files) => gateway.upload(who, `${files}/upload`, "journal", "events.jsonl"),
  "an upload below its name": (who, files) => gateway.upload(who, `${files}/upload`, JOURNAL, "kept.md"),
  "a file moved to it": ask("POST", "/move", { from: "notes.md", to: JOURNAL }),
  "a file moved below its name": ask("POST", "/move", { from: "notes.md", to: `${JOURNAL}/notes.md` }),
  "a folder moved to it": ask("POST", "/move", { from: "bag", to: JOURNAL }),
};
/** What would take away what is there. */
const TAKES: Record<string, Change> = {
  "the journal moved": ask("POST", "/move", { from: JOURNAL, to: "kept.jsonl" }),
  "its folder moved": ask("POST", "/move", { from: "journal", to: "kept" }),
  "the journal deleted": ask("DELETE", `/files?path=${JOURNAL}&recursive=true`),
  "its folder deleted": ask("DELETE", "/files?path=journal&recursive=true"),
};
const ready = (folder: string) => {
  mkdirSync(gateway.at(folder, "bag"), { recursive: true });
  writeFileSync(gateway.at(folder, "bag", "a.txt"), "a");
};

describe.each(Object.entries(LEVELS))("the journal of %s", (_level, { at: folder, files }) => {
  describe.each(Object.entries(STANDS))("where there is %s", (what_, stand) => {
    it.each(["agent", "person"] as const)("is put there by no route the %s asks", async (who) => {
      const wrong: string[] = [];
      for (const [what, change] of Object.entries(who === "agent" ? { ...PUTS, ...IN_FOLDER } : PUTS)) {
        gateway.library();
        ready(folder);
        stand(folder);
        const was = there(folder);
        const answer = await gateway.answered(what, change(who, files));
        if (answer.status < 400 || JSON.stringify(there(folder)) !== JSON.stringify(was)) wrong.push(`${what}: ${answer.status}, and there is ${JSON.stringify(there(folder))}`);
      }
      expect(wrong).toEqual([]);
    });

    // A folder with no journal in it is a person's to take away.
    it.each(what_ === "a journal" ? (["agent", "person"] as const) : (["agent"] as const))("is taken away by no route the %s asks", async (who) => {
      const wrong: string[] = [];
      for (const [what, change] of Object.entries(TAKES)) {
        gateway.library();
        stand(folder);
        const was = there(folder);
        const answer = await gateway.answered(what, change(who, files));
        if (answer.status < 400 || JSON.stringify(there(folder)) !== JSON.stringify(was)) wrong.push(`${what}: ${answer.status}, and there is ${JSON.stringify(there(folder))}`);
      }
      expect(wrong).toEqual([]);
    });
  });

  it("a person keeps files of their own beside it, and takes an empty folder of it away", async () => {
    const write = await gateway.answered("a file beside it", IN_FOLDER["a write of another file in its folder"]!("person", files));
    expect([write.status, there(folder)]).toEqual([200, { "events.jsonl": "", "notes.md": "x" }]);
    for (const what of ["its folder moved", "its folder deleted"] as const) {
      gateway.library();
      STANDS["an empty folder"]!(folder);
      const answer = await gateway.answered(what, TAKES[what]!("person", files));
      expect([what, answer.status, there(folder)]).toEqual([what, 200, null]);
    }
  });

  describe.each(Object.entries(NO_JOURNAL))("where %s stands in its place", (kind, stand) => {
    it("the agent moves and deletes nothing of it", async () => {
      for (const [what, change] of Object.entries(TAKES)) {
        gateway.library();
        stand(folder);
        const was = there(folder);
        const answer = await gateway.answered(what, change("agent", files));
        expect([what, answer.status >= 400, there(folder)]).toEqual([what, true, was]);
      }
    });

    it("a person moves it aside or takes it away, and the level can have a journal again", async () => {
      // A link that leads outside is deleted by no route, whatever its name: it is moved aside.
      for (const what of kind.includes("link") ? (["the journal moved"] as const) : (["the journal moved", "the journal deleted"] as const)) {
        gateway.library();
        stand(folder);
        const answer = await gateway.answered(what, TAKES[what]!("person", files));
        expect([what, answer.status, existsSync(gateway.at(folder, JOURNAL))], JSON.stringify(answer.body)).toEqual([what, 200, false]);
      }
    });
  });
});

/** A level set aside, and one below it: a folder that no list names, and that is a level once it is moved back. */
const ASIDE: Record<string, [at: string, files: string]> = {
  "a series": ["lessons/series/_old", "/api/channels/lessons"],
  "an episode": ["lessons/series/physics/episodes/_old", "/api/channels/lessons"],
  "an episode of a series set aside": ["lessons/series/_old/episodes/one", "/api/channels/lessons"],
  "a scene": ["tide/scenes/_old", "/api/channels/tide"],
  "a shot": ["tide/scenes/shore/shots/_old", "/api/channels/tide"],
  "a shot of a scene set aside": ["tide/scenes/_old/shots/one", "/api/channels/tide"],
};
it.each(Object.entries(ASIDE))("the journal of %s, set aside, is put there by no route, and the agent puts nothing beside it", async (_level, [folder, files]) => {
  const within = folder.slice(folder.indexOf("/") + 1);
  for (const who of ["agent", "person"] as const) {
    for (const name of [JOURNAL, `${JOURNAL}/kept.md`, "journal/notes.md"]) {
      for (const [method, path, body] of [["PUT", "/files", { path: `${within}/${name}`, content: "x" }], ["POST", "/move", { from: `${within}/notes.md`, to: `${within}/${name}` }]] as const) {
        gateway.library();
        gateway.put(`${folder}/notes.md`, "a note");
        const { status } = await gateway.answered(`${method} ${name}`, ask(method, path, body)(who, files));
        const isTheirs = who === "person" && name === "journal/notes.md";
        expect([who, method, name, status, there(folder) !== null]).toEqual([who, method, name, isTheirs ? 200 : 403, isTheirs]);
      }
    }
  }
});

it.each([
  ["a shot", "tide", "/api/channels/tide", "drafts/new", "scenes/shore/shots/new"], ["a scene", "tide", "/api/channels/tide", "drafts/new", "scenes/new"],
  ["an episode", "lessons", "/api/channels/lessons", "drafts/new", "series/physics/episodes/new"], ["a series", "lessons", "/api/channels/lessons", "drafts/new", "series/new"],
])("a folder that a move makes %s brings nothing of the agent's into its journal/, and a person's move brings what is there", async (_level, project, files, from, to) => {
  const move = ask("POST", "/move", { from, to });
  for (const [who, name, status] of [["agent", "journal/notes.md", 403], ["agent", "notes.md", 200], ["person", "journal/notes.md", 200]] as const) {
    gateway.library();
    expect((await gateway.answered("a write", ask("PUT", "/files", { path: `${from}/${name}`, content: "x" })("agent", files))).status).toBe(200);
    const answer = await gateway.answered("the move", move(who, files));
    expect([who, name, answer.status, existsSync(gateway.at(project, to))], JSON.stringify(answer.body)).toEqual([who, name, status, status === 200]);
  }
  // A level that has its own keeps it as it is given another name.
  gateway.library();
  if (to.includes("shots/")) expect((await gateway.answered("a shot named again", ask("POST", "/move", { from: "scenes/shore/shots/two", to: "scenes/shore/shots/three" })("agent", files))).status).toBe(200);
});
