import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import * as fs from "node:fs/promises";
import { resolve, join } from "node:path";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { resolveInside, levelRoot, contentTypeFor, computeRevision, FILE_BODY_LIMIT } from "../src/routes/workspace-files.js";

const revisionOf = (text: string) => computeRevision(Buffer.from(text, "utf-8"));

const TMP = resolve(".test-tmp/workspace-files");

/**
 * The workspace file API is what lets the studio show what is actually on disk.
 * Before it existed the browser probed five hardcoded filenames, so a channel's
 * characters/ or references/ folder could never appear.
 */
describe("workspace file API", () => {
  let gateway: GatewayInstance;
  let baseUrl: string;
  let token: string;

  /** Channel-level endpoint under test. */
  const ch = () => `${baseUrl}/api/channels/acme`;

  const auth = () => ({ authorization: `Bearer ${token}` });

  beforeAll(async () => {
    await fs.rm(TMP, { recursive: true, force: true });
    await fs.mkdir(`${TMP}.keys`, { recursive: true });
    await fs.mkdir(TMP, { recursive: true });

    const config = loadConfig();
    config.port = 0;
    config.host = "127.0.0.1";
    // Outside the library: createGateway refuses a credential file inside it
    // (avg-qr4.3, M6), whose files /library/ serves to the agent's token.
    config.token.file = join(`${TMP}.keys`, "token");
    // Alongside the token file, in the same throwaway directory: otherwise
    // `createGateway` resolves the operator key at its default
    // `.operator-key` and writes it into studio/gateway/ on every test run.
    config.operatorKey.file = join(`${TMP}.keys`, "operator-key");
    config.libraryRoots = [TMP];

    token = resolveToken(config.token);
    gateway = await createGateway(config, token);
    baseUrl = await gateway.start();
  });

  afterAll(async () => {
    await gateway.stop();
    await fs.rm(TMP, { recursive: true, force: true });
    await fs.rm(`${TMP}.keys`, { recursive: true, force: true });
  });

  beforeEach(async () => {
    // A channel with knowledge folders and one series, in layout 2.
    await fs.rm(join(TMP, "acme"), { recursive: true, force: true });
    await fs.mkdir(join(TMP, "acme", "characters"), { recursive: true });
    await fs.mkdir(join(TMP, "acme", "series", "s1", "episodes", "ep-01"), { recursive: true });
    await fs.writeFile(join(TMP, "acme", "channel.md"), "# Acme\n");
    await fs.writeFile(join(TMP, "acme", "characters", "hero.md"), "# Hero\n");
  });

  it("a change made against a revision, at a path no file can be at, is told as a wrong path and not as a failure", async () => {
    await fs.symlink("loop.md", join(TMP, "acme", "loop.md"));
    const expectedRevision = revisionOf("one");
    const id = "2026-01-01T00-00-00-000Z__0123456789abcdef";
    const ask = async (method: string, path: string, body?: object) => (await fetch(`${ch()}${path}`, { method, headers: { ...auth(), "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) })).status;
    const long = `${"n".repeat(300)}.md`;
    expect([
      await ask("PUT", "/files", { path: "loop.md", content: "two", expectedRevision }),
      await ask("POST", "/revisions/restore", { path: "loop.md", id, expectedRevision }),
      await ask("POST", "/revisions/restore", { path: long, id, expectedRevision }),
      await ask("DELETE", `/files?path=${long}&expectedRevision=${expectedRevision}`),
      // A path that goes through a file.
      await ask("DELETE", `/files?path=channel.md/x.md&expectedRevision=${expectedRevision}`),
    ]).toEqual([400, 404, 404, 404, 404]);
  });

  // ── Path safety (unit) ────────────────────────────────────────────────

  describe("resolveInside", () => {
    it("resolves a path within the level", () => {
      expect(resolveInside("/lib/ch", "notes/a.md")).toBe("/lib/ch/notes/a.md");
    });

    it("rejects traversal out of the level", () => {
      expect(resolveInside("/lib/ch", "../other/a.md")).toBeNull();
      expect(resolveInside("/lib/ch", "../../etc/passwd")).toBeNull();
    });

    it("rejects a sibling that merely shares a prefix", () => {
      // A startsWith check without a separator would let /lib/ch2 pass as
      // being inside /lib/ch.
      expect(resolveInside("/lib/ch", "../ch2/secret")).toBeNull();
    });

    it("treats a leading slash as relative to the level, not the filesystem", () => {
      expect(resolveInside("/lib/ch", "/etc/passwd")).toBe("/lib/ch/etc/passwd");
    });
  });

  describe("levelRoot", () => {
    it("places episodes inside the layout 2 containers", () => {
      expect(levelRoot("/lib", "episode", { channel: "c", series: "s", episode: "e" }))
        .toBe("/lib/c/series/s/episodes/e");
    });
  });

  describe("contentTypeFor", () => {
    it("classifies media so the studio can pick a viewer", () => {
      expect(contentTypeFor("a.md")).toBe("text/markdown");
      expect(contentTypeFor("a.mp4")).toBe("video/mp4");
      expect(contentTypeFor("a.glb")).toBe("model/gltf-binary");
      // A piece of music is text: it opens in the editor, with its player.
      expect(contentTypeFor("music/theme.strudel")).toBe("text/x-strudel");
      // Extensionless configuration is text, so a .uiignore opens in the editor.
      expect(contentTypeFor(".uiignore")).toBe("text/plain");
      expect(contentTypeFor("series/s1/.gitignore")).toBe("text/plain");
      expect(contentTypeFor("a.unknown")).toBeNull();
    });
  });

  // ── Listing ───────────────────────────────────────────────────────────

  it("lists what is actually on disk, including knowledge folders", async () => {
    const res = await fetch(`${ch()}/files`, { headers: auth() });
    expect(res.status).toBe(200);
    const body = await res.json();

    const paths = body.entries.map((e: any) => e.path);
    expect(paths).toContain("characters");
    expect(paths).toContain("channel.md");
    expect(paths).toContain("series");

    // Directories sort before files.
    expect(body.entries[0].kind).toBe("directory");
  });

  it("lists recursively when asked", async () => {
    const res = await fetch(`${ch()}/files?recursive=true`, { headers: auth() });
    const body = await res.json();
    expect(body.entries.map((e: any) => e.path)).toContain("characters/hero.md");
  });

  it("hides workspace metadata", async () => {
    await fs.mkdir(join(TMP, "acme", ".workspace"), { recursive: true });
    const res = await fetch(`${ch()}/files`, { headers: auth() });
    const body = await res.json();
    expect(body.entries.map((e: any) => e.path)).not.toContain(".workspace");
  });

  // ── .uiignore ─────────────────────────────────────────────────────────

  describe(".uiignore", () => {
    const paths = (body: any) => body.entries.map((e: any) => e.path);

    beforeEach(async () => {
      const acme = join(TMP, "acme");
      await fs.mkdir(join(acme, "node_modules", "lib"), { recursive: true });
      await fs.writeFile(join(acme, "node_modules", "lib", "index.js"), "");
      await fs.writeFile(join(acme, "media.lock.jsonl"), "{}\n");
      await fs.writeFile(join(acme, "bun.lock"), "{}\n");
      await fs.mkdir(join(acme, "series", "s1", "drafts"), { recursive: true });
      await fs.writeFile(join(acme, "series", "s1", "drafts", "old.md"), "");
      await fs.writeFile(join(acme, "series", "s1", "kits.lock.json"), "{}");
      await fs.writeFile(join(acme, "series", "s1", "notes.md"), "");
    });

    it("leaves out lock files and machine-made folders by default, and says how many", async () => {
      const body = await (await fetch(`${ch()}/files?recursive=true`, { headers: auth() })).json();
      expect(paths(body)).not.toContain("node_modules");
      expect(paths(body)).not.toContain("node_modules/lib/index.js");
      expect(paths(body)).not.toContain("media.lock.jsonl");
      expect(paths(body)).not.toContain("bun.lock");
      expect(paths(body)).not.toContain("series/s1/kits.lock.json");
      expect(paths(body)).toContain("channel.md");
      // node_modules counts once, not with its contents.
      expect(body.ignored).toBe(4);
      expect(body.showIgnored).toBe(false);
    });

    it("shows everything, marked, when asked", async () => {
      const body = await (await fetch(`${ch()}/files?recursive=true&showIgnored=true`, { headers: auth() })).json();
      const byPath = new Map(body.entries.map((e: any) => [e.path, e]));
      expect((byPath.get("bun.lock") as any).ignored).toBe(true);
      expect((byPath.get("node_modules/lib/index.js") as any).ignored).toBe(true);
      expect((byPath.get("channel.md") as any).ignored).toBeUndefined();
      expect(body.ignored).toBe(4);
    });

    it("takes a channel's own rules, and lets it bring a default back", async () => {
      await fs.writeFile(join(TMP, "acme", ".uiignore"), "characters/\n!media.lock.jsonl\n");
      const body = await (await fetch(`${ch()}/files?recursive=true`, { headers: auth() })).json();
      expect(paths(body)).not.toContain("characters");
      expect(paths(body)).toContain("media.lock.jsonl");
      expect(paths(body)).toContain(".uiignore");
    });

    it("takes a series' rules for the series, under the channel's", async () => {
      await fs.writeFile(join(TMP, "acme", ".uiignore"), "drafts/\n");
      await fs.writeFile(join(TMP, "acme", "series", "s1", ".uiignore"), "!kits.lock.json\nnotes.md\n");
      const series = await (await fetch(`${baseUrl}/api/channels/acme/series/s1/files?recursive=true`, { headers: auth() })).json();
      expect(paths(series)).not.toContain("drafts");
      expect(paths(series)).not.toContain("notes.md");
      expect(paths(series)).toContain("kits.lock.json");

      // The channel's listing reaches the series too, with the same answer.
      const channel = await (await fetch(`${ch()}/files?recursive=true`, { headers: auth() })).json();
      expect(paths(channel)).toContain("series/s1/kits.lock.json");
      expect(paths(channel)).not.toContain("series/s1/notes.md");
    });

    it("leaves everything inside a folder that is left out", async () => {
      const body = await (await fetch(`${ch()}/files?path=node_modules`, { headers: auth() })).json();
      expect(paths(body)).toEqual([]);
      expect(body.ignored).toBe(0);
    });
  });

  it("404s for a directory that does not exist", async () => {
    const res = await fetch(`${ch()}/files?path=nope`, { headers: auth() });
    expect(res.status).toBe(404);
  });

  it("403s on traversal", async () => {
    const res = await fetch(`${ch()}/files?path=../..`, { headers: auth() });
    expect(res.status).toBe(403);
  });

  // ── Create ────────────────────────────────────────────────────────────

  it("creates a directory and a file", async () => {
    const dir = await fetch(`${ch()}/files`, {
      method: "POST",
      headers: { ...auth(), "content-type": "application/json" },
      body: JSON.stringify({ path: "references", kind: "directory" }),
    });
    expect(dir.status).toBe(201);

    const file = await fetch(`${ch()}/files`, {
      method: "POST",
      headers: { ...auth(), "content-type": "application/json" },
      body: JSON.stringify({ path: "references/palette.md", kind: "file", content: "# Palette\n" }),
    });
    expect(file.status).toBe(201);
    expect((await file.json()).revision).toBeTruthy();

    expect(await fs.readFile(join(TMP, "acme", "references", "palette.md"), "utf-8"))
      .toBe("# Palette\n");
  });

  it("refuses to overwrite through create", async () => {
    const res = await fetch(`${ch()}/files`, {
      method: "POST",
      headers: { ...auth(), "content-type": "application/json" },
      body: JSON.stringify({ path: "channel.md", kind: "file" }),
    });
    expect(res.status).toBe(409);
  });

  // ── Move ──────────────────────────────────────────────────────────────

  it("moves a file", async () => {
    const res = await fetch(`${ch()}/move`, {
      method: "POST",
      headers: { ...auth(), "content-type": "application/json" },
      body: JSON.stringify({ from: "characters/hero.md", to: "characters/villain.md" }),
    });
    expect(res.status).toBe(200);
    await expect(fs.access(join(TMP, "acme", "characters", "villain.md"))).resolves.toBeUndefined();
  });

  it("refuses to move onto an existing path", async () => {
    const res = await fetch(`${ch()}/move`, {
      method: "POST",
      headers: { ...auth(), "content-type": "application/json" },
      body: JSON.stringify({ from: "characters/hero.md", to: "channel.md" }),
    });
    expect(res.status).toBe(409);
  });

  // ── Delete ────────────────────────────────────────────────────────────

  it("deletes a file", async () => {
    const res = await fetch(`${ch()}/files?path=characters/hero.md`, {
      method: "DELETE",
      headers: auth(),
    });
    expect(res.status).toBe(200);
    await expect(fs.access(join(TMP, "acme", "characters", "hero.md"))).rejects.toThrow();
  });

  it("refuses to delete a non-empty directory without explicit intent", async () => {
    const res = await fetch(`${ch()}/files?path=characters`, {
      method: "DELETE",
      headers: auth(),
    });
    expect(res.status).toBe(409);
    // The directory must survive a refused delete.
    await expect(fs.access(join(TMP, "acme", "characters"))).resolves.toBeUndefined();
  });

  it("deletes a non-empty directory when recursive is requested", async () => {
    const res = await fetch(`${ch()}/files?path=characters&recursive=true`, {
      method: "DELETE",
      headers: auth(),
    });
    expect(res.status).toBe(200);
    await expect(fs.access(join(TMP, "acme", "characters"))).rejects.toThrow();
  });

  it("refuses to delete the workspace root", async () => {
    const res = await fetch(`${ch()}/files?path=.&recursive=true`, {
      method: "DELETE",
      headers: auth(),
    });
    expect(res.status).toBe(403);
    await expect(fs.access(join(TMP, "acme"))).resolves.toBeUndefined();
  });

  // ── Levels ────────────────────────────────────────────────────────────

  it("serves every level through the same API", async () => {
    const series = await fetch(`${baseUrl}/api/channels/acme/series/s1/files`, { headers: auth() });
    expect(series.status).toBe(200);
    expect((await series.json()).entries.map((e: any) => e.path)).toContain("episodes");

    const episode = await fetch(
      `${baseUrl}/api/channels/acme/series/s1/episodes/ep-01/files`,
      { headers: auth() },
    );
    expect(episode.status).toBe(200);
    expect((await episode.json()).level).toBe("episode");
  });

  it("answers an upload over the multipart caps 413 with the plugin's own message, and no body limit (#243)", async () => {
    const form = new FormData();
    for (let i = 0; i < 21; i++) form.append("file", new Blob(["x"]), `f${i}.txt`);
    const res = await fetch(`${ch()}/upload`, { method: "POST", headers: auth(), body: form });
    expect(res.status).toBe(413);
    const body = await res.json();
    expect(body.error).toBe("PAYLOAD_TOO_LARGE");
    expect(body.message).toMatch(/files limit/i);
    expect(body.details?.limit).toBeUndefined();
  });

  it("requires authentication", async () => {
    const res = await fetch(`${ch()}/files`);
    expect(res.status).toBe(401);
  });
});

/**
 * Editing used to be destructive. The revisions endpoint read a
 * `.revisions.json` sidecar that nothing ever wrote, so it always answered []
 * — and the studio never called it. History now accrues from ordinary editing.
 */
describe("file revisions", () => {
  let gateway: GatewayInstance;
  let baseUrl: string;
  let token: string;

  const TMP2 = resolve(".test-tmp/revisions");
  const ch = () => `${baseUrl}/api/channels/acme`;
  const auth = () => ({ authorization: `Bearer ${token}` });
  const json = () => ({ ...auth(), "content-type": "application/json" });

  const write = (path: string, content: string, expectedRevision?: string) =>
    fetch(`${ch()}/files`, {
      method: "PUT",
      headers: json(),
      body: JSON.stringify({ path, content, expectedRevision }),
    });

  const revisions = async (path: string) =>
    (await (await fetch(`${ch()}/revisions?path=${encodeURIComponent(path)}`, { headers: auth() })).json()).revisions;

  beforeAll(async () => {
    await fs.rm(TMP2, { recursive: true, force: true });
    await fs.mkdir(`${TMP2}.keys`, { recursive: true });
    await fs.mkdir(join(TMP2, "acme"), { recursive: true });

    const config = loadConfig();
    config.port = 0;
    config.host = "127.0.0.1";
    // Outside the library: createGateway refuses a credential file inside it
    // (avg-qr4.3, M6), whose files /library/ serves to the agent's token.
    config.token.file = join(`${TMP2}.keys`, "token");
    config.operatorKey.file = join(`${TMP2}.keys`, "operator-key");
    config.libraryRoots = [TMP2];

    token = resolveToken(config.token);
    gateway = await createGateway(config, token);
    baseUrl = await gateway.start();
  });

  afterAll(async () => {
    await gateway.stop();
    await fs.rm(TMP2, { recursive: true, force: true });
    await fs.rm(`${TMP2}.keys`, { recursive: true, force: true });
  });

  it("keeps a version each time a file changes", async () => {
    await write("notes.md", "first");
    expect(await revisions("notes.md")).toHaveLength(0); // nothing existed before the first write

    await write("notes.md", "second");
    await write("notes.md", "third");

    const list = await revisions("notes.md");
    expect(list).toHaveLength(2);
    // Newest first.
    expect(list[0].createdAt >= list[1].createdAt).toBe(true);
    expect(list.every((r: any) => r.contentAvailable)).toBe(true);
  });

  it("serves the content of an old version", async () => {
    await write("story.md", "draft one");
    await write("story.md", "draft two");

    const [prev] = await revisions("story.md");
    const res = await fetch(
      `${ch()}/revisions?path=story.md&id=${encodeURIComponent(prev.id)}`,
      { headers: auth() },
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("draft one");
  });

  it("does not restore a version whose kept bytes are not those it was kept as, and says it is damaged", async () => {
    await write("torn.md", "version A");
    await write("torn.md", "version B");
    const [kept] = await revisions("torn.md");
    await fs.writeFile(join(TMP2, "acme", ".revisions", "torn.md", kept.id), "scribbled");
    const res = await fetch(`${ch()}/revisions/restore`, { method: "POST", headers: json(), body: JSON.stringify({ path: "torn.md", id: kept.id }) });
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: "REVISION_DAMAGED", message: expect.stringMatching(/kept version is damaged/), details: { path: "torn.md", id: kept.id } });
    expect(await fs.readFile(join(TMP2, "acme", "torn.md"), "utf-8")).toBe("version B");
  });

  it("restores an old version, and the restore is itself undoable", async () => {
    await write("script.md", "version A");
    await write("script.md", "version B");

    const [oldest] = await revisions("script.md");
    const res = await fetch(`${ch()}/revisions/restore`, {
      method: "POST",
      headers: json(),
      body: JSON.stringify({ path: "script.md", id: oldest.id }),
    });
    expect(res.status).toBe(200);

    expect(await fs.readFile(join(TMP2, "acme", "script.md"), "utf-8")).toBe("version A");

    // "version B" must still be recoverable.
    const after = await revisions("script.md");
    expect(after.length).toBeGreaterThanOrEqual(2);
    const restoredFrom = await Promise.all(
      after.map(async (r: any) =>
        (await fetch(`${ch()}/revisions?path=script.md&id=${encodeURIComponent(r.id)}`, { headers: auth() })).text(),
      ),
    );
    expect(restoredFrom).toContain("version B");
  });

  it("keeps a copy when a file is deleted", async () => {
    await write("temp.md", "delete me");
    const res = await fetch(`${ch()}/files?path=temp.md`, { method: "DELETE", headers: auth() });
    expect(res.status).toBe(200);

    const list = await revisions("temp.md");
    expect(list.some((r: any) => r.reason === "delete")).toBe(true);
  });

  it("refuses a write based on a stale read", async () => {
    const first = await (await write("shared.md", "one")).json();
    await write("shared.md", "changed by someone else");

    const conflict = await write("shared.md", "my edit", first.revision);
    expect(conflict.status).toBe(409);
    // The other edit must survive.
    expect(await fs.readFile(join(TMP2, "acme", "shared.md"), "utf-8"))
      .toBe("changed by someone else");
  });

  it("hides the revision store from listings", async () => {
    await write("visible.md", "x");
    await write("visible.md", "y");
    const body = await (await fetch(`${ch()}/files?recursive=true`, { headers: auth() })).json();
    expect(body.entries.map((e: any) => e.path)).not.toContain(".revisions");
  });

  it("404s for an unknown revision and rejects traversal in the id", async () => {
    await write("guard.md", "x");
    expect((await fetch(`${ch()}/revisions?path=guard.md&id=nope`, { headers: auth() })).status).toBe(404);
    expect((await fetch(`${ch()}/revisions?path=guard.md&id=../../etc/passwd`, { headers: auth() })).status).toBe(404);
  });

  describe("a write the caller got wrong (#242)", () => {
    it("takes a text of more than 1 MiB, as the read gives it", async () => {
      const text = "line\n".repeat(300_000); // 1.5 MB, and more once its line ends are escaped
      const res = await write("long.md", text);
      expect(res.status).toBe(200);
      expect(await fs.readFile(join(TMP2, "acme", "long.md"), "utf-8")).toBe(text);
    });

    it("answers a body over the limit 413, with the limit", async () => {
      expect(FILE_BODY_LIMIT).toBe(16 * 1024 * 1024);
      const res = await write("huge.md", "x".repeat(FILE_BODY_LIMIT + 1));
      expect(res.status).toBe(413);
      expect(await res.json()).toMatchObject({ error: "PAYLOAD_TOO_LARGE", details: { limit: FILE_BODY_LIMIT } });
    });

    it("answers a content that is not a string 400", async () => {
      const res = await fetch(`${ch()}/files`, { method: "PUT", headers: json(), body: JSON.stringify({ path: "n.md", content: 42 }) });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toBe("BAD_REQUEST");
      const created = await fetch(`${ch()}/files`, { method: "POST", headers: json(), body: JSON.stringify({ path: "m.md", content: 42 }) });
      expect(created.status).toBe(400);
      for (const name of ["n.md", "m.md"]) await expect(fs.stat(join(TMP2, "acme", name))).rejects.toThrow();
    });

    it("answers a path that names a folder, or goes through a file, 400", async () => {
      await fs.mkdir(join(TMP2, "acme", "folder"), { recursive: true });
      await write("plain.md", "x");
      for (const path of ["folder", "plain.md/inside.md"]) {
        const res = await write(path, "text");
        expect(res.status, path).toBe(400);
        expect((await res.json()).error).toBe("BAD_REQUEST");
      }
      // Nothing written: the folder is as it was, and the file still a file.
      expect(await fs.readdir(join(TMP2, "acme", "folder"))).toEqual([]);
      expect(await fs.readFile(join(TMP2, "acme", "plain.md"), "utf-8")).toBe("x");
      expect(await revisions("folder")).toEqual([]);
    });
  });

  it("keeps a file's earlier contents under one spelling of its path (#241)", async () => {
    // Out of the level by `..` and back in by its own name: the same file.
    const odd = "x/../../acme/notes/a.md";
    await write("notes/a.md", "one");
    await write(odd, "two");
    await write(odd, "three");

    expect(await fs.readFile(join(TMP2, "acme", "notes", "a.md"), "utf-8")).toBe("three");
    // Nothing of the history lands among the channel's own files.
    await expect(fs.stat(join(TMP2, "acme", "acme"))).rejects.toThrow();
    const listed = await (await fetch(`${ch()}/files?recursive=true`, { headers: auth() })).json();
    expect(listed.entries.map((e: any) => e.path).filter((p: string) => p.startsWith("acme"))).toEqual([]);

    const plain = await revisions("notes/a.md");
    expect(plain).toHaveLength(2);
    expect(await revisions(odd)).toEqual(plain);
    const restored = await fetch(`${ch()}/revisions/restore`, {
      method: "POST", headers: json(), body: JSON.stringify({ path: "notes/./a.md", id: plain[1].id }),
    });
    expect(restored.status).toBe(200);
    expect(await fs.readFile(join(TMP2, "acme", "notes", "a.md"), "utf-8")).toBe("one");
  });

  describe("two writers at one revision (#239)", () => {
    it("lets one of two writes at the same revision through and refuses the other", async () => {
      for (let round = 0; round < 3; round++) {
        const path = `race-${round}.md`;
        const first = await (await write(path, "base")).json();
        const answers = await Promise.all([write(path, "mine", first.revision), write(path, "theirs", first.revision)]);
        const statuses = answers.map((res) => res.status).sort();
        expect(statuses).toEqual([200, 409]);
        const winner = answers[0]!.status === 200 ? "mine" : "theirs";
        expect(await fs.readFile(join(TMP2, "acme", path), "utf-8")).toBe(winner);
      }
    });

    it("answers one of two deletes of a file 200 and the other 404, never 500", async () => {
      for (let round = 0; round < 5; round++) {
        await write(`twice-${round}.md`, "x");
        const del = () => fetch(`${ch()}/files?path=twice-${round}.md`, { method: "DELETE", headers: auth() });
        const statuses = (await Promise.all([del(), del()])).map((res) => res.status).sort();
        expect(statuses).toEqual([200, 404]);
      }
    });

    it("refuses a write, or a restore, at a revision of a file that is gone, and does not bring it back", async () => {
      const read = await (await write("gone.md", "X")).json();
      await write("gone.md", "Y", read.revision);
      const [earlier] = await revisions("gone.md");
      expect((await fetch(`${ch()}/files?path=gone.md`, { method: "DELETE", headers: auth() })).status).toBe(200);

      const res = await write("gone.md", "mine", read.revision);
      expect(res.status).toBe(409);
      expect((await res.json()).error).toBe("CONFLICT");
      const restore = await fetch(`${ch()}/revisions/restore`, {
        method: "POST", headers: json(), body: JSON.stringify({ path: "gone.md", id: earlier.id, expectedRevision: revisionOf("Y") }),
      });
      expect(restore.status).toBe(409);
      await expect(fs.stat(join(TMP2, "acme", "gone.md"))).rejects.toThrow();

      // With no expectedRevision, a write still creates the file.
      expect((await write("gone.md", "new")).status).toBe(200);
    });

    it("refuses a restore made on a state the file has moved on from, and takes one made on its own", async () => {
      const a = await (await write("restore-race.md", "A")).json();
      const b = await (await write("restore-race.md", "B", a.revision)).json();
      await write("restore-race.md", "C", b.revision);
      const oldest = (await revisions("restore-race.md")).at(-1);

      const stale = await fetch(`${ch()}/revisions/restore`, {
        method: "POST", headers: json(), body: JSON.stringify({ path: "restore-race.md", id: oldest.id, expectedRevision: b.revision }),
      });
      expect(stale.status).toBe(409);
      expect((await stale.json()).error).toBe("CONFLICT");
      expect(await fs.readFile(join(TMP2, "acme", "restore-race.md"), "utf-8")).toBe("C");

      const fresh = await fetch(`${ch()}/revisions/restore`, {
        method: "POST", headers: json(), body: JSON.stringify({ path: "restore-race.md", id: oldest.id, expectedRevision: revisionOf("C") }),
      });
      expect(fresh.status).toBe(200);
      expect(await fs.readFile(join(TMP2, "acme", "restore-race.md"), "utf-8")).toBe("A");
    });
  });
});
