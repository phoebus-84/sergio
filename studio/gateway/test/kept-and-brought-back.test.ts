// ---------------------------------------------------------------------------
// What a person set aside, and what its settings hold (ADR-0073, ADR-0115, ADR-0140)
// ---------------------------------------------------------------------------
// A series, a scene or a unit in a plain folder, or under a name that begins with
// `_` or a dot, is none while it is there. What its settings say of the budget, of
// the mode and of who reviews its sheet holds it all the same: no request of the
// agent's has it read again with less. A person moves it as they like.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { deleteFile, moveFile, writeFiles } from "@studio/contracts/src/file-history.mjs";
import { putCopy, putFile } from "@studio/contracts/src/guarded-write.mjs";
import { validateGatewayError } from "@studio/contracts/src/gateway-error.mjs";
import { mostOf } from "@studio/contracts/src/held-files.mjs";
import { validateLevelFiles } from "@studio/contracts/src/level-files.mjs";
import { registerErrorHandler } from "../src/errors/middleware.js";
import { registerPersonWrites } from "../src/journal/person-writes.js";
import { registerWorkspaceFileRoutes } from "../src/routes/workspace-files.js";

const cleanups: (() => unknown)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });
type By = "operator" | "agent";
type Answer = { statusCode: number; body: string; json(): unknown };

const BUDGET = "budget: { limitMicros: 9, currency: USD }\n";
const GUARDED = "agent:\n  mode: guarded\n";
const REVIEW = "sheet:\n  approval: review\n";
/** A channel with two series and a film with two scenes, each with a unit; the channel and the film say what is freest. */
async function library(files: Record<string, string> = {}) {
  const root = mkdtempSync(join(tmpdir(), "gw-kept-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  const at = (file: string) => join(root, file);
  const put = (file: string, text: string) => {
    mkdirSync(dirname(at(file)), { recursive: true });
    writeFileSync(at(file), text);
  };
  for (const [file, text] of Object.entries({
    "harbour/settings.yaml": "agent:\n  mode: free\nsheet:\n  approval: auto\n", "tide/settings.yaml": "agent:\n  mode: free\n", "tide/film.yaml": "title: Tide\n",
    ...Object.fromEntries(["s", "t"].flatMap((one) => [[`harbour/series/${one}/episodes/${one}1/notes.md`, "x"], [`tide/scenes/${one}/scene.yaml`, "title: S\n"], [`tide/scenes/${one}/shots/${one}1/shot.yaml`, "title: A\n"]])),
    ...files,
  })) put(file, text);
  const app = Fastify();
  cleanups.push(() => app.close());
  app.decorateRequest("principal", "agent");
  app.addHook("preHandler", async (request) => { request.principal = request.headers["x-test-principal"] === "operator" ? "operator" : "agent"; });
  registerErrorHandler(app, { libraryRoots: [root] });
  registerPersonWrites(app, root);
  registerWorkspaceFileRoutes(app, { root, level: "channel", prefix: "/api/channels/:channel" });
  registerWorkspaceFileRoutes(app, { root, level: "series", prefix: "/api/channels/:channel/series/:series" });
  registerWorkspaceFileRoutes(app, { root, level: "episode", prefix: "/api/channels/:channel/series/:series/episodes/:episode" });
  await app.ready();
  const ask = async (by: By, method: "PUT" | "POST" | "DELETE", url: string, payload?: object): Promise<Answer> => app.inject({ method, url: `/api/channels/${url}`, headers: { "x-test-principal": by }, ...(payload ? { payload } : {}) });
  const move = (by: By, project: string, from: string, to: string) => ask(by, "POST", `${project}/move`, { from, to });
  const ok = (res: Answer, what = "") => expect([200, 201], `${what}: ${res.body}`).toContain(res.statusCode);
  const no = (res: Answer, what = "") => {
    expect([res.statusCode, (res.json() as { error: string }).error], `${what}: ${res.body}`).toEqual([403, "operator"]);
    expect(validateLevelFiles("FileRefusal", res.json())).toEqual([]);
    expect(res.body).not.toContain(root);
  };
  return { root, at, put, ask, move, ok, no };
}
type Library = Awaited<ReturnType<typeof library>>;

const LEVELS = [["a series", "harbour", "series", "episodes"], ["a scene", "tide", "scenes", "shots"]] as const;
const PLACES = (outer: string) => ["drafts/s", `${outer}/_s`, `${outer}/.s`];
const linkTo = (t: Library, project: string, folder: string) => symlinkSync(relative(t.at(`${project}/${folder}`), t.at(`${project}/kept/all.yaml`)), t.at(`${project}/${folder}/settings.yaml`));

describe.each(LEVELS)("%s whose settings are read through a link", (_what, project, outer, within) => {
  const WAYS: [string, (t: Library) => Promise<Answer>][] = [
    ["as it is", async () => ({ statusCode: 200, body: "", json: () => ({}) })],
    ["changed", (t) => t.ask("agent", "PUT", `${project}/files`, { path: "kept/all.yaml", content: `${BUDGET.replace("9", "999")}agent:\n  mode: free\nsheet:\n  approval: auto\n` })],
    ["emptied", (t) => t.ask("agent", "PUT", `${project}/files`, { path: "kept/all.yaml", content: "# none\n" })],
    ["moved", (t) => t.move("agent", project, "kept/all.yaml", "notes/old.yaml")],
    ["deleted", (t) => t.ask("agent", "DELETE", `${project}/files?path=kept/all.yaml`)],
  ];
  const SAYS = [["a budget", BUDGET], ["a mode", GUARDED], ["who reviews", REVIEW], ["nothing of these", "notes: mine\n"]] as const;
  it.each(SAYS.flatMap(([says, text]) => PLACES(outer).map((aside) => [aside, says, text] as const)))("is a person's to bring back from %s, when it says %s, and whatever is in the file by then", async (aside, _says, text) => {
    for (const [, go] of WAYS) for (const late of [false, true]) {
      const t = await library({ [`${project}/kept/all.yaml`]: text });
      if (!late) linkTo(t, project, `${outer}/s`);
      t.ok(await t.move("operator", project, `${outer}/s`, aside), "set aside");
      if (late) {
        for (let i = 0; i < 4; i += 1) t.ok(await t.ask("agent", "PUT", `${project}/files`, { path: "notes/a.md", content: `${i}` }));
        linkTo(t, project, aside);
      }
      await go(t);
      for (const to of [`${outer}/s`, `${outer}/new`]) t.no(await t.move("agent", project, aside, to), `${aside}, ${to}`);
      expect(existsSync(t.at(`${project}/${outer}/s`))).toBe(false);
      t.ok(await t.move("operator", project, aside, `${outer}/s`), "by a person");
    }
  });

  it("keeps the link, which is a person's too", async () => {
    for (const aside of PLACES(outer)) {
      const t = await library({ [`${project}/kept/all.yaml`]: "notes: mine\n" });
      linkTo(t, project, `${outer}/s`);
      t.ok(await t.move("operator", project, `${outer}/s`, aside));
      t.no(await t.ask("agent", "DELETE", `${project}/files?path=${aside}/settings.yaml`), "deleted");
      t.no(await t.move("agent", project, `${aside}/settings.yaml`, "notes/old.yaml"), "moved");
      t.no(await t.move("agent", project, `${aside}/settings.yaml`, `${aside}/other.yaml`), "renamed");
      t.ok(await t.ask("operator", "DELETE", `${project}/files?path=${aside}/settings.yaml`), "by a person");
      t.ok(await t.move("agent", project, aside, `${outer}/s`), "and then it is held by nothing");
    }
  });

  it("holds the units in it too, and is not brought in by what it is in", async () => {
    for (const aside of PLACES(outer)) {
      const t = await library({ [`${project}/kept/all.yaml`]: "notes: mine\n" });
      linkTo(t, project, `${outer}/s`);
      t.ok(await t.move("operator", project, `${outer}/s`, aside));
      t.no(await t.move("agent", project, `${aside}/${within}/s1`, `${outer}/t/${within}/s1`), "a unit of it");
      t.no(await t.move("agent", project, `${aside}/${within}/s1`, "other/s1"), "the same, kept elsewhere");
      mkdirSync(t.at(`${project}/${outer}/n`));
      t.no(await t.move("agent", project, `${aside}/${within}`, `${outer}/n/${within}`), "all of them");
    }
    // The folder that the levels are in, set aside whole.
    const t = await library({ [`${project}/kept/all.yaml`]: "notes: mine\n" });
    linkTo(t, project, `${outer}/s`);
    renameSync(t.at(`${project}/${outer}`), t.at(`${project}/drafts`));
    t.no(await t.move("agent", project, "drafts", outer), "with the folder it is in");
  });

  it("is moved as before where it is read, and among the folders where it is kept", async () => {
    const t = await library({ [`${project}/kept/all.yaml`]: "notes: mine\n" });
    linkTo(t, project, `${outer}/s`);
    t.ok(await t.move("agent", project, `${outer}/s`, `${outer}/s2`), "renamed");
    t.ok(await t.move("operator", project, `${outer}/s2`, `${outer}/_s`), "set aside");
    t.ok(await t.move("agent", project, `${outer}/_s`, `${outer}/_s3`), "kept under another name");
  });
});

describe.each(LEVELS)("%s kept with a budget in its own settings", (_what, project, outer, within) => {
  it("holds what is in it: no unit of it goes where that budget is not", async () => {
    for (const aside of PLACES(outer)) {
      const t = await library({ [`${project}/${outer}/s/settings.yaml`]: BUDGET });
      t.ok(await t.move("operator", project, `${outer}/s`, aside));
      mkdirSync(t.at(`${project}/${outer}/n`));
      for (const [from, to] of [[`${within}/s1`, `${outer}/t/${within}/s1`], [`${within}/s1`, "other/s1"], [within, `${outer}/n/${within}`]] as const) {
        const refused = await t.move("agent", project, `${aside}/${from}`, to);
        t.no(refused, `${aside}: ${from} ${to}`);
        expect((refused.json() as { message: string }).message).toMatch(/budget/);
      }
      t.ok(await t.move("agent", project, `${aside}/${within}/s1`, `${aside}/${within}/s2`), "in the same folder");
      t.ok(await t.move("operator", project, `${aside}/${within}/s2`, `${outer}/t/${within}/s1`), "by a person");
    }
  });

  it("and what says nothing of these holds nothing", async () => {
    const t = await library({ [`${project}/${outer}/s/settings.yaml`]: "notes: mine\n" });
    t.ok(await t.move("agent", project, `${outer}/s`, "drafts/s"));
    t.ok(await t.move("agent", project, `drafts/s/${within}/s1`, `${outer}/t/${within}/s1`));
    t.ok(await t.move("agent", project, "drafts/s", `${outer}/s`));
  });
});

// What is kept inside a series or a scene that is read: its budget holds it there too.
describe.each(LEVELS)("a unit set aside in %s that has a budget", (_what, project, outer, within) => {
  const unit = `${outer}/s/${within}/s1`;
  const SAYS: [string, Record<string, string>][] = [["with a manifest", { [project === "tide" ? "shot.yaml" : "episode.yaml"]: "title: A\n" }], ["with its older record", { [project === "tide" ? "shot.yaml" : "episode.json"]: "{}\n" }], ["with a journal", { "journal/events.jsonl": "{}\n" }]];
  const lib = (more: Record<string, string>) => library({ [`${project}/${outer}/s/settings.yaml`]: BUDGET, ...Object.fromEntries(Object.entries(more).map(([file, text]) => [`${project}/${unit}/${file}`, text])) });

  it.each(SAYS)("stays under it, %s", async (says, more) => {
    for (const aside of [`${outer}/s/${within}/_s1`, `${outer}/s/${within}/.s1`, `${outer}/s/drafts/s1`, `${outer}/s/drafts/deep/s1`]) {
      const t = await lib(more);
      t.ok(await t.move("operator", project, unit, aside), "set aside");
      for (const to of [`${outer}/t/${within}/s1`, `${outer}/t/${within}/_s1`, "drafts/s1", `${outer}/t/drafts/s1`]) {
        const refused = await t.move("agent", project, aside, to);
        t.no(refused, `${aside}: ${to}`);
        if (says === "with a manifest") expect((refused.json() as { message: string }).message).toMatch(/budget/);
      }
      if (aside.includes("drafts")) t.no(await t.move("agent", project, `${outer}/s/drafts`, "drafts"), "with the folder it is in");
      // With a journal that may say that work is under way, a person moves it (ADR-0141).
      const by = says === "with a journal" ? "operator" : "agent";
      t.ok(await t.move(by, project, aside, `${outer}/s/other/s1`), "elsewhere in it");
      t.ok(await t.move(by, project, `${outer}/s/other/s1`, unit), "back to its place");
      t.ok(await t.move("operator", project, unit, aside));
      t.ok(await t.move("operator", project, aside, `${outer}/t/${within}/s1`), "by a person");
    }
  });

  it("is told from notes by nothing else: with neither, kept in a plain folder, it goes to another, and is then held by nothing", async () => {
    const t = await lib({});
    rmSync(t.at(`${project}/${unit}/shot.yaml`), { force: true });
    t.ok(await t.move("operator", project, unit, `${outer}/s/drafts/s1`));
    t.no(await t.move("agent", project, `${outer}/s/drafts/s1`, `${outer}/t/${within}/s1`), "at once");
    t.ok(await t.move("agent", project, `${outer}/s/drafts/s1`, "drafts/s1"), "to be kept elsewhere");
    t.ok(await t.move("agent", project, "drafts/s1", `${outer}/t/${within}/s1`), "and from there");
  });

  it("is told by its name, and by where it goes, with nothing in it that says it is a unit", async () => {
    const t = await lib({});
    t.ok(await t.move("operator", project, unit, `${outer}/s/${within}/_s1`));
    t.no(await t.move("agent", project, `${outer}/s/${within}/_s1`, "drafts/s1"));
    t.ok(await t.move("operator", project, `${outer}/s/${within}/_s1`, `${outer}/s/drafts/s1`));
    t.no(await t.move("agent", project, `${outer}/s/drafts/s1`, `${outer}/t/${within}/s1`));
  });

  it("is held by a budget of the folder in a unit's place that it is in", async () => {
    const holder = `${outer}/t/${within}/s`;
    const t = await library({ [`${project}/${holder}/settings.yaml`]: BUDGET, [`${project}/${holder}/${within}/s1/notes.md`]: "x" });
    t.no(await t.move("agent", project, `${holder}/${within}/s1`, `${outer}/t/${within}/s1`));
  });

  it("and notes, which are no unit, go where they are wanted", async () => {
    const t = await lib({ "notes/a.md": "x" });
    t.put(`${project}/${outer}/s/notes/a.md`, "x");
    t.put(`${project}/${outer}/s/_old/a.md`, "x");
    t.ok(await t.move("agent", project, `${outer}/s/notes`, "notes"), "a folder");
    t.ok(await t.move("agent", project, `${outer}/s/_old`, "_old"), "a folder under such a name that is in no unit's place");
    t.ok(await t.move("agent", project, `${unit}/notes`, `${outer}/t/notes`), "a folder of a unit's");
    t.ok(await t.move("agent", project, `${outer}/t/notes/a.md`, "b.md"), "a file");
  });
});

describe.each(LEVELS)("the file that the settings of %s set aside are read from", (_what, project, outer, within) => {
  const SAYS = `${BUDGET}${GUARDED}${REVIEW}`;
  const kept = async (text: string, name = "_s") => {
    const t = await library({ [`${project}/kept/all.yaml`]: text, [`${project}/spare/all.yaml`]: "notes: other\n" });
    linkTo(t, project, `${outer}/s`);
    t.ok(await t.move("operator", project, `${outer}/s`, `${outer}/${name}`));
    return t;
  };
  const write = (t: Library, by: By, content: string, path = "kept/all.yaml") => t.ask(by, "PUT", `${project}/files`, { path, content });

  it("says to the end what a person had it say of the budget and the mode", async () => {
    for (const name of ["_s", ".s"]) {
      const t = await kept(SAYS, name);
      const revisions = async () => ((await t.ask("agent", "GET" as "PUT", `${project}/revisions?path=kept/all.yaml`)).json() as { revisions: { id: string }[] }).revisions;
      t.no(await write(t, "agent", SAYS.replace("9", "999")), "another budget");
      t.no(await write(t, "agent", "# none\n"), "nothing");
      t.no(await write(t, "agent", SAYS.replace("guarded", "free")), "another mode");
      t.no(await t.ask("agent", "DELETE", `${project}/files?path=kept/all.yaml`), "deleted");
      t.no(await t.move("agent", project, "kept/all.yaml", "notes/old.yaml"), "moved");
      t.no(await t.move("agent", project, "kept", "was"), "with its folder");
      t.no(await write(t, "agent", `${SAYS}# ${"x".repeat(mostOf("settings"))}\n`), "longer than settings are read");
      t.ok(await write(t, "agent", `${SAYS}notes: mine\n`), "the rest of it is the agent's");
      t.ok(await write(t, "operator", SAYS.replace("9", "8")), "a person's");
      t.no(await t.ask("agent", "POST", `${project}/revisions/restore`, { path: "kept/all.yaml", id: (await revisions()).at(-1)!.id }), "an earlier one");
    }
  });

  it("says so to the agent's tools too", async () => {
    const t = await kept(SAYS);
    t.put(`${project}/ready.yaml`, BUDGET.replace("9", "999"));
    const file = t.at(`${project}/kept/all.yaml`);
    const go = (work: () => unknown) => askedThrough({ by: "agent", entry: "a test" }, () => atTheDoors(t.root, work as () => Promise<unknown>));
    const history = { root: t.root, levelDir: t.at(project), unit: null, writer: "pi", origin: "agent" as const };
    const text = `${SAYS}notes: mine\n`;
    for (const [what, work] of Object.entries<() => unknown>({
      written: () => go(() => putFile(file, "# none\n")), copied: () => go(() => putCopy(t.at(`${project}/ready.yaml`), file)),
      "by the history": () => writeFiles(history, [{ path: "kept/all.yaml", content: Buffer.from("# none\n") }]),
      "deleted by it": () => deleteFile(history, { path: "kept/all.yaml" }), "moved by it": () => moveFile(history, { from: "kept/all.yaml", to: "was.yaml" }),
    })) {
      await expect((async () => work())(), what).rejects.toMatchObject({ code: "operator" });
      expect(readFileSync(file, "utf-8"), what).toBe(SAYS);
    }
    await go(() => putFile(file, text));
    expect(readFileSync(file, "utf-8")).toBe(text);
  });

  it("is nobody's where it leads to nothing: none is put there", async () => {
    const t = await kept(SAYS);
    t.ok(await t.ask("operator", "DELETE", `${project}/files?path=kept/all.yaml`));
    t.no(await write(t, "agent", BUDGET), "written");
    t.put(`${project}/new/all.yaml`, BUDGET);
    t.no(await t.move("agent", project, "new/all.yaml", "kept/all.yaml"), "moved there");
    t.ok(await write(t, "agent", "notes: mine\n"), "what says nothing of these");
  });

  it("is so through each link on the way, and for a unit in what is set aside", async () => {
    const t = await library({ [`${project}/kept/all.yaml`]: SAYS, [`${project}/spare/all.yaml`]: "notes: other\n" });
    symlinkSync("kept", t.at(`${project}/now`));
    symlinkSync(relative(t.at(`${project}/${outer}/s/${within}/s1`), t.at(`${project}/now/all.yaml`)), t.at(`${project}/${outer}/s/${within}/s1/settings.yaml`));
    t.ok(await t.move("operator", project, `${outer}/s`, `${outer}/_s`));
    t.no(await write(t, "agent", "# none\n"), "the file");
    t.no(await t.move("agent", project, "now", "then"), "the link");
    t.no(await t.ask("agent", "DELETE", `${project}/files?path=now`), "the link, deleted");
  });

  it("and the folder is kept where that is seen", async () => {
    const t = await kept(GUARDED);
    t.no(await t.move("agent", project, `${outer}/_s`, "drafts/s"), "in a plain folder");
    t.no(await t.move("agent", project, `${outer}/_s`, `${outer}/t/${within}/_s`), "further in");
    t.ok(await t.move("agent", project, `${outer}/_s`, `${outer}/_s2`), "under another such name");
    t.no(await write(t, "agent", "# none\n"));
  });

  it("is anybody's when no folder set aside is read from it", async () => {
    const t = await kept(SAYS);
    t.ok(await write(t, "agent", "# none\n", "spare/all.yaml"));
    t.ok(await t.move("agent", project, "spare", "was"));
    t.ok(await t.ask("operator", "DELETE", `${project}/files?path=${outer}/_s/settings.yaml`));
    t.ok(await write(t, "agent", "# none\n"));
  });

  it("is said to the person who brings it back, as it is by then", async () => {
    for (const aside of PLACES(outer)) {
      const t = await library({ [`${project}/kept/all.yaml`]: SAYS });
      linkTo(t, project, `${outer}/s`);
      linkTo(t, project, `${outer}/t/${within}/t1`);
      expect((await t.move("operator", project, `${outer}/s`, aside)).json()).toEqual({ from: `${outer}/s`, to: aside });
      const told = async (text: string) => {
        t.put(`${project}/kept/all.yaml`, text);
        const back = await t.move("operator", project, aside, `${outer}/s`);
        t.ok(back);
        expect(validateLevelFiles("FileMoved", back.json())).toEqual([]);
        t.ok(await t.move("operator", project, `${outer}/s`, aside));
        return (back.json() as { linkedSettings: unknown }).linkedSettings;
      };
      const at = { path: `${outer}/s/settings.yaml`, file: `${project}/kept/all.yaml` };
      expect(await told(SAYS)).toEqual([{ ...at, mode: "guarded", budget: { limitMicros: 9, currency: "USD" }, sheet: "review", problem: null }]);
      expect(await told("notes: mine\n")).toEqual([{ ...at, mode: null, budget: null, sheet: null, problem: null }]);
      expect(await told("budget: lots\n")).toEqual([{ ...at, mode: null, budget: null, sheet: null, problem: expect.stringMatching(/budget/) }]);
      for (const text of ["a: [\n", `${SAYS}# ${"x".repeat(mostOf("settings"))}\n`]) expect(await told(text)).toEqual([{ ...at, mode: "guarded", budget: null, sheet: "review", problem: expect.stringMatching(/cannot be read/) }]);
      rmSync(t.at(`${project}/kept/all.yaml`));
      expect(((await t.move("operator", project, aside, `${outer}/s`)).json() as { linkedSettings: unknown }).linkedSettings).toEqual([{ ...at, mode: null, budget: null, sheet: null, problem: expect.stringMatching(/nothing/) }]);
    }
  });
});

// Issue 501.
it("nothing is moved through a link that leads to nothing, and it is said why", async () => {
  const t = await library({ "harbour/drafts/a.md": "x" });
  symlinkSync("nowhere", t.at("harbour/gone"));
  for (const by of ["agent", "operator"] as const) for (const [from, to] of [["drafts", "gone/x"], ["drafts/a.md", "gone/x.md"], ["drafts", "gone/deep/x"]] as const) {
    const refused = await t.move(by, "harbour", from, to);
    expect([refused.statusCode, (refused.json() as { error: string }).error], `${by}: ${from} ${to}: ${refused.body}`).toEqual([400, "BAD_REQUEST"]);
    expect(refused.json()).toMatchObject({ message: expect.stringMatching(/a link that leads to nothing/), details: { path: to } });
    expect(validateGatewayError(refused.json())).toEqual([]);
  }
  expect(readdirSync(t.at("harbour")).sort()).not.toContain("nowhere");
  t.ok(await t.move("agent", "harbour", "drafts/a.md", "fine/a.md"));
});

// Issue 501.
describe("a folder is not moved into itself", () => {
  it.each([["a channel", "harbour", "harbour"], ["a series", "harbour/series/s", "harbour/series/s"], ["an episode", "harbour/series/s/episodes/s1", "harbour/series/s/episodes/s1"]])("at %s, and nothing is left behind", async (_what, url, folder) => {
    const t = await library({ [`${folder}/drafts/in/a.md`]: "x" });
    symlinkSync("drafts", t.at(`${folder}/way`));
    const all = () => readdirSync(t.at(folder), { recursive: true }).map(String).filter((name) => !name.startsWith("journal")).sort();
    const before = all();
    for (const by of ["agent", "operator"] as const) {
      for (const [from, to] of [["drafts", "drafts/x"], ["drafts", "drafts/new/deep/x"], ["drafts", "drafts/in/x"], ["drafts", "way/x"], ["drafts", "./in/../drafts/y"], ["drafts/in", "way/in/x"]] as const) {
        const refused = await t.ask(by, "POST", `${url}/move`, { from, to });
        expect([refused.statusCode, (refused.json() as { error: string }).error], `${by}: ${from} ${to}: ${refused.body}`).toEqual([400, "BAD_REQUEST"]);
        expect(refused.json()).toMatchObject({ message: expect.stringMatching(/cannot be moved into itself/), details: { path: from, other: to } });
        expect(validateGatewayError(refused.json())).toEqual([]);
        expect(all(), `${from} ${to}`).toEqual(before);
      }
      // Beside it, and a link into what it leads to, are other places.
      t.ok(await t.ask(by, "POST", `${url}/move`, { from: "drafts/in", to: "drafts2" }));
      t.ok(await t.ask(by, "POST", `${url}/move`, { from: "drafts2", to: "drafts/in" }));
      t.ok(await t.ask(by, "POST", `${url}/move`, { from: "way", to: "way/way" }));
      t.ok(await t.ask(by, "POST", `${url}/move`, { from: "drafts/way", to: "way" }));
    }
  });
});
