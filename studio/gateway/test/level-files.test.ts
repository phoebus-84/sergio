// A level's files, their earlier states and an episode's assets, through the
// gateway, are answered as @studio/contracts says (#191, ADR-0063): every
// answer below comes from the real routes over a scratch library, at the three
// levels where the route is at the three, and is held to the schema its route
// has in LEVEL_FILES_ROUTES.

import { afterEach, describe, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import fastifyMultipart from "@fastify/multipart";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LEVEL_FILES_ROUTES, validateLevelFiles } from "@studio/contracts/src/level-files.mjs";
import { registerWorkspaceFileRoutes } from "../src/routes/workspace-files.js";
import { registerChannelFileRoutes, registerEditorRoutes, registerSeriesFileRoutes } from "../src/routes/editor.js";
import { registerAssetRoutes } from "../src/routes/assets.js";

type Route = keyof typeof LEVEL_FILES_ROUTES;

/** Each level: its routes' prefix, a URL of that prefix, and where its folder is in the library. */
const LEVELS = [
  ["channel", "/api/channels/:channel", "/api/channels/acme", ["acme"]],
  ["series", "/api/channels/:channel/series/:series", "/api/channels/acme/series/s1", ["acme", "series", "s1"]],
  ["episode", "/api/channels/:channel/series/:series/episodes/:episode", "/api/channels/acme/series/s1/episodes/ep-01", ["acme", "series", "s1", "episodes", "ep-01"]],
] as const;
const EPISODE = LEVELS[2][2];

const roots: string[] = [];
const apps: FastifyInstance[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function gateway() {
  const root = await mkdtemp(join(tmpdir(), "gw-level-files-"));
  roots.push(root);
  for (const [, , , folder] of LEVELS) await mkdir(join(root, ...folder, "notes"), { recursive: true });
  await writeFile(join(root, "acme", "channel.md"), "# Acme\n");
  const app = Fastify();
  apps.push(app);
  await app.register(fastifyMultipart);
  // In the order the gateway registers them (src/server.ts).
  registerEditorRoutes(app, { root });
  registerChannelFileRoutes(app, root);
  registerSeriesFileRoutes(app, root);
  for (const [level, prefix] of LEVELS) registerWorkspaceFileRoutes(app, { root, level, prefix });
  registerAssetRoutes(app, root);
  await app.ready();

  /** The route's answer at `url`, with the status it is sent with, held to the route's schema. */
  async function answer(route: Route, url: string, status: number, init: { payload?: unknown; headers?: Record<string, string> } = {}) {
    const method = route.split(" ")[0] as "GET" | "POST" | "PUT" | "DELETE";
    const response = await app.inject({ method, url, ...(init.payload !== undefined ? { payload: init.payload as string } : {}), ...(init.headers ? { headers: init.headers } : {}) });
    expect(response.statusCode, `${method} ${url} ${response.body}`).toBe(status);
    const body = response.json();
    expect(validateLevelFiles(LEVEL_FILES_ROUTES[route], body), `${method} ${url}`).toEqual([]);
    return body;
  }

  return { app, root, answer };
}

/** One file, `dir` first, as a browser's form sends them. */
function multipart(dir: string, name: string, text: string) {
  const boundary = "level-files-boundary";
  const payload = [
    `--${boundary}`, 'Content-Disposition: form-data; name="dir"', "", dir,
    `--${boundary}`, `Content-Disposition: form-data; name="file"; filename="${name}"`, "Content-Type: text/plain", "", text,
    `--${boundary}--`, "",
  ].join("\r\n");
  return { payload, headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}

describe("a level's files", () => {
  for (const [level, , prefix] of LEVELS) {
    it(`answers each route of the ${level}'s files as its schema says`, async () => {
      const { answer } = await gateway();
      const made = await answer("POST {level}/files", `${prefix}/files`, 201, { payload: { path: "notes/a.md", content: "# A\n" } });
      expect(made).toMatchObject({ path: "notes/a.md", kind: "file" });
      expect(await answer("POST {level}/files", `${prefix}/files`, 201, { payload: { path: "drafts", kind: "directory" } })).toEqual({ path: "drafts", kind: "directory" });

      const listing = await answer("GET {level}/files", `${prefix}/files?recursive=true`, 200);
      expect(listing).toMatchObject({ level, path: "", showIgnored: false });
      expect(listing.entries.map((entry: { path: string }) => entry.path)).toEqual(expect.arrayContaining(["drafts", "notes", "notes/a.md"]));

      const written = await answer("PUT {level}/files", `${prefix}/files`, 200, { payload: { path: "notes/a.md", content: "# A, again\n", expectedRevision: made.revision } });
      expect(written.previousRevision).toEqual(expect.any(String));
      const history = await answer("GET {level}/revisions", `${prefix}/revisions?path=notes/a.md`, 200);
      expect(history.revisions).toHaveLength(1);
      expect(history.revisions[0]).toMatchObject({ id: written.previousRevision, reason: "edit", contentAvailable: true });
      const restored = await answer("POST {level}/revisions/restore", `${prefix}/revisions/restore`, 200, { payload: { path: "notes/a.md", id: history.revisions[0].id } });
      expect(restored).toMatchObject({ path: "notes/a.md", restored: history.revisions[0].id, previous: expect.any(String) });

      const upload = multipart("refs", "b.txt", "bee");
      expect(await answer("POST {level}/upload", `${prefix}/upload`, 201, upload)).toEqual({ level, uploaded: [{ path: "refs/b.txt", size: 3 }] });
      expect(await answer("POST {level}/move", `${prefix}/move`, 200, { payload: { from: "refs/b.txt", to: "refs/c.txt" } })).toEqual({ from: "refs/b.txt", to: "refs/c.txt" });
      expect(await answer("DELETE {level}/files", `${prefix}/files?path=refs/c.txt`, 200)).toEqual({ path: "refs/c.txt", deleted: true });
    });
  }

  it("answers a listing of what .uiignore leaves out, asked to show it, as its schema says", async () => {
    const { root, answer } = await gateway();
    await writeFile(join(root, "acme", ".uiignore"), "notes/\n");
    expect((await answer("GET {level}/files", "/api/channels/acme/files", 200)).ignored).toBe(1);
    const shown = await answer("GET {level}/files", "/api/channels/acme/files?showIgnored=true", 200);
    expect(shown.entries.find((entry: { path: string }) => entry.path === "notes")).toMatchObject({ ignored: true });
  });
});

describe("a level's files through …/file/*", () => {
  it("answers a text read at the three levels, a folder read at the episode, and each level's write, as their schemas say", async () => {
    const { root, answer } = await gateway();
    for (const [, , , folder] of LEVELS) await writeFile(join(root, ...folder, "notes", "n.md"), "note\n");
    expect(await answer("GET /api/channels/:channel/file/*", "/api/channels/acme/file/notes/n.md", 200)).toMatchObject({ path: "notes/n.md", content: "note\n", size: 5 });
    expect(await answer("GET /api/channels/:channel/series/:series/file/*", "/api/channels/acme/series/s1/file/notes/n.md", 200)).toMatchObject({ content: "note\n" });
    const read = await answer("GET /api/channels/:channel/series/:series/episodes/:episode/file/*", `${EPISODE}/file/notes/n.md`, 200);
    expect(read).toMatchObject({ content: "note\n" });
    const folder = await answer("GET /api/channels/:channel/series/:series/episodes/:episode/file/*", `${EPISODE}/file/notes`, 200);
    expect(folder).toEqual({ path: "notes", entries: [{ name: "n.md", type: "file", size: 5, mtime: expect.any(String) }] });

    const json = { "content-type": "application/json" };
    expect(await answer("PUT /api/channels/:channel/file/*", "/api/channels/acme/file/notes/n.md", 200, { payload: { content: "channel\n" }, headers: json })).toMatchObject({ ok: true, path: "notes/n.md" });
    expect(await answer("PUT /api/channels/:channel/series/:series/file/*", "/api/channels/acme/series/s1/file/notes/n.md", 200, { payload: { content: "series\n" }, headers: json })).toMatchObject({ ok: true });
    const episode = await answer("PUT /api/channels/:channel/series/:series/episodes/:episode/file/*", `${EPISODE}/file/notes/n.md`, 200, { payload: { content: "episode\n" }, headers: { ...json, "if-match": read.revision } });
    expect(episode).toMatchObject({ path: "notes/n.md", size: 8, previousRevision: expect.any(String) });
  });
});

describe("an episode's assets", () => {
  it("answers an episode with no manifest, one as its folder makes it, and a selection, as their schemas say", async () => {
    const { root, answer } = await gateway();
    const assets = `${EPISODE}/assets`;
    expect(await answer("GET /api/channels/:channel/series/:series/episodes/:episode/assets", assets, 200)).toEqual({ assets: [], updatedAt: null });

    const manifest = join(root, "acme", "series", "s1", "episodes", "ep-01", "assets", "manifest.json");
    await mkdir(join(manifest, ".."), { recursive: true });
    await writeFile(manifest, JSON.stringify({ apiVersion: "v1alpha1", kind: "AssetManifest", assets: [] }));
    expect(await answer("GET /api/channels/:channel/series/:series/episodes/:episode/assets", assets, 200)).toEqual({ apiVersion: "v1alpha1", kind: "AssetManifest", assets: [] });

    const attempt = (id: string) => ({ id, sceneId: "s1", kind: "image", state: "ready", filePath: `assets/images/${id}.png` });
    await writeFile(manifest, JSON.stringify({ assets: [{ sceneId: "s1", sceneTitle: "Opening", attempts: [attempt("a1"), attempt("a2")] }], updatedAt: "2026-08-01T10:00:00.000Z" }));
    expect(await answer("POST /api/channels/:channel/series/:series/episodes/:episode/assets/select", `${assets}/select`, 200, { payload: { attemptId: "a2" } }))
      .toEqual({ sceneId: "s1", selected: "a2", deselected: ["a1"] });
    const listed = await answer("GET /api/channels/:channel/series/:series/episodes/:episode/assets", assets, 200);
    expect(listed).toEqual(JSON.parse(await readFile(manifest, "utf-8")));
  });
});
