// ---------------------------------------------------------------------------
// What the hold on a cut stands on is a person's, through the gateway (ADR-0073)
// ---------------------------------------------------------------------------
// A held cut stands on its record (artifacts/cut-record.json) and on the
// operator's agent.mode (settings.yaml). With the agent's credential the
// file routes deleted the record, forged it, wrote `mode: free`, or deleted
// both and made the cut again: each released the hold the accept route keeps
// for a person. Every file route, and `PUT …/file/*`, now refuses the agent's
// credential those changes, 403 `operator`, and leaves the cut held; a
// person's credential is not refused, and the agent still edits the rest of
// settings.yaml.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import Fastify from "fastify";
import multipart from "@fastify/multipart";
import { mkdtemp, rm } from "node:fs/promises";
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { parse } from "yaml";
import { agentMode } from "@studio/contracts/src/agent-mode.mjs";
import { validateLevelFiles } from "@studio/contracts/src/level-files.mjs";
import { createFilm, createScene, createShot, cutPath, editCut, readCutRecord, recordPath, shotUnit } from "@studio/film";
import { registerFilmRoutes } from "../src/routes/films.js";
import { registerWorkspaceFileRoutes } from "../src/routes/workspace-files.js";
import { registerEditorRoutes, registerChannelFileRoutes, registerSeriesFileRoutes } from "../src/routes/editor.js";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const OPERATOR = { "x-test-principal": "operator" };
const SHOT = "/api/films/tide/units/010-shore/010-sky";
const SHOT_LEVEL = "/api/channels/tide/series/010-shore/episodes/010-sky";
const CHANNEL_LEVEL = "/api/channels/tide";
const REF = shotUnit("tide", "010-shore", "010-sky");
const LEVELS = [
  ["channel", "/api/channels/:channel"],
  ["series", "/api/channels/:channel/series/:series"],
  ["episode", "/api/channels/:channel/series/:series/episodes/:episode"],
] as const;

/** A film whose shot's cut a person locked a clip of, then changed against the lock as a shell would: held. */
async function held(settings?: string) {
  const root = await mkdtemp(join(tmpdir(), "gw-operator-files-"));
  roots.push(root);
  createFilm(root, { slug: "tide", title: "Tide", format: { id: "tiny-24", width: 160, height: 90, fps: 24 } });
  createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
  createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
  if (settings !== undefined) writeFileSync(join(root, "tide", "settings.yaml"), settings);
  editCut(root, REF, [
    { op: "add-clip", track: "v1", clip: { id: "held", source: { color: "#101820" }, duration: 24, locked: true } },
    { op: "add-clip", track: "v1", clip: { id: "free", source: { color: "#203050" }, duration: 24 } },
  ], { editor: "person" });
  const app = Fastify();
  app.decorateRequest("principal", "agent");
  app.addHook("preHandler", async (request) => {
    request.principal = request.headers["x-test-principal"] === "operator" ? "operator" : "agent";
  });
  await app.register(multipart);
  registerFilmRoutes(app, { root });
  for (const [level, prefix] of LEVELS) registerWorkspaceFileRoutes(app, { root, level, prefix });
  registerEditorRoutes(app, { root });
  registerChannelFileRoutes(app, root);
  registerSeriesFileRoutes(app, root);
  await app.ready();

  const file = cutPath(root, REF);
  const against = (duration = 12) => {
    const cut = JSON.parse(readFileSync(file, "utf-8"));
    cut.tracks[0].clips.find((c: { id: string }) => c.id === "held").duration = duration;
    return JSON.stringify(cut, null, 2);
  };
  writeFileSync(file, against());
  const view = async () => (await app.inject({ method: "GET", url: `${SHOT}/cut` })).json();
  expect((await view()).outside).toMatchObject({ held: true, mode: "guarded" });
  const record = readFileSync(recordPath(root, REF), "utf-8");
  /** Refused 403 `operator` by the file routes' schema, and the cut still held, its record as it was. */
  const refused = async (res: { statusCode: number; json: () => unknown; body: string }, what: string) => {
    expect(res.statusCode, `${what}: ${res.body}`).toBe(403);
    expect(validateLevelFiles("FileRefusal", res.json()), what).toEqual([]);
    expect((await view()).outside, what).toMatchObject({ held: true, mode: "guarded" });
    expect(readFileSync(recordPath(root, REF), "utf-8"), what).toBe(record);
  };
  return { app, root, file, against, view, refused, record };
}

const upload = (name: string, content: string, dir = "") => {
  const boundary = "----operator-files";
  const field = dir ? `--${boundary}\r\nContent-Disposition: form-data; name="dir"\r\n\r\n${dir}\r\n` : "";
  return {
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    payload: `${field}--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: application/json\r\n\r\n${content}\r\n--${boundary}--\r\n`,
  };
};

describe("the agent's credential cannot touch what a held cut stands on", () => {
  it("its record: not deleted, written, made, uploaded, moved from or to, restored, or deleted with its folder", async () => {
    const { app, root, refused } = await held();
    const rel = "artifacts/cut-record.json";
    await refused(await app.inject({ method: "DELETE", url: `${SHOT_LEVEL}/files?path=${rel}` }), "delete");
    const forged = JSON.stringify({ ...readCutRecord(root, REF)!, hash: "0".repeat(64) });
    await refused(await app.inject({ method: "PUT", url: `${SHOT_LEVEL}/files`, payload: { path: rel, content: forged } }), "PUT files at the shot");
    await refused(await app.inject({ method: "PUT", url: `/api/channels/tide/series/010-shore/files`, payload: { path: `shots/010-sky/${rel}`, content: forged } }), "PUT files at the scene");
    await refused(await app.inject({ method: "PUT", url: `${CHANNEL_LEVEL}/files`, payload: { path: `scenes/010-shore/shots/010-sky/${rel}`, content: forged } }), "PUT files at the film");
    await refused(await app.inject({ method: "PUT", url: `${SHOT_LEVEL}/file/${rel}`, payload: { content: forged } }), "PUT file/* at the shot");
    await refused(await app.inject({ method: "PUT", url: `/api/channels/tide/series/010-shore/file/shots/010-sky/${rel}`, payload: { content: forged } }), "PUT file/* at the scene");
    await refused(await app.inject({ method: "PUT", url: `${CHANNEL_LEVEL}/file/scenes/010-shore/shots/010-sky/${rel}`, payload: { content: forged } }), "PUT file/* at the film");
    await refused(await app.inject({ method: "PUT", url: `${CHANNEL_LEVEL}/file/artifacts/cut-record.json`, payload: { content: forged } }), "the film's own record");
    await refused(await app.inject({ method: "POST", url: `${SHOT_LEVEL}/move`, payload: { from: rel, to: "artifacts/old-record.json" } }), "moved away");
    await refused(await app.inject({ method: "POST", url: `${SHOT_LEVEL}/move`, payload: { from: "artifacts", to: "kept" } }), "its folder moved away");
    await refused(await app.inject({ method: "DELETE", url: `${SHOT_LEVEL}/files?path=artifacts&recursive=true` }), "its folder deleted");
    await refused(await app.inject({ method: "POST", url: `${SHOT_LEVEL}/upload`, ...upload("cut-record.json", forged, "artifacts") }), "uploaded");
    // A person moves it away and keeps a copy; the agent may not put either back.
    expect((await app.inject({ method: "POST", url: `${SHOT_LEVEL}/move`, headers: OPERATOR, payload: { from: rel, to: "x/cut-record.json" } })).statusCode).toBe(200);
    expect(existsSync(recordPath(root, REF))).toBe(false);
  });

  it("its record, when a person removed it: not made, moved in or restored by the agent", async () => {
    const { app, root, view } = await held();
    const rel = "artifacts/cut-record.json";
    const text = readFileSync(recordPath(root, REF), "utf-8");
    const removed = await app.inject({ method: "DELETE", url: `${SHOT_LEVEL}/files?path=${rel}`, headers: OPERATOR });
    expect(removed.statusCode, removed.body).toBe(200);
    const notMade = async (res: { statusCode: number; json: () => unknown; body: string }, what: string) => {
      expect(res.statusCode, `${what}: ${res.body}`).toBe(403);
      expect(validateLevelFiles("FileRefusal", res.json()), what).toEqual([]);
      expect(existsSync(recordPath(root, REF)), what).toBe(false);
    };
    await notMade(await app.inject({ method: "POST", url: `${SHOT_LEVEL}/files`, payload: { path: rel, content: text } }), "made");
    expect((await app.inject({ method: "POST", url: `${SHOT_LEVEL}/files`, payload: { path: "x/cut-record.json", content: text } })).statusCode).toBe(201);
    await notMade(await app.inject({ method: "POST", url: `${SHOT_LEVEL}/move`, payload: { from: "x/cut-record.json", to: rel } }), "moved in");
    // A file of that name anywhere else is no record: the agent's to move.
    expect((await app.inject({ method: "POST", url: `${SHOT_LEVEL}/move`, payload: { from: "x", to: "artifacts/x" } })).statusCode).toBe(200);
    expect((await app.inject({ method: "POST", url: `${SHOT_LEVEL}/move`, payload: { from: "artifacts/x", to: "x" } })).statusCode).toBe(200);
    const kept = (await app.inject({ method: "GET", url: `${SHOT_LEVEL}/revisions?path=${rel}` })).json().revisions;
    expect(kept.length).toBeGreaterThan(0);
    await notMade(await app.inject({ method: "POST", url: `${SHOT_LEVEL}/revisions/restore`, payload: { path: rel, id: kept[0].id } }), "restored");
    // Nothing to compare with: the cut is not held, and it is the person's doing.
    expect((await view()).outside).toBeNull();
  });

  it("the operator's mode: refused a settings.yaml that changes it, by any route; another setting is the agent's to write", async () => {
    const { app, refused, view } = await held("sheet:\n  columns: 5\n");
    const free = "agent:\n  mode: free\n";
    await refused(await app.inject({ method: "PUT", url: `${CHANNEL_LEVEL}/files`, payload: { path: "settings.yaml", content: free } }), "PUT files");
    await refused(await app.inject({ method: "PUT", url: `${CHANNEL_LEVEL}/file/settings.yaml`, payload: { content: free } }), "PUT file/*");
    await refused(await app.inject({ method: "POST", url: `${CHANNEL_LEVEL}/upload`, ...upload("settings.yaml", free) }), "uploaded");

    // Leaving the mode as it is: the agent's.
    const other = await app.inject({ method: "PUT", url: `${CHANNEL_LEVEL}/files`, payload: { path: "settings.yaml", content: "sheet:\n  columns: 6\nagent:\n  mode: guarded\n" } });
    expect(other.statusCode, other.body).toBe(200);
    // Now that it says guarded, removing it (the default is guarded too) changes nothing either.
    expect((await app.inject({ method: "POST", url: `${CHANNEL_LEVEL}/move`, payload: { from: "settings.yaml", to: "old-settings.yaml" } })).statusCode).toBe(200);
    // Moving a free one in is a change.
    expect((await app.inject({ method: "PUT", url: `${CHANNEL_LEVEL}/files`, payload: { path: "notes/ready.yaml", content: free } })).statusCode).toBe(200);
    await refused(await app.inject({ method: "POST", url: `${CHANNEL_LEVEL}/move`, payload: { from: "notes/ready.yaml", to: "settings.yaml" } }), "moved in");
    // A settings.yaml in a folder that is no level's is a level's again when a person puts the folder back.
    await refused(await app.inject({ method: "PUT", url: `${CHANNEL_LEVEL}/files`, payload: { path: "notes/settings.yaml", content: free } }), "in any folder");
    expect((await view()).outside).toMatchObject({ held: true, mode: "guarded" });

    // A person chooses the mode.
    const byPerson = await app.inject({ method: "PUT", url: `${CHANNEL_LEVEL}/files`, headers: OPERATOR, payload: { path: "settings.yaml", content: free } });
    expect(byPerson.statusCode, byPerson.body).toBe(200);
    expect((await view()).outside).toMatchObject({ held: false, mode: "free" });
    // And the agent may not take it back, by a delete or a restore.
    const del = await app.inject({ method: "DELETE", url: `${CHANNEL_LEVEL}/files?path=settings.yaml` });
    expect(del.statusCode, del.body).toBe(403);
    const kept = (await app.inject({ method: "GET", url: `${CHANNEL_LEVEL}/revisions?path=settings.yaml` })).json().revisions;
    const restore = await app.inject({ method: "POST", url: `${CHANNEL_LEVEL}/revisions/restore`, payload: { path: "settings.yaml", id: kept[0].id } });
    expect(restore.statusCode, restore.body).toBe(403);
    expect(validateLevelFiles("FileRefusal", restore.json())).toEqual([]);
    expect((await view()).outside).toMatchObject({ mode: "free" });
  });

  it("a person's credential is refused none of it", async () => {
    const { app, root, view } = await held();
    const rel = "artifacts/cut-record.json";
    const text = readFileSync(recordPath(root, REF), "utf-8");
    for (const [what, res] of [
      ["PUT", await app.inject({ method: "PUT", url: `${SHOT_LEVEL}/files`, headers: OPERATOR, payload: { path: rel, content: text } })],
      ["PUT file/*", await app.inject({ method: "PUT", url: `${SHOT_LEVEL}/file/${rel}`, headers: OPERATOR, payload: { content: text } })],
      ["delete", await app.inject({ method: "DELETE", url: `${SHOT_LEVEL}/files?path=${rel}`, headers: OPERATOR })],
      ["made", await app.inject({ method: "POST", url: `${SHOT_LEVEL}/files`, headers: OPERATOR, payload: { path: rel, content: text } })],
    ] as const) expect(res.statusCode, `${what}: ${res.body}`).toBeLessThan(300);
    expect((await view()).outside).toMatchObject({ held: true });
  });
});

describe("names that differ only by case are the same file on a disk that does not tell them apart (macOS)", () => {
  it("refuses the agent a settings.yaml or a record spelt in another case, by every route; a person is refused none", async () => {
    const { app } = await held();
    const free = "agent:\n  mode: free\n";
    const forged = JSON.stringify({ hash: "0".repeat(64) });
    const writes = (who: Record<string, string>) => [
      ...["SETTINGS.YAML", "Settings.yaml"].flatMap((name) => [
        [`PUT ${name}`, { method: "PUT" as const, url: `${CHANNEL_LEVEL}/files`, headers: who, payload: { path: name, content: free } }],
        [`create ${name}`, { method: "POST" as const, url: `${CHANNEL_LEVEL}/files`, headers: who, payload: { path: `made/../${name}`, content: free } }],
        [`file/* ${name}`, { method: "PUT" as const, url: `${CHANNEL_LEVEL}/file/${name}`, headers: who, payload: { content: free } }],
        [`upload ${name}`, { method: "POST" as const, url: `${CHANNEL_LEVEL}/upload`, ...upload(name, free), headers: { ...who, ...upload(name, free).headers } }],
      ]),
      ...["artifacts/CUT-RECORD.json", "ARTIFACTS/cut-record.json"].flatMap((name) => [
        [`PUT ${name}`, { method: "PUT" as const, url: `${SHOT_LEVEL}/files`, headers: who, payload: { path: name, content: forged } }],
        [`create ${name}`, { method: "POST" as const, url: `${SHOT_LEVEL}/files`, headers: who, payload: { path: name, content: forged } }],
        [`file/* ${name}`, { method: "PUT" as const, url: `${SHOT_LEVEL}/file/${name}`, headers: who, payload: { content: forged } }],
        [`upload ${name}`, { method: "POST" as const, url: `${SHOT_LEVEL}/upload`, ...upload(name.split("/")[1]!, forged, name.split("/")[0]), headers: { ...who, ...upload(name.split("/")[1]!, forged, name.split("/")[0]).headers } }],
      ]),
    ] as const;
    for (const [what, request] of writes({})) {
      const res = await app.inject(request);
      expect(res.statusCode, `the agent, ${what}: ${res.body}`).toBe(403);
      expect(validateLevelFiles("FileRefusal", res.json()), what).toEqual([]);
    }
    for (const [what, request] of writes(OPERATOR)) {
      const res = await app.inject(request);
      // A create of a file a person already made answers 409: it is not refused.
      expect([200, 201, 409], `a person, ${what}: ${res.body}`).toContain(res.statusCode);
      expect(res.statusCode, what).not.toBe(403);
    }
  });
});

describe("a unit that travels or goes whole takes its cut and its record with it", () => {
  const SCENE_LEVEL = "/api/channels/tide/series/010-shore";
  const cutOf = async (app: Awaited<ReturnType<typeof held>>["app"], shot: string) =>
    (await app.inject({ method: "GET", url: `/api/films/tide/units/010-shore/${shot}/cut` })).json();

  it("the agent renames a shot's folder: its cut is still held where it went", async () => {
    const { app } = await held();
    const res = await app.inject({ method: "POST", url: `${SCENE_LEVEL}/move`, payload: { from: "shots/010-sky", to: "shots/020-sky" } });
    expect(res.statusCode, res.body).toBe(200);
    expect((await cutOf(app, "020-sky")).outside).toMatchObject({ held: true });
  });

  it("the agent renames a shot's folder whose cut is not held: not held where it went", async () => {
    const { app } = await held();
    expect((await app.inject({ method: "POST", url: `${SHOT}/cut/accept`, headers: OPERATOR })).statusCode).toBe(200);
    const res = await app.inject({ method: "POST", url: `${SCENE_LEVEL}/move`, payload: { from: "shots/010-sky", to: "shots/020-sky" } });
    expect(res.statusCode, res.body).toBe(200);
    expect((await cutOf(app, "020-sky")).outside).toBeNull();
  });

  it("the agent deletes a shot's folder, as before; its artifacts folder alone is not the agent's to move or delete", async () => {
    const { app, refused } = await held();
    await refused(await app.inject({ method: "POST", url: `${SHOT_LEVEL}/move`, payload: { from: "artifacts", to: "kept" } }), "artifacts moved alone");
    await refused(await app.inject({ method: "DELETE", url: `${SHOT_LEVEL}/files?path=artifacts&recursive=true` }), "artifacts deleted alone");
    const res = await app.inject({ method: "DELETE", url: `${SCENE_LEVEL}/files?path=shots/010-sky&recursive=true` });
    expect(res.statusCode, res.body).toBe(200);
  });
});

describe("a person's file is known by what it is, whatever name reaches it", () => {
  const free = "agent:\n  mode: free\n";
  type App = Awaited<ReturnType<typeof held>>["app"];
  const put = (app: App, level: string, path: string, content: string, headers: Record<string, string> = {}) =>
    app.inject({ method: "PUT", url: `${level}/files`, headers, payload: { path, content } });

  /** The film's settings.yaml, kept by a person as a link to shared/common.yaml. */
  const linked = async (text: string | null) => {
    const made = await held();
    const film = join(made.root, "tide");
    rmSync(join(film, "settings.yaml"));
    mkdirSync(join(film, "shared"));
    if (text !== null) writeFileSync(join(film, "shared", "common.yaml"), text);
    symlinkSync(join("shared", "common.yaml"), join(film, "settings.yaml"));
    return { ...made, film };
  };

  it("settings kept through a link: refused the mode by either name, by every route; another setting is the agent's by either", async () => {
    const { app, film, refused } = await linked("sheet:\n  columns: 5\n");
    for (const path of ["settings.yaml", "shared/common.yaml"]) {
      await refused(await put(app, CHANNEL_LEVEL, path, free), `PUT files ${path}`);
      await refused(await app.inject({ method: "PUT", url: `${CHANNEL_LEVEL}/file/${path}`, payload: { content: free } }), `PUT file/* ${path}`);
    }
    await refused(await app.inject({ method: "POST", url: `${CHANNEL_LEVEL}/upload`, ...upload("common.yaml", free, "shared") }), "uploaded where the link leads");
    for (const path of ["settings.yaml", "shared/common.yaml"]) {
      const other = await put(app, CHANNEL_LEVEL, path, `sheet:\n  columns: 6\n# ${path}\n`);
      expect(other.statusCode, other.body).toBe(200);
    }
    expect(lstatSync(join(film, "settings.yaml")).isSymbolicLink()).toBe(true);
    expect((await put(app, CHANNEL_LEVEL, "shared/common.yaml", free, OPERATOR)).statusCode).toBe(200);
  });

  it("settings whose link leads to nothing yet: refused what would be made there", async () => {
    const { app, film, refused } = await linked(null);
    const make = (path: string) => app.inject({ method: "POST", url: `${CHANNEL_LEVEL}/files`, payload: { path, content: free } });
    await refused(await make("settings.yaml"), "made through the link");
    await refused(await make("shared/common.yaml"), "made where it leads");
    expect((await make("notes/common.yaml")).statusCode).toBe(201);
    const move = (from: string, to: string) => app.inject({ method: "POST", url: `${CHANNEL_LEVEL}/move`, payload: { from, to } });
    await refused(await move("notes/common.yaml", "shared/common.yaml"), "a file moved there");
    rmSync(join(film, "shared"), { recursive: true });
    await refused(await move("notes", "shared"), "a folder moved there");
  });

  it("settings that say free where a link leads: refused what takes them away", async () => {
    const { app, film, view } = await linked(free);
    const still = async (res: { statusCode: number; json: () => unknown; body: string }, what: string) => {
      expect(res.statusCode, `${what}: ${res.body}`).toBe(403);
      expect(validateLevelFiles("FileRefusal", res.json()), what).toEqual([]);
      expect((await view()).outside, what).toMatchObject({ mode: "free" });
    };
    const gone = (path: string) => app.inject({ method: "DELETE", url: `${CHANNEL_LEVEL}/files?path=${path}&recursive=true` });
    await still(await gone("shared/common.yaml"), "the file deleted");
    await still(await gone("shared"), "its folder deleted");
    await still(await gone("settings.yaml"), "the link deleted");
    await still(await app.inject({ method: "POST", url: `${CHANNEL_LEVEL}/move`, payload: { from: "shared", to: "elsewhere" } }), "its folder moved");
    expect(readFileSync(join(film, "settings.yaml"), "utf-8")).toBe(free);
  });

  it("a series' settings that lead to its channel's folder, by the channel's route", async () => {
    const { app, root } = await held();
    mkdirSync(join(root, "harbour", "series", "boats", "episodes"), { recursive: true });
    mkdirSync(join(root, "harbour", "shared"));
    writeFileSync(join(root, "harbour", "shared", "common.yaml"), "# none\n");
    symlinkSync("../../shared/common.yaml", join(root, "harbour", "series", "boats", "settings.yaml"));
    const res = await put(app, "/api/channels/harbour", "shared/common.yaml", free);
    expect(res.statusCode, res.body).toBe(403);
    expect(readFileSync(join(root, "harbour", "shared", "common.yaml"), "utf-8")).toBe("# none\n");
  });

  it("a cut's record whose shot, or whose folder, is kept through a link: refused by the name of where it is kept", async () => {
    for (const [what, inside, name] of [
      ["the shot", "scenes/010-shore/shots/010-sky", "store/artifacts/cut-record.json"],
      ["its artifacts", "scenes/010-shore/shots/010-sky/artifacts", "store/cut-record.json"],
    ] as const) {
      const { app, root, refused, record } = await held();
      const film = join(root, "tide");
      renameSync(join(film, inside), join(film, "store"));
      symlinkSync(join(film, "store"), join(film, inside));
      await refused(await put(app, CHANNEL_LEVEL, name, "{}"), `${what}: written`);
      await refused(await app.inject({ method: "DELETE", url: `${CHANNEL_LEVEL}/files?path=${name}` }), `${what}: deleted`);
      await refused(await put(app, SHOT_LEVEL, "artifacts/cut-record.json", "{}"), `${what}: by its own name`);
      expect(readFileSync(join(film, name), "utf-8")).toBe(record);
      // A file beside it is nobody's.
      expect((await put(app, CHANNEL_LEVEL, "store/notes.md", "notes")).statusCode).toBe(200);
    }
  });

  it("a unit renamed with what its own links lead to is the agent's to rename; its folder, a link, alone is not to take away", async () => {
    const { app, root, refused, record } = await held();
    const shot = join(root, "tide", "scenes", "010-shore", "shots", "010-sky");
    renameSync(join(shot, "artifacts"), join(shot, "kept"));
    symlinkSync("kept", join(shot, "artifacts"));
    const SCENE_LEVEL = "/api/channels/tide/series/010-shore";
    await refused(await app.inject({ method: "POST", url: `${SHOT_LEVEL}/move`, payload: { from: "artifacts", to: "old" } }), "the link moved");
    await refused(await app.inject({ method: "DELETE", url: `${SHOT_LEVEL}/files?path=artifacts` }), "the link deleted");
    await refused(await app.inject({ method: "POST", url: `${SHOT_LEVEL}/move`, payload: { from: "kept", to: "old" } }), "where it leads moved");
    const res = await app.inject({ method: "POST", url: `${SCENE_LEVEL}/move`, payload: { from: "shots/010-sky", to: "shots/020-sky" } });
    expect(res.statusCode, res.body).toBe(200);
    expect(readFileSync(join(shot, "..", "020-sky", "artifacts", "cut-record.json"), "utf-8")).toBe(record);
  });

  it("a name some disk takes for it: another letter that folds to its own, a dot or a space after it; `..` too", async () => {
    const { app, refused } = await held();
    for (const path of ["\u017fettings.yaml", "settings.yaml.", "settings.yaml ", "settings.yaml. .", "settings.yaml::$DATA", "x/../settings.yaml"]) {
      await refused(await put(app, CHANNEL_LEVEL, path, free), JSON.stringify(path));
    }
    for (const path of ["artifacts/cut-record.json.", "artifacts /cut-record.json", "artifact\u017f/cut-record.json"]) {
      await refused(await put(app, SHOT_LEVEL, path, "{}"), JSON.stringify(path));
    }
    expect((await put(app, CHANNEL_LEVEL, "settings.yaml.md", free)).statusCode).toBe(200);
    expect((await put(app, CHANNEL_LEVEL, "\u017fettings.yaml.", free, OPERATOR)).statusCode).toBe(200);
  });
});

describe("a move or a delete is judged by what every name of a person's file would then lead to", () => {
  const free = "agent:\n  mode: free\n";
  const guarded = "agent:\n  mode: guarded\n";
  type App = Awaited<ReturnType<typeof held>>["app"];
  type Answer = { statusCode: number; json: () => unknown; body: string };
  const HARBOUR = "/api/channels/harbour";
  const put = (app: App, level: string, path: string, content: string, headers: Record<string, string> = {}) =>
    app.inject({ method: "PUT", url: `${level}/files`, headers, payload: { path, content } });
  const make = (app: App, level: string, path: string, content: string) => app.inject({ method: "POST", url: `${level}/files`, payload: { path, content } });
  const move = (app: App, level: string, from: string, to: string, headers: Record<string, string> = {}) =>
    app.inject({ method: "POST", url: `${level}/move`, headers, payload: { from, to } });
  const gone = (app: App, level: string, path: string) => app.inject({ method: "DELETE", url: `${level}/files?path=${path}&recursive=true` });
  const no = (res: Answer, what: string) => {
    expect(res.statusCode, `${what}: ${res.body}`).toBe(403);
    expect(validateLevelFiles("FileRefusal", res.json()), what).toEqual([]);
  };

  /** A channel that says free, and a series of it whose settings, three links away, say guarded. */
  const chained = async () => {
    const made = await held();
    const channel = join(made.root, "harbour");
    const series = join(channel, "series", "boats");
    mkdirSync(join(series, "episodes"), { recursive: true });
    for (const folder of ["one", "two", "end"]) mkdirSync(join(channel, folder));
    writeFileSync(join(channel, "settings.yaml"), free);
    writeFileSync(join(channel, "end", "real.yaml"), guarded);
    symlinkSync("../../one/a.yaml", join(series, "settings.yaml"));
    symlinkSync("../two/b.yaml", join(channel, "one", "a.yaml"));
    symlinkSync("../end/real.yaml", join(channel, "two", "b.yaml"));
    return { ...made, channel, series, said: () => readFileSync(join(series, "settings.yaml"), "utf-8") };
  };

  it("a link in the middle of the way to a series' settings, or a folder that holds it: neither taken away nor moved", async () => {
    const { app, said } = await chained();
    for (const path of ["one/a.yaml", "two/b.yaml", "one", "two", "end", "end/real.yaml", "series/boats/settings.yaml"]) {
      no(await gone(app, HARBOUR, path), `${path} deleted`);
      no(await move(app, HARBOUR, path, "elsewhere"), `${path} moved`);
      expect(said(), path).toBe(guarded);
    }
    for (const path of ["end/real.yaml", "two/b.yaml", "one/a.yaml"]) no(await put(app, HARBOUR, path, free), `${path} written`);
    // Beside them, the agent's.
    expect((await put(app, HARBOUR, "two/notes.md", "notes")).statusCode).toBe(200);
    expect((await move(app, HARBOUR, "two/notes.md", "one/notes.md")).statusCode).toBe(200);
    expect((await gone(app, HARBOUR, "one/notes.md")).statusCode).toBe(200);
    expect((await move(app, HARBOUR, "one/a.yaml", "elsewhere", OPERATOR)).statusCode).toBe(200);
  });

  it("a middle that is missing: neither a folder, nor a link to a file or to a folder, is put in its place", async () => {
    const { app, root, channel } = await chained();
    const settings = join(channel, "settings.yaml");
    rmSync(settings);
    symlinkSync("missing/common.yaml", settings);
    mkdirSync(join(channel, "mine"));
    writeFileSync(join(channel, "mine", "common.yaml"), free);
    symlinkSync(join(channel, "mine"), join(channel, "way"));
    symlinkSync(join(channel, "mine", "common.yaml"), join(channel, "way.yaml"));
    no(await move(app, HARBOUR, "mine", "missing"), "a folder");
    no(await move(app, HARBOUR, "way", "missing"), "a link to a folder");
    mkdirSync(join(channel, "missing"));
    no(await move(app, HARBOUR, "way.yaml", "missing/common.yaml"), "a link to a file");
    expect(existsSync(settings)).toBe(false);
    expect(existsSync(join(root, "harbour", "way"))).toBe(true);
  });

  it("a link to a folder moved where a series is read, whose settings say free", async () => {
    const { app, channel } = await chained();
    writeFileSync(join(channel, "settings.yaml"), "# none\n");
    mkdirSync(join(channel, "made"));
    writeFileSync(join(channel, "made", "settings.yaml"), free);
    symlinkSync(join(channel, "made"), join(channel, "way"));
    no(await move(app, HARBOUR, "way", "series/new"), "the link");
    no(await move(app, HARBOUR, "made", "series/new"), "the folder");
    expect(existsSync(join(channel, "series", "new"))).toBe(false);
  });

  it("a cut's record at the end of a chain: held to it whichever link is taken; none is put where there is none", async () => {
    const { app, root, refused, record } = await held();
    const film = join(root, "tide");
    const artifacts = join(film, "scenes", "010-shore", "shots", "010-sky", "artifacts");
    mkdirSync(join(film, "a"));
    mkdirSync(join(film, "b"));
    renameSync(artifacts, join(film, "b", "end"));
    symlinkSync(join(film, "a", "middle"), artifacts);
    symlinkSync("../b/end", join(film, "a", "middle"));
    for (const path of ["a/middle", "a", "b", "b/end", "b/end/cut-record.json"]) {
      await refused(await gone(app, CHANNEL_LEVEL, path), `${path} deleted`);
      await refused(await move(app, CHANNEL_LEVEL, path, "elsewhere"), `${path} moved`);
    }
    await refused(await put(app, CHANNEL_LEVEL, "b/end/cut-record.json", "{}"), "written");
    // Another unit with no artifacts yet: a folder, or a link to one, that holds a record of the agent's.
    createShot(root, { film: "tide", scene: "010-shore", slug: "020-sea", title: "The sea", source: "generated" });
    rmSync(join(film, "scenes", "010-shore", "shots", "020-sea", "artifacts"), { recursive: true });
    mkdirSync(join(film, "mine"));
    writeFileSync(join(film, "mine", "cut-record.json"), record);
    symlinkSync(join(film, "mine"), join(film, "way"));
    no(await move(app, CHANNEL_LEVEL, "way", "scenes/010-shore/shots/020-sea/artifacts"), "a link moved in");
    no(await move(app, CHANNEL_LEVEL, "mine", "scenes/010-shore/shots/020-sea/artifacts"), "a folder moved in");
  });

  it("a new record of a reference picture, by the other name of its folder", async () => {
    const { app, root } = await held();
    const film = join(root, "tide");
    rmSync(join(film, "references"), { recursive: true, force: true });
    mkdirSync(join(film, "kept"));
    symlinkSync("kept", join(film, "references"));
    no(await make(app, CHANNEL_LEVEL, "kept/x.reference.json", "{}"), "made");
    no(await put(app, CHANNEL_LEVEL, "kept/x.reference.json", "{}"), "written");
    writeFileSync(join(film, "x.json"), "{}");
    no(await move(app, CHANNEL_LEVEL, "x.json", "kept/x.reference.json"), "moved in");
    expect((await make(app, CHANNEL_LEVEL, "kept/x.md", "a picture's notes")).statusCode).toBe(201);
    writeFileSync(join(film, "kept", "y.reference.json"), "{}");
    no(await gone(app, CHANNEL_LEVEL, "kept/y.reference.json"), "deleted");
    no(await gone(app, CHANNEL_LEVEL, "references"), "the link taken away");
  });

  it("settings restored by the name of where they are kept", async () => {
    const { app, root } = await held();
    const film = join(root, "tide");
    rmSync(join(film, "settings.yaml"));
    mkdirSync(join(film, "shared"));
    writeFileSync(join(film, "shared", "common.yaml"), free);
    symlinkSync("shared/common.yaml", join(film, "settings.yaml"));
    expect((await put(app, CHANNEL_LEVEL, "settings.yaml", "# none\n", OPERATOR)).statusCode).toBe(200);
    const { revisions } = (await app.inject({ method: "GET", url: `${CHANNEL_LEVEL}/revisions?path=shared/common.yaml` })).json();
    for (const path of ["shared/common.yaml", "settings.yaml"]) {
      no(await app.inject({ method: "POST", url: `${CHANNEL_LEVEL}/revisions/restore`, payload: { path, id: revisions[0].id } }), path);
    }
  });

  it("another name of a person's file, which nothing is read by, is anyone's to move or take away", async () => {
    const { app, root, refused } = await held();
    const film = join(root, "tide");
    symlinkSync("settings.yaml", join(film, "alias.yaml"));
    symlinkSync(join(film, "scenes", "010-shore", "shots", "010-sky", "artifacts"), join(film, "look"));
    await refused(await put(app, CHANNEL_LEVEL, "alias.yaml", free), "written through");
    await refused(await put(app, CHANNEL_LEVEL, "look/cut-record.json", "{}"), "written through a folder's");
    expect((await move(app, CHANNEL_LEVEL, "alias.yaml", "other.yaml")).statusCode).toBe(200);
    expect((await gone(app, CHANNEL_LEVEL, "other.yaml")).statusCode).toBe(200);
    expect((await gone(app, CHANNEL_LEVEL, "look")).statusCode).toBe(200);
    expect((await put(app, CHANNEL_LEVEL, "settings.yaml", free, OPERATOR)).statusCode).toBe(200);
    symlinkSync("settings.yaml", join(film, "alias.yaml"));
    expect((await gone(app, CHANNEL_LEVEL, "alias.yaml")).statusCode).toBe(200);
    expect(existsSync(join(film, "settings.yaml"))).toBe(true);
  });

  it("a shot with a cut's record leaves its place for no place that is none: not itself, nor its scenes, nor what makes the film one", async () => {
    const { app, root, refused, record } = await held();
    const shot = "scenes/010-shore/shots/010-sky";
    for (const from of [shot, "scenes/010-shore/shots", "scenes/010-shore", "scenes", "film.yaml"]) await refused(await move(app, CHANNEL_LEVEL, from, "work"), `${from} moved away`);
    await refused(await move(app, CHANNEL_LEVEL, shot, "scenes/010-shore/shots/_kept"), "to a name no level has");
    await refused(await move(app, CHANNEL_LEVEL, shot, "scenes/020-sky"), "where a scene is read");
    await refused(await gone(app, CHANNEL_LEVEL, "film.yaml"), "film.yaml deleted");
    expect(readFileSync(recordPath(root, REF), "utf-8")).toBe(record);
    // Level to level, whoever asks; and anywhere, a person.
    for (const [headers, from, to] of [[{}, shot, "scenes/010-shore/shots/020-sky"], [OPERATOR, "scenes/010-shore/shots/020-sky", shot], [{}, "scenes/010-shore", "scenes/020-shore"], [OPERATOR, "scenes/020-shore", "work"]] as const) {
      const res = await move(app, CHANNEL_LEVEL, from, to, headers);
      expect(res.statusCode, `${from} to ${to}: ${res.body}`).toBe(200);
    }
    // One with no record of a cut is the agent's to set aside.
    createScene(root, { film: "tide", slug: "030-dusk", title: "Dusk" });
    expect((await move(app, CHANNEL_LEVEL, "scenes/030-dusk", "later")).statusCode).toBe(200);
  });

  const shot = "scenes/010-shore/shots/010-sky";
  const forged = (record: string) => JSON.stringify({ ...JSON.parse(record), hash: "0".repeat(64) });
  const ok = (res: Answer, what: string) => expect(res.statusCode, `${what}: ${res.body}`).toBeLessThan(300);

  it("a folder is moved where a shot is read by the agent only with nothing of a person's or the engine's in it", async () => {
    const { app, view, record, root } = await held();
    for (const [path, content] of [["bag/shot.yaml", "slug: 010-sky\n"], ["bag/artifacts/cut.json", "{}"]] as const) ok(await put(app, CHANNEL_LEVEL, path, content), path);
    no(await put(app, CHANNEL_LEVEL, "bag/artifacts/cut-record.json", forged(record)), "a record, in a folder that may be a unit again (ADR-0116)");
    ok(await put(app, CHANNEL_LEVEL, "bag/artifacts/cut-record.json", forged(record), OPERATOR), "by a person");
    ok(await move(app, CHANNEL_LEVEL, shot, "scenes/010-shore/shots/090-old"), "level to level");
    no(await move(app, CHANNEL_LEVEL, "bag", shot), "a record of its own");
    expect(existsSync(join(root, "tide", shot))).toBe(false);
    // Nor by two steps, or in a scene, or with the scenes.
    ok(await move(app, CHANNEL_LEVEL, "bag", "tray/shots/010-sky"), "where nothing is read");
    no(await move(app, CHANNEL_LEVEL, "tray", "scenes/030-c"), "in a scene");
    no(await move(app, CHANNEL_LEVEL, "tray/shots", "scenes/040-d/shots"), "by the folder of a scene's shots");
  });

  it("a folder with no record is the agent's to move where a shot is read; one with a journal, or a reference picture's record, is not", async () => {
    const { app, root } = await held();
    ok(await put(app, CHANNEL_LEVEL, "plain/shot.yaml", "slug: x\n"), "made");
    ok(await move(app, CHANNEL_LEVEL, "plain", "scenes/010-shore/shots/020-plain"), "nothing guarded in it");
    createScene(root, { film: "tide", slug: "030-dusk", title: "Dusk" });
    ok(await move(app, CHANNEL_LEVEL, "scenes/030-dusk", "later"), "set aside");
    no(await move(app, CHANNEL_LEVEL, "later", "scenes/030-dusk"), "its journal with it");
    ok(await move(app, CHANNEL_LEVEL, "later", "scenes/030-dusk", OPERATOR), "a person brings it back");
  });

  it("what makes a film of a channel is made, or taken away, by no agent: by any route, name or folder", async () => {
    const { app, root } = await chained();
    const settings = "series/boats/settings.yaml";
    const tries: [string, () => Promise<Answer>][] = [
      ["PUT files", () => put(app, HARBOUR, "film.yaml", "slug: harbour\n")],
      ["POST files", () => make(app, HARBOUR, "film.yaml", "")],
      ["a folder of that name", () => app.inject({ method: "POST", url: `${HARBOUR}/files`, payload: { path: "film.yaml", kind: "directory" } })],
      ["a file in a folder of that name", () => put(app, HARBOUR, "film.yaml/notes.md", "x")],
      ["PUT file/*", () => app.inject({ method: "PUT", url: `${HARBOUR}/file/film.yaml`, payload: { content: "x" } })],
      ["upload", () => app.inject({ method: "POST", url: `${HARBOUR}/upload`, ...upload("film.yaml", "x") })],
      ["another spelling", () => put(app, HARBOUR, "Film.YAML.", "x")],
      ["moved there", async () => { ok(await put(app, HARBOUR, "notes.md", "x"), "notes"); return move(app, HARBOUR, "notes.md", "film.yaml"); }],
    ];
    for (const [what, go] of tries) no(await go(), what);
    expect(existsSync(join(root, "harbour", "film.yaml"))).toBe(false);
    no(await put(app, HARBOUR, settings, free), "the settings are still held");
    no(await gone(app, CHANNEL_LEVEL, "film.yaml"), "taken away");
    // An episode's file of that name makes nothing.
    ok(await put(app, HARBOUR, "series/boats/film.yaml", "x"), "deeper");
    // A film's own, there already, is the agent's to write.
    ok(await put(app, CHANNEL_LEVEL, "film.yaml", readFileSync(join(root, "tide", "film.yaml"), "utf-8")), "a film's");
  });

  it("a project with nothing of a person's in it is made a film, or one no more, by a person alone; and a scene is not made a shot with its journal", async () => {
    const { app, root } = await held();
    mkdirSync(join(root, "quay", "series", "s", "episodes", "e"), { recursive: true });
    createFilm(root, { slug: "plain", title: "Plain" });
    const QUAY = "/api/channels/quay";
    ok(await put(app, QUAY, "notes.md", "x"), "notes");
    no(await move(app, QUAY, "notes.md", "film.yaml"), "moved there");
    no(await gone(app, "/api/channels/plain", "film.yaml"), "deleted");
    no(await move(app, "/api/channels/plain", "film.yaml", "old.yaml"), "moved away");
    ok(await move(app, "/api/channels/plain", "film.yaml", "old.yaml", OPERATOR), "by a person");
    createScene(root, { film: "tide", slug: "030-dusk", title: "Dusk" });
    no(await move(app, CHANNEL_LEVEL, "scenes/030-dusk", "scenes/010-shore/shots/030-dusk"), "to a place of another kind");
  });

  it("nothing is made where a link leads that leads to nothing yet, when it would be a person's file there", async () => {
    const { app, root, record } = await held();
    symlinkSync("../../../kept", join(root, "tide", "scenes", "010-shore", "shots", "050-far"));
    symlinkSync("../aside", join(root, "tide", "scenes", "060-far"));
    no(await put(app, CHANNEL_LEVEL, "kept/artifacts/cut-record.json", forged(record)), "a shot's");
    no(await put(app, CHANNEL_LEVEL, "aside/shots/x/artifacts/cut-record.json", forged(record)), "a shot's of a scene");
    ok(await put(app, CHANNEL_LEVEL, "kept/notes.md", "x"), "anything else");
    no(await put(app, CHANNEL_LEVEL, "kept/artifacts/cut-record.json", forged(record)), "there now");
    // A series kept elsewhere that has no settings yet.
    mkdirSync(join(root, "harbour", "series"), { recursive: true });
    mkdirSync(join(root, "harbour", "kept", "episodes"), { recursive: true });
    symlinkSync("../kept", join(root, "harbour", "series", "far"));
    no(await put(app, HARBOUR, "kept/settings.yaml", free), "a series' settings");
    mkdirSync(join(root, "quay", "series"), { recursive: true });
    symlinkSync("later/film", join(root, "quay", "film.yaml"));
    no(await put(app, "/api/channels/quay", "later/film", "x"), "what would make a film, by its link");
    no(await put(app, "/api/channels/quay", "later/film/x", "x"), "and by a folder there");
  });

  it("where levels are kept through a link, a level that is not there yet has a person's files too: not written, nor moved in", async () => {
    const { app, root, record } = await held();
    mkdirSync(join(root, "harbour", "all"), { recursive: true });
    symlinkSync("all", join(root, "harbour", "series"));
    mkdirSync(join(root, "tide", "acts"));
    renameSync(join(root, "tide", "scenes"), join(root, "tide", "acts", "own"));
    symlinkSync("acts/own", join(root, "tide", "scenes"));
    for (const path of ["all/new/settings.yaml", "series/new/settings.yaml"]) no(await put(app, HARBOUR, path, free), path);
    ok(await put(app, HARBOUR, "all/new/settings.yaml", "agent:\n  mode: guarded\n"), "that change no mode");
    ok(await put(app, HARBOUR, "mine.yaml", free), "mine");
    no(await move(app, HARBOUR, "mine.yaml", "all/other/settings.yaml"), "moved in");
    for (const path of ["acts/own/new/artifacts/cut-record.json", "acts/own/new/shots/x/artifacts/cut-record.json"]) no(await put(app, CHANNEL_LEVEL, path, forged(record)), path);
    ok(await put(app, CHANNEL_LEVEL, "mine.json", forged(record)), "mine");
    no(await move(app, CHANNEL_LEVEL, "mine.json", "acts/own/new/artifacts/cut-record.json"), "moved in");
  });

  it("settings set aside with their series are held where they are kept", async () => {
    const { app, root } = await held();
    mkdirSync(join(root, "harbour", "series", "s", "episodes"), { recursive: true });
    writeFileSync(join(root, "harbour", "series", "s", "settings.yaml"), "agent:\n  mode: strict\n");
    const aside = await move(app, HARBOUR, "series/s", "later");
    if (aside.statusCode < 300) {
      no(await put(app, HARBOUR, "later/settings.yaml", free), "its mode");
      ok(await put(app, HARBOUR, "later/settings.yaml", "agent:\n  mode: strict\nsheet:\n  columns: 4\n"), "the rest of it");
      ok(await move(app, HARBOUR, "later", "series/s"), "brought back");
    } else no(aside, "set aside");
  });

  it("a series' settings may say again the mode it is under", async () => {
    const { app, root } = await held();
    mkdirSync(join(root, "harbour", "series", "s", "episodes", "e"), { recursive: true });
    writeFileSync(join(root, "harbour", "settings.yaml"), free);
    ok(await put(app, `${HARBOUR}/series/s`, "settings.yaml", free), "what its channel says");
    no(await put(app, `${HARBOUR}/series/s`, "settings.yaml", "agent:\n  mode: guarded\n"), "another");
  });

  it("a mode written in a unit's own settings, where none is read, is a person's too; the rest of them, and the unit, are not", async () => {
    const { app, root } = await held();
    mkdirSync(join(root, "harbour", "series", "s", "episodes", "e"), { recursive: true });
    for (const [level, project, unit] of [[HARBOUR, "harbour", "series/s/episodes/e"], [CHANNEL_LEVEL, "tide", "scenes/010-shore"], [CHANNEL_LEVEL, "tide", "scenes/010-shore/shots/010-sky"]] as const) {
      no(await put(app, level, `${unit}/settings.yaml`, free), unit);
      no(await put(app, `/api/channels/${project}/series/${unit.split("/")[1]}`, `${unit.split("/").slice(2).join("/")}${unit.split("/").length > 2 ? "/" : ""}settings.yaml`, free), `${unit}, at the level above`);
      ok(await put(app, level, `${unit}/settings.yaml`, "agent:\n  mode: guarded\nsheet:\n  columns: 4\n"), "what is in force, and the rest");
    }
    // One that a person wrote goes with its unit.
    writeFileSync(join(root, "harbour/series/s/episodes/e/settings.yaml"), free);
    ok(await app.inject({ method: "DELETE", url: `${HARBOUR}/files?path=series/s/episodes/e&recursive=true` }), "deleted with its unit");
  });

  it("no unit becomes a series of another mode than is read there", async () => {
    for (const [from, to] of [["series/f/episodes/of-free", "series/c"], ["series/f/episodes/of-free", "series/a"], ["series/f/episodes", "series/c"]] as const) {
      const { app, root } = await modes();
      for (const folder of ["", "/of-free"]) writeFileSync(join(root, `quay/series/f/episodes${folder}/settings.yaml`), free);
      no(await move(app, QUAY, from, to), `${from} ${to}`);
      expect(agentMode(root, { channel: "quay", series: to.split("/")[1]!, episode: "x" }, parse).mode).toBe("guarded");
    }
  });

  // `free-of`, whose series `f` is free in a guarded channel; and `harbour`, free, whose series `g` is guarded.
  const modes = async () => {
    const all = await held();
    const at = (file: string, text: string) => { mkdirSync(dirname(join(all.root, file)), { recursive: true }); writeFileSync(join(all.root, file), text); };
    const guarded = "agent:\n  mode: guarded\n";
    at("quay/series/f/settings.yaml", free);
    for (const unit of ["quay/series/f/episodes/of-free", "quay/series/s/episodes/e", "quay/drafts/one", "quay/plain/episodes/p"]) at(`${unit}/notes.md`, "x");
    at("harbour/settings.yaml", free);
    at("harbour/series/g/settings.yaml", guarded);
    for (const unit of ["harbour/series/g/episodes/e", "harbour/series/s/episodes/e"]) at(`${unit}/notes.md`, "x");
    at("harbour/later/settings.yaml", guarded);
    at("quay/aside-free/settings.yaml", free);
    at("quay/series/same/settings.yaml", guarded);
    at("quay/series/same/episodes/e/notes.md", "x");
    at("quay/aside-free/episodes/e/notes.md", "x");
    at("harbour/later/episodes/e/notes.md", "x");
    return all;
  };
  const QUAY = "/api/channels/quay";
  it.each([
    ["an episode, to a series that is free", QUAY, "series/s/episodes/e", "series/f/episodes/e"],
    ["an episode of a guarded series, to another of its free channel", HARBOUR, "series/g/episodes/e", "series/s/episodes/e2"],
    ["the same, to a folder of the channel where it is kept", HARBOUR, "series/g/episodes/e", "drafts/e"],
    ["what is kept, to a free series", QUAY, "drafts/one", "series/f/episodes/one"],
    ["what is kept, to a folder of a free series", QUAY, "drafts/one", "series/f/drafts/one"],
    ["a series that says free, where it was kept in a guarded channel", QUAY, "aside-free", "series/z"],
    ["a kept series' episode, to a free series", HARBOUR, "later/episodes/e", "series/s/episodes/l"],
  ])("the agent moves nothing under a freer mode, and a person does: %s", async (_what, level, from, to) => {
    const { app } = await modes();
    const refused = await move(app, level, from, to);
    no(refused, to);
    expect(refused.json()).toMatchObject({ message: expect.stringContaining("agent.mode from guarded to free") });
    ok(await app.inject({ method: "POST", url: `${level}/move`, headers: OPERATOR, payload: { from, to } }), "a person");
  });

  it.each([
    ["an episode of a free series, to a guarded one", QUAY, "series/f/episodes/of-free", "series/s/episodes/of-free"],
    ["a folder that says nothing, as a series", QUAY, "plain", "series/p"],
    ["an episode, in its series", QUAY, "series/s/episodes/e", "series/s/episodes/e2"],
    ["a series that says nothing, renamed", QUAY, "series/s", "series/s2"],
    ["the same, set aside", QUAY, "series/s", "series/_s"],
    ["a series that says what its channel does, renamed", QUAY, "series/same", "series/same2"],
  ])("the agent moves what stays as strict, or is held to more: %s", async (_what, level, from, to) => {
    const { app } = await modes();
    ok(await move(app, level, from, to), to);
  });

  // Its own mode is another than its channel's: wherever it goes, what is read at one of the two places changes.
  it.each([
    ["a guarded series of a free channel", HARBOUR, "series/g", ["series/g2", "series/_g", "series/.g", "aside", "drafts/g", "series/s/episodes/x"]],
    ["a free series of a guarded channel", QUAY, "series/f", ["series/f2", "series/_f", "series/.f", "aside", "drafts/f", "series/s/episodes/x"]],
    ["a guarded series kept in a free channel", HARBOUR, "later", ["series/u", "series/g3"]],
    ["the same, under a name that sets it aside", HARBOUR, "series/_h", ["series/h"]],
    ["a free series kept in a guarded channel", QUAY, "aside-free", ["series/z"]],
  ])("a series with a mode of its own is moved by a person alone: %s", async (_what, level, from, places) => {
    for (const to of places) {
      const { app, root } = await modes();
      mkdirSync(join(root, "harbour/series/_h/episodes"), { recursive: true });
      writeFileSync(join(root, "harbour/series/_h/settings.yaml"), "agent:\n  mode: guarded\n");
      const refused = await move(app, level, from, to);
      no(refused, to);
      expect(refused.json()).toMatchObject({ message: expect.stringContaining("agent.mode from") });
      ok(await app.inject({ method: "POST", url: `${level}/move`, headers: OPERATOR, payload: { from, to } }), `${to}, by a person`);
    }
  });

  const LESS: [string, (app: App, level: string, folder: string) => PromiseLike<Answer>][] = [
    ["deleted", (app, level, folder) => app.inject({ method: "DELETE", url: `${level}/files?path=${folder}/settings.yaml` })],
    ["emptied", (app, level, folder) => put(app, level, `${folder}/settings.yaml`, "# none\n")],
    ["moved out", (app, level, folder) => move(app, level, `${folder}/settings.yaml`, "notes/old.yaml")],
    ["with the key taken out", (app, level, folder) => put(app, level, `${folder}/settings.yaml`, "sheet:\n  columns: 4\n")],
    ["written to say another", (app, level, folder) => put(app, level, `${folder}/settings.yaml`, `${free}budget: { limitMicros: 999 }\n`)],
  ];
  it.each(LESS)("where a series is kept its settings are held to its channel's: %s", async (_what, change) => {
    for (const aside of ["drafts/s", "series/_g", "series/.g"]) {
      const { app, root } = await modes();
      const byPerson = (from: string, to: string) => app.inject({ method: "POST", url: `${HARBOUR}/move`, headers: OPERATOR, payload: { from, to } });
      ok(await byPerson("series/g", aside), "set aside");
      no(await change(app, HARBOUR, aside), aside);
      // The rest of it is the agent's there too. (Under a name that sets it aside, what it writes keeps it there.)
      if (aside === "drafts/s") ok(await put(app, HARBOUR, `${aside}/settings.yaml`, "agent:\n  mode: guarded\nsheet:\n  columns: 4\n"), "the rest");
      no(await move(app, HARBOUR, aside, "series/g"), "brought back by the agent");
      ok(await byPerson(aside, "series/g"), "brought back");
      expect(agentMode(root, { channel: "harbour", series: "g", episode: "e" }, parse).mode, aside).toBe("guarded");
    }
  });

  it.each(LESS)("and so is what is kept of a budget, which the agent does not set aside: %s", async (_what, change) => {
    const BUDGET = "budget: { limitMicros: 9 }\n";
    for (const [project, level, place] of [["harbour", HARBOUR, "series/g"], ["tide", CHANNEL_LEVEL, "scenes/010-shore"]] as const) {
      const { app, root } = await modes();
      writeFileSync(join(root, project, place, "settings.yaml"), BUDGET);
      no(await move(app, level, place, "drafts/s"), "set aside");
      no(await change(app, level, place), "where it is");
      ok(await app.inject({ method: "POST", url: `${level}/move`, headers: OPERATOR, payload: { from: place, to: "drafts/s" } }), "by a person");
      no(await change(app, level, "drafts/s"), "where it is kept");
      expect(readFileSync(join(root, project, "drafts/s/settings.yaml"), "utf-8")).toBe(BUDGET);
    }
    // A film's own, and a channel's.
    for (const [project, level] of [["harbour", HARBOUR], ["tide", CHANNEL_LEVEL]] as const) {
      const { app, root } = await modes();
      writeFileSync(join(root, project, "settings.yaml"), BUDGET);
      no(await change(app, level, "."), project);
    }
  });

  /** Send two requests, the second `later` ms after the first, and answer what each was answered. */
  const together = async (first: () => PromiseLike<Answer>, second: () => PromiseLike<Answer>, later: number) => {
    const one = first();
    const two = new Promise<void>((resolve) => (later === 0 ? resolve() : setTimeout(resolve, later))).then(second);
    return [(await one).statusCode, (await two).statusCode] as const;
  };
  const TRIES = 40;
  const WAYS: [string, (app: App, dir: string, name: string, content: string) => PromiseLike<Answer>][] = [
    ["PUT files", (app, dir, name, content) => put(app, CHANNEL_LEVEL, `${dir}/${name}`, content)],
    ["PUT file/*", (app, dir, name, content) => app.inject({ method: "PUT", url: `${CHANNEL_LEVEL}/file/${dir}/${name}`, payload: { content } })],
    ["upload", (app, dir, name, content) => app.inject({ method: "POST", url: `${CHANNEL_LEVEL}/upload`, ...upload(name, content, dir) })],
  ];

  it.each(WAYS)("a link renamed as a file is written by its new name: the file is judged where it is then written (%s)", async (_way, go) => {
    const { app, root, record } = await held();
    const film = join(root, "tide");
    const journal = join(film, shot, "journal", "events.jsonl");
    const lines = readFileSync(journal, "utf-8");
    // Another shot's journal, kept elsewhere by another name: nothing but the link to it says what it is.
    createShot(root, { film: "tide", scene: "010-shore", slug: "020-far", title: "Far", source: "generated" });
    const far = join(film, "scenes/010-shore/shots/020-far/journal/events.jsonl");
    mkdirSync(join(film, "store"));
    renameSync(far, join(film, "store", "lines.md"));
    symlinkSync(join(film, "store", "lines.md"), far);
    const farLines = readFileSync(far, "utf-8");
    for (const [to, name] of [[`${shot}/artifacts`, "cut-record.json"], [`${shot}/journal`, "events.jsonl"], ["store", "lines.md"]] as const) {
      for (const later of [0, 3, 8]) {
        let passed = 0;
        for (let n = 0; n < TRIES; n += 1) {
          symlinkSync(join(film, to), join(film, "alias"));
          await together(() => move(app, CHANNEL_LEVEL, "alias", "k"), () => go(app, "k", name, forged(record)), later);
          if (readFileSync(recordPath(root, REF), "utf-8") !== record || readFileSync(journal, "utf-8") !== lines || readFileSync(far, "utf-8") !== farLines) {
            passed += 1;
            writeFileSync(recordPath(root, REF), record);
            writeFileSync(journal, lines);
            writeFileSync(join(film, "store", "lines.md"), farLines);
          }
          for (const each of ["alias", "k"]) rmSync(join(film, each), { recursive: true, force: true });
        }
        expect(passed, `${to}, ${later} ms later`).toBe(0);
      }
    }
  }, 120_000);

  it("a link renamed to where a shot is read as a record is written in the folder it leads to: never both", async () => {
    const { app, root, record } = await held();
    const film = join(root, "tide");
    for (const later of [0, 3, 8]) {
      for (const first of ["move", "put"]) {
        let passed = 0;
        for (let n = 0; n < TRIES; n += 1) {
          mkdirSync(join(film, "kept", "artifacts"), { recursive: true });
          symlinkSync(join(film, "kept"), join(film, "alias"));
          const moving = () => move(app, CHANNEL_LEVEL, "alias", "scenes/010-shore/shots/020-far");
          const putting = () => put(app, CHANNEL_LEVEL, "kept/artifacts/cut-record.json", forged(record));
          const answers = await (first === "move" ? together(moving, putting, later) : together(putting, moving, later));
          if (existsSync(join(film, "scenes/010-shore/shots/020-far/artifacts/cut-record.json"))) passed += 1;
          else expect(answers.filter((status) => status === 403).length, `${answers}`).toBe(1);
          for (const each of ["alias", "kept", "scenes/010-shore/shots/020-far"]) rmSync(join(film, each), { recursive: true, force: true });
        }
        expect(passed, `${first} first, the other ${later} ms later`).toBe(0);
      }
    }
  }, 120_000);

  it("the other changes that wait for a link's renaming are judged where they then are: a folder made, a file restored, a move by the link's new name", async () => {
    const { app, root, record } = await held();
    const film = join(root, "tide");
    const cut = join(film, shot, "artifacts", "cut-record.json");
    const kept = async () => {
      ok(await put(app, CHANNEL_LEVEL, "k/cut-record.json", forged(record)), "kept");
      ok(await put(app, CHANNEL_LEVEL, "k/cut-record.json", "x"), "kept");
      return (await app.inject({ method: "GET", url: `${CHANNEL_LEVEL}/revisions?path=k/cut-record.json` })).json().revisions.at(-1).id as string;
    };
    const id = await kept();
    rmSync(join(film, "k"), { recursive: true });
    ok(await put(app, CHANNEL_LEVEL, "mine.json", forged(record)), "mine");
    const others: [string, () => PromiseLike<Answer>][] = [
      ["restored", () => app.inject({ method: "POST", url: `${CHANNEL_LEVEL}/revisions/restore`, payload: { path: "k/cut-record.json", id } })],
      ["moved there", () => move(app, CHANNEL_LEVEL, "mine.json", "k/cut-record.json")],
      ["a folder made", () => app.inject({ method: "POST", url: `${CHANNEL_LEVEL}/files`, payload: { path: "k/cut-record.json", kind: "directory" } })],
      ["moved away", () => move(app, CHANNEL_LEVEL, "k/cut-record.json", "stolen.json")],
      ["deleted", () => gone(app, CHANNEL_LEVEL, "k/cut-record.json")],
    ];
    for (const [what, go] of others) {
      for (const there of [true, false]) {
        for (let n = 0; n < TRIES; n += 1) {
          if (!there) rmSync(cut);
          symlinkSync(join(film, shot, "artifacts"), join(film, "alias"));
          await together(() => move(app, CHANNEL_LEVEL, "alias", "k"), go, n % 9);
          expect(existsSync(cut) ? readFileSync(cut, "utf-8") : null, `${what}, ${n}`).toBe(there ? record : null);
          writeFileSync(cut, record);
          for (const each of ["alias", "k", "stolen.json"]) rmSync(join(film, each), { recursive: true, force: true });
          writeFileSync(join(film, "mine.json"), forged(record));
        }
      }
    }
  }, 120_000);

  it("the refusal of a shot set aside says what to do", async () => {
    const { app } = await held();
    const res = await move(app, CHANNEL_LEVEL, shot, "scenes/010-shore/shots/_old");
    no(res, "set aside");
    expect(res.json().error?.message ?? res.body).toMatch(/ask the person/i);
  });

  it("no folder is made where a person's file is read, by any of its names", async () => {
    const { app, root } = await held();
    const channel = join(root, "harbour");
    mkdirSync(join(channel, "series", "boats", "episodes"), { recursive: true });
    const folder = (path: string, headers: Record<string, string> = {}) =>
      app.inject({ method: "POST", url: `${HARBOUR}/files`, headers, payload: { path, kind: "directory" } });
    no(await folder("series/boats/settings.yaml"), "a series' settings");
    no(await folder("settings.yaml"), "the channel's");
    symlinkSync("shared", join(channel, "settings.yaml"));
    no(await folder("shared"), "where they lead");
    expect((await folder("notes")).statusCode).toBe(201);
  });
});
