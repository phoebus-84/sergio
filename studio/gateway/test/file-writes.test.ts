// A level's text file is written through two routes: `PUT {level}/file/*`
// with `{ content }` and `If-Match`, and `PUT {level}/files` with `{ path,
// content, expectedRevision }`. They used to keep different things (#211):
// the first kept no revision of what it replaced, ignored If-Match at the
// channel and the series, and refused in another shape. Each write below, by
// either route at any level, keeps what it replaced, is refused over a newer
// file in one shape, is written through a temporary file, and an episode's is
// said once on the event stream.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { computeRevision } from "../src/routes/workspace-files.js";
import { isWriteTemporary } from "@studio/contracts/src/write-temporary.mjs";
import type { GatewayEvent } from "../src/events/bus.js";

const revisionOf = (text: string) => computeRevision(Buffer.from(text, "utf-8"));

describe("a text file written through either route (#211)", () => {
  let gateway: GatewayInstance;
  let base: string;
  let token: string;
  let root: string;
  let keys: string;
  const events: GatewayEvent[] = [];
  const savedRoot = process.env.AVG_LIBRARY_ROOT;

  const LEVELS = {
    channel: { prefix: "/api/channels/acme", dir: ["acme"] },
    series: { prefix: "/api/channels/acme/series/s1", dir: ["acme", "series", "s1"] },
    episode: { prefix: "/api/channels/acme/series/s1/episodes/ep-01", dir: ["acme", "series", "s1", "episodes", "ep-01"] },
  } as const;
  type LevelName = keyof typeof LEVELS;

  const auth = () => ({ authorization: `Bearer ${token}` });
  const json = () => ({ ...auth(), "content-type": "application/json" });

  /** The two ways of writing a file's text, as a client calls them. */
  const ROUTES = {
    "file/*": (level: LevelName, path: string, content: string, expected?: string) =>
      fetch(`${base}${LEVELS[level].prefix}/file/${path}`, {
        method: "PUT",
        headers: { ...json(), ...(expected ? { "if-match": expected } : {}) },
        body: JSON.stringify({ content }),
      }),
    files: (level: LevelName, path: string, content: string, expected?: string) =>
      fetch(`${base}${LEVELS[level].prefix}/files`, {
        method: "PUT",
        headers: json(),
        body: JSON.stringify({ path, content, expectedRevision: expected }),
      }),
  } as const;

  const onDisk = (level: LevelName, path: string) => join(root, ...LEVELS[level].dir, path);

  async function revisions(level: LevelName, path: string): Promise<Array<{ id: string; reason: string; revision: string }>> {
    const res = await fetch(`${base}${LEVELS[level].prefix}/revisions?path=${encodeURIComponent(path)}`, { headers: auth() });
    expect(res.status).toBe(200);
    return (await res.json()).revisions;
  }

  beforeAll(async () => {
    delete process.env.AVG_LIBRARY_ROOT;
    root = mkdtempSync(join(tmpdir(), "gw-file-writes-"));
    keys = mkdtempSync(join(tmpdir(), "gw-file-writes-keys-"));
    const config = loadConfig();
    config.port = 0;
    config.host = "127.0.0.1";
    config.token.file = join(keys, "token");
    config.operatorKey.file = join(keys, "operator-key");
    config.libraryRoots = [root];
    config.logging.level = "error";
    token = resolveToken(config.token);
    gateway = await createGateway(config, token);
    gateway.events.bus.subscribe({ send: (event) => events.push(event), close: () => undefined, isAlive: () => true });
    base = await gateway.start();
  });

  afterAll(async () => {
    await gateway?.stop();
    rmSync(root, { recursive: true, force: true });
    rmSync(keys, { recursive: true, force: true });
    if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
  });

  beforeEach(async () => {
    await fs.rm(join(root, "acme"), { recursive: true, force: true });
    await fs.mkdir(join(root, ...LEVELS.episode.dir), { recursive: true });
    events.length = 0;
  });

  for (const route of Object.keys(ROUTES) as Array<keyof typeof ROUTES>) {
    for (const level of Object.keys(LEVELS) as LevelName[]) {
      describe(`PUT ${LEVELS[level].prefix}/${route}`, () => {
        const write = (path: string, content: string, expected?: string) => ROUTES[route](level, path, content, expected);

        it("keeps what it replaced as a revision, which can be restored", async () => {
          expect((await write("treatment.md", "first")).status).toBe(200);
          const second = await write("treatment.md", "second", revisionOf("first"));
          expect(second.status).toBe(200);
          expect(second.headers.get("x-content-revision")).toBe(revisionOf("second"));

          const kept = await revisions(level, "treatment.md");
          expect(kept.map((r) => [r.reason, r.revision])).toEqual([["edit", revisionOf("first")]]);
          const earlier = await fetch(`${base}${LEVELS[level].prefix}/revisions?path=treatment.md&id=${encodeURIComponent(kept[0]!.id)}`, { headers: auth() });
          expect(await earlier.text()).toBe("first");

          const restore = await fetch(`${base}${LEVELS[level].prefix}/revisions/restore`, {
            method: "POST", headers: json(), body: JSON.stringify({ path: "treatment.md", id: kept[0]!.id, expectedRevision: revisionOf("second") }),
          });
          expect(restore.status).toBe(200);
          expect(await fs.readFile(onDisk(level, "treatment.md"), "utf-8")).toBe("first");
        });

        it("refuses a write over a newer file with both revisions as fields, and writes nothing", async () => {
          await write("notes/treatment.md", "one");
          await write("notes/treatment.md", "two");
          const res = await write("notes/treatment.md", "mine", revisionOf("one"));
          expect(res.status).toBe(409);
          const body = await res.json();
          expect(Object.keys(body).sort()).toEqual(["correlationId", "details", "error", "message"]);
          expect(body).toMatchObject({
            error: "CONFLICT",
            details: { path: "notes/treatment.md", expectedRevision: revisionOf("one"), currentRevision: revisionOf("two") },
          });
          expect(body.message).toMatch(/changed since it was read/);
          expect(await fs.readFile(onDisk(level, "notes/treatment.md"), "utf-8")).toBe("two");
        });

        it("refuses a write at a revision of a file that is gone, with no current revision", async () => {
          await write("gone.md", "X");
          await fs.rm(onDisk(level, "gone.md"));
          const res = await write("gone.md", "mine", revisionOf("X"));
          expect(res.status).toBe(409);
          expect((await res.json()).details).toEqual({ path: "gone.md", expectedRevision: revisionOf("X"), currentRevision: null });
          await expect(fs.stat(onDisk(level, "gone.md"))).rejects.toThrow();
        });

        it("keeps the mode of the file it replaces", async () => {
          await write("run.sh", "echo one\n");
          await fs.chmod(onDisk(level, "run.sh"), 0o755);
          expect((await write("run.sh", "echo two\n")).status).toBe(200);
          expect((await fs.stat(onDisk(level, "run.sh"))).mode & 0o777).toBe(0o755);
          expect(await fs.readFile(onDisk(level, "run.sh"), "utf-8")).toBe("echo two\n");
        });

        it("writes through a symbolic link to a file of the level, keeping the link and what the file held", async () => {
          await write("real.md", "before");
          await fs.symlink("real.md", onDisk(level, "linked.md"));
          const res = await write("linked.md", "after", revisionOf("before"));
          expect(res.status).toBe(200);
          expect((await fs.lstat(onDisk(level, "linked.md"))).isSymbolicLink()).toBe(true);
          expect(await fs.readFile(onDisk(level, "real.md"), "utf-8")).toBe("after");
          expect((await revisions(level, "real.md")).map((r) => r.revision)).toEqual([revisionOf("before")]);
        });

        it("refuses 403 a write through a symbolic link that leaves the level, and changes nothing", async () => {
          const outside = join(root, `outside-${level}-${route.replace(/\W/g, "")}.md`);
          await fs.writeFile(outside, "theirs");
          await fs.symlink(outside, onDisk(level, "away.md"));
          const res = await write("away.md", "mine");
          expect(res.status).toBe(403);
          expect(await res.json()).toMatchObject({ error: "FORBIDDEN" });
          expect(await fs.readFile(outside, "utf-8")).toBe("theirs");
          expect((await fs.lstat(onDisk(level, "away.md"))).isSymbolicLink()).toBe(true);
        });

        it("writes through a temporary file: a hard link to what it replaced keeps the earlier text", async () => {
          await write("linked.md", "before");
          await fs.link(onDisk(level, "linked.md"), onDisk(level, "linked-copy.md"));
          expect((await write("linked.md", "after")).status).toBe(200);
          expect(await fs.readFile(onDisk(level, "linked.md"), "utf-8")).toBe("after");
          expect(await fs.readFile(onDisk(level, "linked-copy.md"), "utf-8")).toBe("before");
          const left = await fs.readdir(join(root, ...LEVELS[level].dir));
          expect(left.filter((name) => name.includes(".tmp") || isWriteTemporary(name))).toEqual([]);
        });
      });
    }
  }

  it("says each write of an episode's file once on the event stream, whichever route wrote it", async () => {
    await ROUTES["file/*"]("episode", "treatment.md", "one");
    await ROUTES.files("episode", "treatment.md", "two", revisionOf("one"));
    await ROUTES.files("channel", "channel.md", "not a unit's");
    const written = events.filter((event) => event.type === "artifact-written");
    expect(written.map((event) => [event.episodeSlug, event.data])).toEqual([
      ["acme/s1/ep-01", { path: "treatment.md", episodeSlug: "acme/s1/ep-01", revision: revisionOf("one"), size: 3 }],
      ["acme/s1/ep-01", { path: "treatment.md", episodeSlug: "acme/s1/ep-01", revision: revisionOf("two"), size: 3 }],
    ]);
  });

  describe("a create through POST {level}/files", () => {
    const create = (path: string, body: Record<string, unknown> = {}) =>
      fetch(`${base}${LEVELS.channel.prefix}/files`, { method: "POST", headers: json(), body: JSON.stringify({ path, ...body }) });

    it("refuses 403 a file or a folder made through a link that leads out of the level, and makes nothing", async () => {
      const outside = await fs.mkdtemp(join(root, "outside-create-"));
      await fs.symlink(outside, onDisk("channel", "outdir"));
      const file = await create("outdir/created.md", { content: "mine" });
      expect(file.status).toBe(403);
      expect(await file.json()).toMatchObject({ error: "FORBIDDEN" });
      const folder = await create("outdir/made", { kind: "directory" });
      expect(folder.status).toBe(403);
      expect(await fs.readdir(outside)).toEqual([]);
    });

    it("makes a file through a link inside the level where it leads, once", async () => {
      await fs.mkdir(onDisk("channel", "real-dir"));
      await fs.symlink("real-dir", onDisk("channel", "indir"));
      const res = await create("indir/created.md", { content: "made" });
      expect(res.status).toBe(201);
      expect(await res.json()).toMatchObject({ path: "indir/created.md", kind: "file", revision: revisionOf("made") });
      expect(await fs.readFile(onDisk("channel", "real-dir/created.md"), "utf-8")).toBe("made");
      expect((await fs.lstat(onDisk("channel", "indir"))).isSymbolicLink()).toBe(true);
      expect((await create("real-dir/created.md", { content: "again" })).status).toBe(409);
      expect(await fs.readFile(onDisk("channel", "real-dir/created.md"), "utf-8")).toBe("made");
    });

    it("lets one of two creates of a file through, and answers the other 409", async () => {
      const answers = await Promise.all([create("race.md", { content: "mine" }), create("race.md", { content: "theirs" })]);
      expect(answers.map((res) => res.status).sort()).toEqual([201, 409]);
      const winner = answers[0]!.status === 201 ? "mine" : "theirs";
      expect(await fs.readFile(onDisk("channel", "race.md"), "utf-8")).toBe(winner);
    });
  });

  describe("a restore and a delete, through a link", () => {
    const restore = (path: string, id: string, expectedRevision?: string) =>
      fetch(`${base}${LEVELS.channel.prefix}/revisions/restore`, { method: "POST", headers: json(), body: JSON.stringify({ path, id, expectedRevision }) });

    it("refuses 403 a restore through a link that leads out of the level, and changes nothing", async () => {
      await ROUTES.files("channel", "away.md", "one");
      await ROUTES.files("channel", "away.md", "two");
      const [kept] = await revisions("channel", "away.md");
      const outside = join(root, "outside-restore.md");
      await fs.writeFile(outside, "theirs");
      await fs.rm(onDisk("channel", "away.md"));
      await fs.symlink(outside, onDisk("channel", "away.md"));
      const res = await restore("away.md", kept!.id);
      expect(res.status).toBe(403);
      expect(await fs.readFile(outside, "utf-8")).toBe("theirs");
    });

    it("refuses 403 a delete through a link that leads out of the level, and removes nothing", async () => {
      const outside = await fs.mkdtemp(join(root, "outside-delete-"));
      await fs.writeFile(join(outside, "theirs.md"), "theirs");
      await fs.symlink(outside, onDisk("channel", "outdir"));
      const res = await fetch(`${base}${LEVELS.channel.prefix}/files?path=outdir/theirs.md`, { method: "DELETE", headers: auth() });
      expect(res.status).toBe(403);
      expect(await fs.readFile(join(outside, "theirs.md"), "utf-8")).toBe("theirs");
    });

    it("lets one of a write and a restore of one file at one revision through, whichever spelling each names", async () => {
      for (let round = 0; round < 8; round++) {
        await ROUTES.files("channel", "real.md", "A");
        await ROUTES.files("channel", "real.md", "B");
        await fs.rm(onDisk("channel", "alias.md"), { force: true });
        await fs.symlink("real.md", onDisk("channel", "alias.md"));
        const kept = (await revisions("channel", "real.md")).find((r) => r.revision === revisionOf("A"))!;
        const answers = await Promise.all([ROUTES.files("channel", "real.md", "mine", revisionOf("B")), restore("alias.md", kept.id, revisionOf("B"))]);
        expect(answers.map((res) => res.status).sort(), `round ${round}`).toEqual([200, 409]);
      }
    });
  });

  describe("If-Match on PUT …/file/*", () => {
    const put = (level: LevelName, path: string, content: string, ifMatch: string) =>
      fetch(`${base}${LEVELS[level].prefix}/file/${path}`, { method: "PUT", headers: { ...json(), "if-match": ifMatch }, body: JSON.stringify({ content }) });

    for (const level of Object.keys(LEVELS) as LevelName[]) {
      it(`takes at the ${level} the revision bare, quoted or weak and quoted as one`, async () => {
        await ROUTES["file/*"](level, "tag.md", "one");
        const quoted = await put(level, "tag.md", "two", `"${revisionOf("one")}"`);
        expect(quoted.status).toBe(200);
        const weak = await put(level, "tag.md", "three", `W/"${revisionOf("two")}"`);
        expect(weak.status).toBe(200);
        const stale = await put(level, "tag.md", "four", `"${revisionOf("one")}"`);
        expect(stale.status).toBe(409);
        expect((await stale.json()).details).toEqual({ path: "tag.md", expectedRevision: revisionOf("one"), currentRevision: revisionOf("three") });
        expect(await fs.readFile(onDisk(level, "tag.md"), "utf-8")).toBe("three");
      });

      it(`takes at the ${level} a list of revisions, any of which will do`, async () => {
        await ROUTES["file/*"](level, "list.md", "one");
        const res = await put(level, "list.md", "two", `"zz", W/"${revisionOf("one")}"`);
        expect(res.status).toBe(200);
        const stale = await put(level, "list.md", "three", `"zz", "${revisionOf("one")}"`);
        expect(stale.status).toBe(409);
        expect((await stale.json()).details).toEqual({ path: "list.md", expectedRevision: ["zz", revisionOf("one")], currentRevision: revisionOf("two") });
      });

      it(`refuses at the ${level} an If-Match that names nothing 400, and writes nothing`, async () => {
        await ROUTES["file/*"](level, "empty.md", "one");
        for (const value of ['""', 'W/""', " , "]) {
          const res = await put(level, "empty.md", "mine", value);
          expect(res.status, value).toBe(400);
          expect((await res.json()).error).toBe("BAD_REQUEST");
        }
        expect(await fs.readFile(onDisk(level, "empty.md"), "utf-8")).toBe("one");
      });

      it(`takes at the ${level} * as whatever is there, refusing a file that is not`, async () => {
        const missing = await put(level, "star.md", "new", "*");
        expect(missing.status).toBe(409);
        expect((await missing.json()).details).toEqual({ path: "star.md", expectedRevision: "*", currentRevision: null });
        await expect(fs.stat(onDisk(level, "star.md"))).rejects.toThrow();
        await ROUTES["file/*"](level, "star.md", "there");
        expect((await put(level, "star.md", "over", "*")).status).toBe(200);
        expect(await fs.readFile(onDisk(level, "star.md"), "utf-8")).toBe("over");
      });
    }
  });

  it("answers file/* as before, with what it replaced", async () => {
    const first = await ROUTES["file/*"]("episode", "a.md", "one");
    expect(await first.json()).toMatchObject({ path: "a.md", revision: revisionOf("one"), size: 3, previousRevision: null });
    const second = await (await ROUTES["file/*"]("episode", "a.md", "three")).json();
    expect(second).toMatchObject({ path: "a.md", revision: revisionOf("three"), size: 5 });
    expect(second.previousRevision).toBe((await revisions("episode", "a.md"))[0]!.id);
    for (const level of ["channel", "series"] as const) {
      const res = await ROUTES["file/*"](level, "a.md", "one");
      expect(await res.json()).toEqual({ ok: true, revision: revisionOf("one"), path: "a.md" });
    }
  });
});
