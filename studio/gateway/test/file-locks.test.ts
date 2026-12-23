// One file had two locks and two histories (#251): the lock and the store of
// earlier contents were keyed by the path as resolved, so a file named in
// another case (on a file system that folds it) or through a link had its
// own; a create, an upload and a move took no lock; a folder deleted whole
// held the folder's lock, not its files'; and a file of an episode written
// through the channel's routes kept its history in the channel's store, apart
// from what the episode's routes kept. Each file has one key now, every
// change of it runs under that key's lock, and its history is one, at the
// level that holds it.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import * as fs from "node:fs/promises";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { connect } from "node:net";
import { loadConfig } from "../src/config/index.js";
import { resolveToken } from "../src/auth/index.js";
import { createGateway, type GatewayInstance } from "../src/server.js";
import { computeRevision } from "../src/routes/workspace-files.js";
import { placeIn } from "@studio/contracts/src/file-place.mjs";
import { fileLocksAsked, withFileLocks } from "@studio/contracts/src/file-locks.mjs";

const revisionOf = (text: string) => computeRevision(Buffer.from(text, "utf-8"));

const CHANNEL = ["acme"];
const EPISODE = ["acme", "series", "s1", "episodes", "ep-01"];
const LEVELS = {
  channel: { prefix: "/api/channels/acme", dir: CHANNEL, toEpisode: "series/s1/episodes/ep-01/" },
  series: { prefix: "/api/channels/acme/series/s1", dir: ["acme", "series", "s1"], toEpisode: "episodes/ep-01/" },
  episode: { prefix: "/api/channels/acme/series/s1/episodes/ep-01", dir: EPISODE, toEpisode: "" },
} as const;

/** A promise that settles, or the word that it has not after a while: a change that waits for a lock does not settle while it is held. */
const settledWithin = <T>(promise: Promise<T>, ms = 300): Promise<T | "pending"> =>
  Promise.race([promise, new Promise<"pending">((resolve) => setTimeout(() => resolve("pending"), ms))]);

describe("one file, one key", () => {
  let root: string;
  beforeEach(async () => {
    root = mkdtempSync(join(tmpdir(), "gw-file-key-"));
    await fs.mkdir(join(root, ...EPISODE, "notes"), { recursive: true });
    await fs.writeFile(join(root, ...EPISODE, "notes", "Notes.md"), "x");
  });

  it("is one for two spellings where the file system folds case, and two where it keeps it", async () => {
    const level = join(root, ...EPISODE);
    const upper = (folds: boolean) => placeIn(root, level, join(level, "notes", "Notes.md"), { folds });
    const lower = (folds: boolean) => placeIn(root, level, join(level, "NOTES", "notes.md"), { folds });
    expect((await upper(true))!.lock).toBe((await lower(true))!.lock);
    expect((await upper(false))!.lock).not.toBe((await lower(false))!.lock);
    // This machine's disk keeps case, and the key asked of it says so.
    expect((await placeIn(root, level, join(level, "notes", "Notes.md")))!.lock)
      .not.toBe((await placeIn(root, level, join(level, "notes", "notes.md")))!.lock);
    rmSync(root, { recursive: true, force: true });
  });

  it("is one for a path through a link and the file it leads to, and one from every level", async () => {
    const level = join(root, ...EPISODE);
    await fs.symlink("notes", join(level, "alias"));
    const direct = await placeIn(root, level, join(level, "notes", "Notes.md"));
    const linked = await placeIn(root, level, join(level, "alias", "Notes.md"));
    const fromChannel = await placeIn(root, join(root, ...CHANNEL), join(root, ...EPISODE, "alias", "Notes.md"));
    expect(linked!.lock).toBe(direct!.lock);
    expect(fromChannel!.lock).toBe(direct!.lock);
    // One store, the episode's, whichever level names the file; the channel's after it, read for what it kept before.
    expect(fromChannel!.store[0]).toEqual(direct!.store[0]);
    expect(direct!.store.map((place) => [place.levelDir.slice(root.length), place.key])).toEqual([
      ["/acme/series/s1/episodes/ep-01", "notes/Notes.md"],
      ["/acme/series/s1", "episodes/ep-01/notes/Notes.md"],
      ["/acme", "series/s1/episodes/ep-01/notes/Notes.md"],
    ]);
    rmSync(root, { recursive: true, force: true });
  });
});

describe("the locks", () => {
  it("are released when the change throws, and a change waits only for those asked before it", async () => {
    await expect(withFileLocks(["/lib/a"], async () => { throw new Error("boom"); })).rejects.toThrow("boom");
    expect(fileLocksAsked()).toBe(0);
    expect(await withFileLocks(["/lib/a"], async () => "next")).toBe("next");

    // Two changes that each need both keys, asked in opposite orders: both end.
    const order: string[] = [];
    let open!: () => void;
    const gate = new Promise<void>((resolve) => (open = resolve));
    const first = withFileLocks(["/lib/a", "/lib/b"], async () => { await gate; order.push("a→b"); });
    const second = withFileLocks(["/lib/b", "/lib/a"], async () => { order.push("b→a"); });
    expect(await settledWithin(second, 100)).toBe("pending");
    open();
    await Promise.all([first, second]);
    expect(order).toEqual(["a→b", "b→a"]);

    // A folder's lock holds every file under it, and not a sibling that shares its name's start.
    let release!: () => void;
    const held = withFileLocks(["/lib/dir"], () => new Promise<void>((resolve) => (release = resolve)));
    expect(await settledWithin(withFileLocks(["/lib/dir2/x"], async () => "free"), 100)).toBe("free");
    const inside = withFileLocks(["/lib/dir/x"], async () => "after");
    expect(await settledWithin(inside, 100)).toBe("pending");
    release();
    await held;
    expect(await inside).toBe("after");
    expect(fileLocksAsked()).toBe(0);
  });
});

describe("every change of a file under its one lock (#251)", () => {
  let gateway: GatewayInstance;
  let base: string;
  let token: string;
  let root: string;
  let keys: string;
  const savedRoot = process.env.AVG_LIBRARY_ROOT;

  const auth = () => ({ authorization: `Bearer ${token}` });
  const json = () => ({ ...auth(), "content-type": "application/json" });
  const at = (...parts: string[]) => join(root, ...parts);
  const write = (prefix: string, path: string, content: string, expectedRevision?: string) =>
    fetch(`${base}${prefix}/files`, { method: "PUT", headers: json(), body: JSON.stringify({ path, content, expectedRevision }) });
  const revisions = async (prefix: string, path: string) => {
    const res = await fetch(`${base}${prefix}/revisions?path=${encodeURIComponent(path)}`, { headers: auth() });
    expect(res.status).toBe(200);
    return (await res.json()).revisions as Array<{ id: string; revision: string }>;
  };

  /** Hold the lock of a file of the episode, as a change of it would; release it with the function returned. */
  async function hold(relative: string): Promise<() => Promise<void>> {
    const level = at(...EPISODE);
    const place = await placeIn(root, level, join(level, relative));
    let release!: () => void;
    let taken!: () => void;
    const isTaken = new Promise<void>((resolve) => (taken = resolve));
    const done = withFileLocks([place!.lock], () => { taken(); return new Promise<void>((resolve) => (release = resolve)); });
    await isTaken;
    return async () => { release(); await done; };
  }

  beforeAll(async () => {
    delete process.env.AVG_LIBRARY_ROOT;
    root = mkdtempSync(join(tmpdir(), "gw-file-locks-"));
    keys = mkdtempSync(join(tmpdir(), "gw-file-locks-keys-"));
    const config = loadConfig();
    config.port = 0;
    config.host = "127.0.0.1";
    config.token.file = join(keys, "token");
    config.operatorKey.file = join(keys, "operator-key");
    config.libraryRoots = [root];
    config.logging.level = "error";
    token = resolveToken(config.token);
    gateway = await createGateway(config, token);
    base = await gateway.start();
  });

  afterAll(async () => {
    await gateway?.stop();
    rmSync(root, { recursive: true, force: true });
    rmSync(keys, { recursive: true, force: true });
    if (savedRoot !== undefined) process.env.AVG_LIBRARY_ROOT = savedRoot;
  });

  beforeEach(async () => {
    await fs.rm(at("acme"), { recursive: true, force: true });
    await fs.mkdir(at(...EPISODE, "notes"), { recursive: true });
    await fs.writeFile(at(...EPISODE, "notes", "a.md"), "one");
  });

  const changes: Record<string, { locks: string; run: () => Promise<Response>; status: number }> = {
    "a write": { locks: "notes/a.md", run: () => write(LEVELS.episode.prefix, "notes/a.md", "two"), status: 200 },
    "a create": { locks: "notes/b.md", run: () => fetch(`${base}${LEVELS.episode.prefix}/files`, { method: "POST", headers: json(), body: JSON.stringify({ path: "notes/b.md", content: "b" }) }), status: 201 },
    "an upload": {
      locks: "notes/c.md",
      run: () => {
        const form = new FormData();
        form.append("dir", "notes");
        form.append("file", new Blob(["c"]), "c.md");
        return fetch(`${base}${LEVELS.episode.prefix}/upload`, { method: "POST", headers: auth(), body: form });
      },
      status: 201,
    },
    "a move, from its path": { locks: "notes/a.md", run: () => fetch(`${base}${LEVELS.episode.prefix}/move`, { method: "POST", headers: json(), body: JSON.stringify({ from: "notes/a.md", to: "moved.md" }) }), status: 200 },
    "a move, to its path": { locks: "moved.md", run: () => fetch(`${base}${LEVELS.episode.prefix}/move`, { method: "POST", headers: json(), body: JSON.stringify({ from: "notes/a.md", to: "moved.md" }) }), status: 200 },
    "a folder deleted whole, under a change of one of its files": {
      locks: "notes/a.md",
      run: () => fetch(`${base}${LEVELS.episode.prefix}/files?path=notes&recursive=true`, { method: "DELETE", headers: auth() }),
      status: 200,
    },
    "a write from the channel's level": { locks: "notes/a.md", run: () => write(LEVELS.channel.prefix, `${LEVELS.channel.toEpisode}notes/a.md`, "two"), status: 200 },
  };

  for (const [what, change] of Object.entries(changes)) {
    it(`runs ${what} only once the file's lock is free`, async () => {
      const release = await hold(change.locks);
      const answer = change.run();
      try {
        expect(await settledWithin(answer)).toBe("pending");
      } finally {
        await release();
      }
      expect((await answer).status).toBe(change.status);
      expect(fileLocksAsked()).toBe(0);
    });
  }

  it("runs a write through a link to the file only once the file's lock is free", async () => {
    await fs.symlink("notes", at(...EPISODE, "alias"));
    const release = await hold("notes/a.md");
    const answer = write(LEVELS.episode.prefix, "alias/a.md", "two");
    try {
      expect(await settledWithin(answer)).toBe("pending");
    } finally {
      await release();
    }
    expect((await answer).status).toBe(200);
  });

  it("writes none of an upload's files when one cannot be written, and journals none", async () => {
    await fs.mkdir(at(...EPISODE, "notes", "sub"));
    const journal = at(...EPISODE, "journal", "events.jsonl");
    await fs.mkdir(dirname(journal), { recursive: true });
    await fs.writeFile(journal, "");
    const form = new FormData();
    form.append("dir", "notes");
    form.append("file", new Blob(["first"]), "first.md");
    form.append("file", new Blob(["a folder's path"]), "sub");
    const res = await fetch(`${base}${LEVELS.episode.prefix}/upload`, { method: "POST", headers: auth(), body: form });
    expect(res.status).toBe(400);
    await expect(fs.stat(at(...EPISODE, "notes", "first.md"))).rejects.toThrow();
    expect(await fs.readFile(journal, "utf-8")).toBe("");
    expect(fileLocksAsked()).toBe(0);
  });

  it("answers two moves in opposite directions, and holds no lock after", async () => {
    await fs.writeFile(at(...EPISODE, "b.md"), "b");
    const move = (from: string, to: string) => fetch(`${base}${LEVELS.episode.prefix}/move`, { method: "POST", headers: json(), body: JSON.stringify({ from, to }) });
    for (let round = 0; round < 5; round++) {
      const statuses = (await Promise.all([move("notes/a.md", "b2.md"), move("b2.md", "notes/a.md")])).map((res) => res.status);
      expect(statuses.every((status) => [200, 404].includes(status))).toBe(true);
    }
    expect(fileLocksAsked()).toBe(0);
  });

  it("lets one of two writes at one revision through, one by the channel's route and one by the episode's", async () => {
    for (let round = 0; round < 3; round++) {
      const path = `race-${round}.md`;
      const first = await (await write(LEVELS.episode.prefix, path, "base")).json();
      const answers = await Promise.all([
        write(LEVELS.episode.prefix, path, "mine", first.revision),
        write(LEVELS.channel.prefix, `${LEVELS.channel.toEpisode}${path}`, "theirs", first.revision),
      ]);
      expect(answers.map((res) => res.status).sort()).toEqual([200, 409]);
    }
  });

  it("keeps one history of a file, at the level that holds it, whichever level's route wrote it", async () => {
    await write(LEVELS.channel.prefix, `${LEVELS.channel.toEpisode}notes/a.md`, "two", revisionOf("one"));
    await write(LEVELS.series.prefix, `${LEVELS.series.toEpisode}notes/a.md`, "three", revisionOf("two"));
    await write(LEVELS.episode.prefix, "notes/a.md", "four", revisionOf("three"));
    const expected = [revisionOf("three"), revisionOf("two"), revisionOf("one")];
    for (const level of Object.values(LEVELS)) {
      expect((await revisions(level.prefix, `${level.toEpisode}notes/a.md`)).map((r) => r.revision)).toEqual(expected);
    }
    // Kept in the episode's store, and in no other.
    await expect(fs.stat(at(...EPISODE, ".revisions", "notes", "a.md"))).resolves.toBeTruthy();
    await expect(fs.stat(at("acme", ".revisions"))).rejects.toThrow();
    await expect(fs.stat(at("acme", "series", "s1", ".revisions"))).rejects.toThrow();
    // Restored through the channel's route from the episode's store.
    const oldest = (await revisions(LEVELS.channel.prefix, `${LEVELS.channel.toEpisode}notes/a.md`)).at(-1)!;
    const restore = await fetch(`${base}${LEVELS.channel.prefix}/revisions/restore`, {
      method: "POST", headers: json(), body: JSON.stringify({ path: `${LEVELS.channel.toEpisode}notes/a.md`, id: oldest.id, expectedRevision: revisionOf("four") }),
    });
    expect(restore.status).toBe(200);
    expect(await fs.readFile(at(...EPISODE, "notes", "a.md"), "utf-8")).toBe("one");
  });

  it("reads, restores and keeps what the channel's store kept of an episode's file before", async () => {
    // As a write through the channel's route kept it until now: in the channel's store, by the path from the channel.
    const legacy = at("acme", ".revisions", "series", "s1", "episodes", "ep-01", "notes", "a.md");
    await fs.mkdir(legacy, { recursive: true });
    const id = `2020-01-01T00-00-00-000Z__${revisionOf("zero")}`;
    await fs.writeFile(join(legacy, id), "zero");
    await fs.writeFile(join(legacy, `${id}.meta.json`), JSON.stringify({ id, createdAt: "2020-01-01T00:00:00.000Z", size: 4, revision: revisionOf("zero"), contentAvailable: true, reason: "edit" }));

    await write(LEVELS.episode.prefix, "notes/a.md", "two", revisionOf("one"));
    for (const level of Object.values(LEVELS)) {
      const kept = await revisions(level.prefix, `${level.toEpisode}notes/a.md`);
      // Newest first, the one kept before last.
      expect(kept.map((r) => r.revision)).toEqual([revisionOf("one"), revisionOf("zero")]);
      expect(kept.at(-1)!.id).toBe(id);
    }
    const bytes = await fetch(`${base}${LEVELS.episode.prefix}/revisions?path=notes/a.md&id=${encodeURIComponent(id)}`, { headers: auth() });
    expect(await bytes.text()).toBe("zero");
    const restore = await fetch(`${base}${LEVELS.episode.prefix}/revisions/restore`, {
      method: "POST", headers: json(), body: JSON.stringify({ path: "notes/a.md", id, expectedRevision: revisionOf("two") }),
    });
    expect(restore.status).toBe(200);
    expect(await fs.readFile(at(...EPISODE, "notes", "a.md"), "utf-8")).toBe("zero");
    // Nothing lost: the old store is as it was, and what the restore replaced is kept.
    expect(await fs.readdir(legacy)).toEqual([id, `${id}.meta.json`].sort());
    expect((await revisions(LEVELS.episode.prefix, "notes/a.md")).map((r) => r.revision)).toEqual([revisionOf("two"), revisionOf("one"), revisionOf("zero")]);
  });

  it("holds no lock after a request whose body was cut off, nor after one whose client went away while it waited", async () => {
    // An upload whose body is cut off half-sent: the connection closed under it.
    const { port } = new URL(base);
    await new Promise<void>((resolve, reject) => {
      const socket = connect(Number(port), "127.0.0.1", () => {
        socket.write([
          `POST ${LEVELS.episode.prefix}/upload HTTP/1.1`, `Host: 127.0.0.1:${port}`, `Authorization: Bearer ${token}`,
          "Content-Type: multipart/form-data; boundary=x", "Content-Length: 100000", "", "",
        ].join("\r\n"));
        socket.write("--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"a.md\"\r\n\r\nhalf");
        setTimeout(() => { socket.destroy(); resolve(); }, 100);
      });
      socket.on("error", reject);
    });
    expect(fileLocksAsked()).toBe(0);
    expect((await write(LEVELS.episode.prefix, "notes/a.md", "after", revisionOf("one"))).status).toBe(200);

    // A write waiting for a held lock, its client gone: it ends once the lock is free, and frees it.
    const release = await hold("notes/a.md");
    const payload = JSON.stringify({ path: "notes/a.md", content: "late" });
    const gone = await new Promise<ReturnType<typeof connect>>((resolve, reject) => {
      const socket = connect(Number(port), "127.0.0.1", () => {
        socket.write([
          `PUT ${LEVELS.episode.prefix}/files HTTP/1.1`, `Host: 127.0.0.1:${port}`, `Authorization: Bearer ${token}`,
          "Content-Type: application/json", `Content-Length: ${Buffer.byteLength(payload)}`, "", payload,
        ].join("\r\n"));
        resolve(socket);
      });
      socket.on("error", reject);
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    try {
      expect(fileLocksAsked()).toBe(2);
      gone.destroy();
    } finally {
      await release();
    }
    for (let i = 0; i < 50 && fileLocksAsked() > 0; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fileLocksAsked()).toBe(0);
  });
});
