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
import { join } from "node:path";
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
    const { app, refused, view } = await held("budget:\n  limit: 5\n");
    const free = "agent:\n  mode: free\n";
    await refused(await app.inject({ method: "PUT", url: `${CHANNEL_LEVEL}/files`, payload: { path: "settings.yaml", content: free } }), "PUT files");
    await refused(await app.inject({ method: "PUT", url: `${CHANNEL_LEVEL}/file/settings.yaml`, payload: { content: free } }), "PUT file/*");
    await refused(await app.inject({ method: "POST", url: `${CHANNEL_LEVEL}/upload`, ...upload("settings.yaml", free) }), "uploaded");

    // Leaving the mode as it is: the agent's.
    const other = await app.inject({ method: "PUT", url: `${CHANNEL_LEVEL}/files`, payload: { path: "settings.yaml", content: "budget:\n  limit: 6\nagent:\n  mode: guarded\n" } });
    expect(other.statusCode, other.body).toBe(200);
    // Now that it says guarded, removing it (the default is guarded too) changes nothing either.
    expect((await app.inject({ method: "POST", url: `${CHANNEL_LEVEL}/move`, payload: { from: "settings.yaml", to: "old-settings.yaml" } })).statusCode).toBe(200);
    // Moving a free one in is a change.
    expect((await app.inject({ method: "PUT", url: `${CHANNEL_LEVEL}/files`, payload: { path: "notes/settings.yaml", content: free } })).statusCode).toBe(200);
    await refused(await app.inject({ method: "POST", url: `${CHANNEL_LEVEL}/move`, payload: { from: "notes/settings.yaml", to: "settings.yaml" } }), "moved in");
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
    const { app, film, refused } = await linked("budget:\n  limit: 5\n");
    for (const path of ["settings.yaml", "shared/common.yaml"]) {
      await refused(await put(app, CHANNEL_LEVEL, path, free), `PUT files ${path}`);
      await refused(await app.inject({ method: "PUT", url: `${CHANNEL_LEVEL}/file/${path}`, payload: { content: free } }), `PUT file/* ${path}`);
    }
    await refused(await app.inject({ method: "POST", url: `${CHANNEL_LEVEL}/upload`, ...upload("common.yaml", free, "shared") }), "uploaded where the link leads");
    for (const path of ["settings.yaml", "shared/common.yaml"]) {
      const other = await put(app, CHANNEL_LEVEL, path, `budget:\n  limit: 6\n# ${path}\n`);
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
