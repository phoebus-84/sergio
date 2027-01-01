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
import { existsSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { validateGatewayError } from "@studio/contracts/src/gateway-error.mjs";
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
