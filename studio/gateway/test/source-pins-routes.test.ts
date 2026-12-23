// ---------------------------------------------------------------------------
// A channel's sources and an episode's pins, through the gateway (ADR-0099)
// ---------------------------------------------------------------------------
// Whole gateway, scratch library: every answer is held to its definition in
// the contracts, every refusal to the one error shape, and each change is
// read back from the journal, whose it is and how it is put back.
// ---------------------------------------------------------------------------

import { afterEach, describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sourceRecordPath } from "@studio/contracts/src/research.mjs";
import { validateGatewayError } from "@studio/contracts/src/gateway-error.mjs";
import { validateGatewayEvent } from "@studio/contracts/src/gateway-events.mjs";
import { fileLockAsked, withLibraryLocks } from "@studio/contracts/src/file-locks.mjs";
import { placeIn } from "@studio/contracts/src/file-place.mjs";
import { SOURCE_ROUTES, validateSourceAnswer } from "@studio/contracts/src/source-answers.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import { modelsSaidFor } from "@studio/runtime/models";
import { loadConfig } from "../src/config/index.js";
import { resolveOperatorKey, resolveToken } from "../src/auth/index.js";
import { createGateway } from "../src/server.js";

const UNIT = "/api/channels/kitchen/series/basics/episodes/bread";
const cleanups: (() => unknown)[] = [];
afterEach(async () => {
  for (const clean of cleanups.splice(0).reverse()) await clean();
});

interface Pin { id: string; hash: string; sourceHash: string; moved: boolean; changed: { path: string; change: string }[]; problem?: string }

async function studio() {
  const root = mkdtempSync(join(tmpdir(), "gw-pins-"));
  const keys = mkdtempSync(join(tmpdir(), "gw-pins-keys-"));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }), () => rmSync(keys, { recursive: true, force: true }));
  const put = (path: string, content: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  };
  const episode = join(root, "kitchen/series/basics/episodes/bread");
  put("kitchen/series/basics/episodes/bread/journal/events.jsonl", "");
  put("kitchen/series/basics/episodes/stock/assets/images/pot.png", "a pot");
  put("kitchen/sources/flour/README.md", "---\nkind: source\ntitle: Flour\nstatus: ready\nprocedure: grain-source\n---\n\n# Flour\n");
  put("kitchen/sources/flour/takes/one.wav", "one");
  put("kitchen/sources/bare/notes.md", "no readme");
  put("kitchen/pipeline.yaml", "pipeline: narrated-illustrated-video\n");
  const config = loadConfig();
  Object.assign(config, { port: 0, host: "127.0.0.1", libraryRoots: [root] });
  config.token.file = join(keys, "token");
  config.operatorKey.file = join(keys, "operator-key");
  config.agentChoiceFile = join(keys, "agent-choice.json");
  config.logging.level = "error";
  const token = resolveToken(config.token);
  const operator = resolveOperatorKey(config.operatorKey.file);
  const gateway = await createGateway(config, token);
  cleanups.push(() => gateway.stop());
  const said: { type: string; data: Record<string, unknown> }[] = [];
  gateway.events.bus.subscribe({ close: () => {}, isAlive: () => true, send: (event) => { said.push(event as never); } });
  const ask = async (method: "GET" | "PUT" | "POST" | "DELETE", url: string, payload?: object, who: "person" | "agent" = "person") => {
    const answer = await gateway.app.inject({ method, url, headers: { authorization: `Bearer ${who === "person" ? operator : token}` }, ...(payload ? { payload } : {}) });
    const body = answer.json();
    if (answer.statusCode >= 400) {
      expect(validateGatewayError(body), answer.body).toEqual([]);
      expect(answer.body).not.toContain(root);
      expect(answer.body).not.toMatch(/ENOENT|EISDIR/);
    } else {
      const route = `${method} ${url.split("?")[0]!.replace("/kitchen", "/:channel").replace("/basics", "/:series").replace("/bread", "/:episode").replace(/\/pins\/[^/]+/, "/pins/:pin")}`;
      const definition = (SOURCE_ROUTES as Record<string, Parameters<typeof validateSourceAnswer>[0]>)[route];
      if (definition) expect(validateSourceAnswer(definition, body), answer.body).toEqual([]);
    }
    return { status: answer.statusCode, body };
  };
  const pins = async (): Promise<Pin[]> => (await ask("GET", `${UNIT}/pins`)).body.pins;
  const lines = () => parseJournal(readFileSync(join(episode, JOURNAL_RELATIVE_PATH), "utf-8")) as { type: string; actor: string; correlationId?: string; data: Record<string, unknown> }[];
  const changes = () => said.filter(({ type }) => type === "pin.changed").map((event) => {
    expect(validateGatewayEvent(event)).toEqual([]);
    return event.data;
  });
  /** Ask what the unit's journal offers to undo its last line that has something to. */
  const undoLast = async () => {
    const { body } = await ask("GET", `${UNIT}/journal`);
    const undo = body.undo.filter(Boolean).at(-1);
    return ask(undo.method, undo.path, undo.body ?? undefined);
  };
  /** Ask over a socket, for the address as it is written: `app.inject` resolves a `..` before the gateway sees it. */
  const asWritten = async () => {
    const { port } = new URL(await gateway.start());
    return (method: string, path: string, payload: object | undefined, who: "person" | "agent") => new Promise<{ status: number; body: unknown }>((resolve, reject) => {
      const sent = request({
        host: "127.0.0.1", port, method, path,
        headers: { authorization: `Bearer ${who === "person" ? operator : token}`, ...(payload ? { "content-type": "application/json" } : {}) },
      }, (res) => {
        const parts: Buffer[] = [];
        res.on("data", (part: Buffer) => parts.push(part));
        res.on("end", () => {
          const body: unknown = JSON.parse(Buffer.concat(parts).toString("utf-8"));
          resolve({ status: res.statusCode!, body });
        });
      });
      sent.on("error", reject);
      sent.end(payload ? JSON.stringify(payload) : undefined);
    });
  };
  return { root, episode, put, ask, asWritten, pins, lines, changes, undoLast };
}
const FLOUR = { source: { kind: "channel-source", name: "flour" }, usedBy: ["narration"] };

describe("GET a channel's sources", () => {
  it("says what each is, its size and the state it is in, which moves when a file does", async () => {
    const s = await studio();
    const { body } = await s.ask("GET", "/api/channels/kitchen/sources");
    expect(body.sources).toMatchObject([
      { name: "bare", title: null, status: null, problem: expect.stringContaining("README.md"), files: 1, bytes: 9 },
      { name: "flour", title: "Flour", status: "ready", procedure: "grain-source", files: 2 },
    ]);
    const again = await s.ask("GET", "/api/channels/kitchen/sources");
    expect(again.body).toEqual(body);
    s.put("kitchen/sources/flour/takes/two.wav", "two");
    const moved = (await s.ask("GET", "/api/channels/kitchen/sources")).body.sources;
    expect([moved[0].hash === body.sources[0].hash, moved[1].hash === body.sources[1].hash]).toEqual([true, false]);
  });

  it("lists no research source, nor research a source to pin: one word, two things (ADR-0095)", async () => {
    const s = await studio();
    s.put(`kitchen/${sourceRecordPath("mill-book")}`, JSON.stringify({ apiVersion: "studio.video/v1alpha1", kind: "ResearchSource", id: "mill-book", type: "book", title: "The mill", addedAt: "2026-01-10T10:00:00Z", addedBy: "human" }));
    const pinned = (await s.ask("GET", "/api/channels/kitchen/sources")).body.sources.map(({ name }: { name: string }) => name);
    const researched = (await s.ask("GET", "/api/channels/kitchen/research/sources")).body;
    expect(pinned).toEqual(["bare", "flour"]);
    expect(JSON.stringify(researched)).toContain("mill-book");
    expect(JSON.stringify(researched)).not.toContain("flour");
    expect(await s.ask("PUT", `${UNIT}/pins/book`, { source: { kind: "channel-source", name: "mill-book" }, usedBy: ["narration"] })).toMatchObject({ status: 404, body: { error: "unknown-source" } });
  });

  it("is refused for a channel that is not there", async () => {
    const s = await studio();
    expect(await s.ask("GET", "/api/channels/nowhere/sources")).toMatchObject({ status: 404, body: { error: "CHANNEL_NOT_FOUND" } });
  });
});

describe("PUT a pin", () => {
  it("pins a source as it was shown: a line of the person's, an event, and an undo", async () => {
    const s = await studio();
    const shown = (await s.ask("GET", "/api/channels/kitchen/sources")).body.sources[1].hash;
    const made = await s.ask("PUT", `${UNIT}/pins/flour`, { ...FLOUR, expectedSource: shown });
    expect(made).toMatchObject({ status: 201, body: { pin: { id: "flour", source: FLOUR.source, usedBy: ["narration"], files: 2, sourceHash: shown, moved: false, changed: [] } } });
    expect(await s.pins()).toEqual([made.body.pin]);
    expect(s.lines()).toMatchObject([{ type: "file-changed", actor: "human", data: { path: "source/pins/flour.json", origin: "human", fromNothing: true } }]);
    expect(s.changes()).toEqual([{ unit: "kitchen/basics/bread", pin: "flour", change: "made", affected: [], by: "human", episode: "bread" }]);
    expect((await s.undoLast()).status).toBe(200);
    expect(await s.pins()).toEqual([]);
  });

  it("says the agent's is the agent's", async () => {
    const s = await studio();
    await s.ask("PUT", `${UNIT}/pins/flour`, FLOUR, "agent");
    expect(s.lines()).toMatchObject([{ actor: "gateway", data: { origin: "agent" } }]);
  });

  it("takes no model from what it pins: a source's pipeline.yaml, or another episode's, chooses none here (ADR-0096)", async () => {
    const s = await studio();
    const says = "models:\n  still-from-prompt: fal:fal-ai/some-model\n";
    s.put("kitchen/sources/flour/pipeline.yaml", says);
    s.put("kitchen/series/basics/episodes/stock/pipeline.yaml", says);
    expect((await s.ask("PUT", `${UNIT}/pins/flour`, FLOUR)).status).toBe(201);
    expect((await s.ask("PUT", `${UNIT}/pins/stock`, { source: { kind: "episode", series: "basics", episode: "stock" }, usedBy: ["illustrations"] })).status).toBe(201);
    const said = (episode: string) => modelsSaidFor(s.root, { channel: "kitchen", series: "basics", episode }, "still-from-prompt").said;
    expect(said("stock")).toMatchObject([{ rule: "unit", model: "fal:fal-ai/some-model" }]);
    expect(said("bread")).toEqual([]);
  });

  it("pins another episode, a part of it", async () => {
    const s = await studio();
    const made = await s.ask("PUT", `${UNIT}/pins/pot`, { source: { kind: "episode", series: "basics", episode: "stock" }, usedBy: ["illustrations"], paths: ["assets/images"] });
    expect(made).toMatchObject({ status: 201, body: { pin: { files: 1, paths: ["assets/images"] } } });
  });

  it("is refused, and nothing written, for what cannot be pinned", async () => {
    const s = await studio();
    const stale = (await s.ask("GET", "/api/channels/kitchen/sources")).body.sources[1].hash;
    s.put("kitchen/sources/flour/takes/one.wav", "one, again");
    mkdirSync(join(s.root, "elsewhere"));
    s.put("elsewhere/secret.txt", "secret");
    symlinkSync(join(s.root, "elsewhere"), join(s.root, "kitchen/sources/bare/out"));
    const cases: [string, object, number, string][] = [
      ["flour", { ...FLOUR, source: { kind: "channel-source", name: "nowhere" } }, 404, "unknown-source"],
      ["flour", { ...FLOUR, source: { kind: "episode", series: "basics", episode: "nowhere" } }, 404, "unknown-source"],
      ["flour", { ...FLOUR, source: { kind: "episode", series: "basics", episode: "bread" } }, 400, "self-pin"],
      ["flour", { ...FLOUR, usedBy: ["compile"] }, 400, "unknown-stage"],
      ["flour", { ...FLOUR, expectedSource: stale }, 409, "source-changed"],
      ["flour", { ...FLOUR, paths: ["takes/nine.wav"] }, 400, "invalid-pin"],
      ["flour", { ...FLOUR, paths: ["../bare"] }, 400, "bad-input"],
      ["bare", { source: { kind: "channel-source", name: "bare" }, usedBy: ["narration"], paths: ["out/secret.txt"] }, 400, "invalid-pin"],
      ["flour", { ...FLOUR, source: { kind: "channel-source", name: "../../elsewhere" } }, 400, "BAD_REQUEST"],
      ["flour", { ...FLOUR, source: { kind: "style" } }, 400, "bad-input"],
      ["style", FLOUR, 409, "style-pin"],
      ["..%2Fflour", FLOUR, 400, "BAD_REQUEST"],
      [".flour", FLOUR, 400, "invalid-pin"],
      ["_flour", FLOUR, 400, "invalid-pin"],
      ["flour", {}, 400, "bad-input"],
    ];
    for (const [id, body, status, error] of cases) {
      expect(await s.ask("PUT", `${UNIT}/pins/${id}`, body), JSON.stringify([id, body])).toMatchObject({ status, body: { error } });
    }
    expect([existsSync(join(s.episode, "source")), s.lines(), s.changes()]).toEqual([false, [], []]);
    await s.ask("PUT", `${UNIT}/pins/flour`, FLOUR);
    expect(await s.ask("PUT", `${UNIT}/pins/flour`, FLOUR)).toMatchObject({ status: 409, body: { error: "pin-exists" } });
    expect(await s.ask("PUT", "/api/channels/kitchen/series/basics/episodes/nowhere/pins/flour", FLOUR)).toMatchObject({ status: 404, body: { error: "UNIT_NOT_FOUND" } });
  });
});

describe("a source that is not what it seems", () => {
  const row = async (s: Awaited<ReturnType<typeof studio>>, name: string) =>
    (await s.ask("GET", "/api/channels/kitchen/sources")).body.sources.find((source: { name: string }) => source.name === name);

  const READMES: Record<string, (s: Awaited<ReturnType<typeof studio>>, file: string) => void> = {
    "a pipe": (_, file) => execFileSync("mkfifo", [file]),
    "a folder": (_, file) => mkdirSync(file),
    "a link": (s, file) => {
      s.put("elsewhere/README.md", "---\ntitle: Not the channel's\nstatus: ready\n---\n");
      symlinkSync(join(s.root, "elsewhere/README.md"), file);
    },
    "endless": (_, file) => writeFileSync(file, `---\ntitle: Long\nstatus: ready\n---\n${"x".repeat(2 * 1024 * 1024)}`),
  };
  for (const [what, make] of Object.entries(READMES)) {
    it(`has a README that is ${what}: its own row says so, and the others are listed`, async () => {
      const s = await studio();
      mkdirSync(join(s.root, "kitchen/sources/odd"));
      make(s, join(s.root, "kitchen/sources/odd/README.md"));
      expect(await row(s, "odd")).toMatchObject({ title: null, status: null, problem: expect.stringMatching(/README\.md.*(not a file|is a link|over)/) });
      expect(await row(s, "flour")).toMatchObject({ title: "Flour", status: "ready" });
    });
  }

  it("is a link: listed as one, and pinned, renewed and read by nobody, with paths or without", async () => {
    const s = await studio();
    s.put("elsewhere/README.md", "---\ntitle: Not the channel's\nstatus: ready\n---\n");
    s.put("elsewhere/takes/t.wav", "one");
    await s.ask("PUT", `${UNIT}/pins/flour`, FLOUR);
    symlinkSync(join(s.root, "elsewhere"), join(s.root, "kitchen/sources/far"));
    expect(await row(s, "far")).toMatchObject({ title: null, hash: null, problem: expect.stringContaining("sources/far is a link") });
    const far = { source: { kind: "channel-source", name: "far" }, usedBy: ["narration"] };
    for (const body of [far, { ...far, paths: ["takes/t.wav"] }, { ...far, expectedSource: "0".repeat(64) }]) {
      expect(await s.ask("PUT", `${UNIT}/pins/far`, body)).toMatchObject({ status: 409, body: { error: "linked-source", message: expect.stringContaining("sources/far is a link") } });
    }
    symlinkSync(join(s.root, "kitchen/series/basics/episodes/stock"), join(s.root, "kitchen/series/basics/episodes/away"));
    expect(await s.ask("PUT", `${UNIT}/pins/away`, { source: { kind: "episode", series: "basics", episode: "away" }, usedBy: ["narration"], paths: ["assets/images"] }))
      .toMatchObject({ status: 409, body: { error: "linked-source" } });
    // One pinned while it was a folder, and moved to another disk since.
    renameSync(join(s.root, "kitchen/sources/flour"), join(s.root, "flour-far"));
    symlinkSync(join(s.root, "flour-far"), join(s.root, "kitchen/sources/flour"));
    expect((await s.pins())[0]).toMatchObject({ id: "flour", sourceHash: null, problem: expect.stringContaining("is a link") });
    expect(await s.ask("POST", `${UNIT}/pins/flour/renew`)).toMatchObject({ status: 409, body: { error: "linked-source" } });
    expect((await s.pins()).map(({ id }) => id)).toEqual(["flour"]);
    // The way out: the pin is taken away, or the folder put back where the link is.
    rmSync(join(s.root, "kitchen/sources/flour"));
    renameSync(join(s.root, "flour-far"), join(s.root, "kitchen/sources/flour"));
    expect((await s.pins())[0]).toMatchObject({ id: "flour", moved: false });
    expect((await s.pins())[0]!.problem).toBeUndefined();
    renameSync(join(s.root, "kitchen/sources/flour"), join(s.root, "flour-far"));
    symlinkSync(join(s.root, "flour-far"), join(s.root, "kitchen/sources/flour"));
    expect((await s.ask("DELETE", `${UNIT}/pins/flour`)).status).toBe(200);
    expect(await s.pins()).toEqual([]);
  });
});

describe("a pin another process holds", () => {
  it("is refused in a few seconds, and the stages that read it are left as they were", { timeout: 60_000 }, async () => {
    const s = await studio();
    await s.ask("PUT", `${UNIT}/pins/flour`, FLOUR);
    s.put("kitchen/sources/flour/takes/one.wav", "one, said again");
    const { lock } = (await placeIn(s.root, s.episode, join(s.episode, "source/pins/flour.json")))!;
    const before = s.lines().length;
    await withLibraryLocks(s.root, [lock], async () => {
      const answers = await Promise.all([s.ask("DELETE", `${UNIT}/pins/flour`), s.ask("POST", `${UNIT}/pins/flour/renew`)]);
      for (const answer of answers) expect(answer).toMatchObject({ status: 409, body: { error: "pin-busy", retryable: true } });
    });
    expect(s.lines()).toHaveLength(before);
    expect(await s.pins()).toMatchObject([{ id: "flour", moved: true }]);
  });
});

describe("two asked at once", () => {
  it("one pin is made, and the other refused", async () => {
    const s = await studio();
    const answers = await Promise.all([s.ask("PUT", `${UNIT}/pins/flour`, FLOUR), s.ask("PUT", `${UNIT}/pins/flour`, { ...FLOUR, usedBy: ["illustrations"] })]);
    expect(answers.map(({ status }) => status).sort()).toEqual([201, 409]);
    expect(answers.find(({ status }) => status === 409)!.body.error).toBe("pin-exists");
    expect([(await s.pins()).length, s.lines().length, s.changes().length]).toEqual([1, 1, 1]);
  });
});

describe("a source that moved", () => {
  it("is said of its pin, and accepted by a renewal: the stages after it, one step, and an undo", async () => {
    const s = await studio();
    await s.ask("PUT", `${UNIT}/pins/flour`, FLOUR);
    const before = (await s.pins())[0]!;
    s.put("kitchen/sources/flour/takes/one.wav", "one, said again");
    const [moved] = await s.pins();
    expect(moved).toMatchObject({ hash: before.hash, moved: true, changed: [{ path: "takes/one.wav", change: "modified" }] });
    // Accepting what was shown before it moved is refused, and so is a pin that is another.
    expect(await s.ask("POST", `${UNIT}/pins/flour/renew`, { expectedSource: before.sourceHash })).toMatchObject({ status: 409, body: { error: "source-changed" } });
    expect(await s.ask("POST", `${UNIT}/pins/flour/renew`, { expectedHash: "0".repeat(64) })).toMatchObject({ status: 409, body: { error: "pin-changed" } });
    expect(s.lines()).toHaveLength(1);

    const renewed = await s.ask("POST", `${UNIT}/pins/flour/renew`, { expectedHash: moved!.hash, expectedSource: moved!.sourceHash });
    expect(renewed).toMatchObject({ status: 200, body: { pin: { id: "flour", moved: false }, changed: [{ path: "takes/one.wav", change: "modified" }] } });
    expect(renewed.body.affected[0]).toBe("narration");
    const [, written, marked] = s.lines();
    expect([marked, written]).toMatchObject([
      { type: "staleness-marked", actor: "human", data: { trigger: "pin:flour" } },
      { type: "file-changed", actor: "human", data: { path: "source/pins/flour.json", previous: expect.any(String) } },
    ]);
    expect(marked!.correlationId).toBe(written!.correlationId);
    expect(s.changes().at(-1)).toMatchObject({ change: "renewed", affected: renewed.body.affected });
    // Undone, the pin is on what it was, and its source reads as moved again.
    expect((await s.undoLast()).status).toBe(200);
    expect((await s.pins())[0]).toMatchObject({ hash: before.hash, moved: true });
  });

  it("renews nothing when nothing changed, and is refused for a pin or a source that is not there", async () => {
    const s = await studio();
    await s.ask("PUT", `${UNIT}/pins/flour`, FLOUR);
    expect((await s.ask("POST", `${UNIT}/pins/flour/renew`)).body).toMatchObject({ changed: [], affected: [] });
    expect([s.lines().length, s.changes().length]).toEqual([1, 1]);
    expect(await s.ask("POST", `${UNIT}/pins/nowhere/renew`)).toMatchObject({ status: 404, body: { error: "unknown-pin" } });
    rmSync(join(s.root, "kitchen/sources/flour"), { recursive: true });
    expect(await s.ask("POST", `${UNIT}/pins/flour/renew`)).toMatchObject({ status: 404, body: { error: "unknown-source" } });
    expect((await s.pins())[0]).toMatchObject({ sourceHash: null, problem: expect.stringContaining("no longer exists") });
  });
});

describe("DELETE a pin", () => {
  it("marks the stages that read it, and can be put back", async () => {
    const s = await studio();
    await s.ask("PUT", `${UNIT}/pins/flour`, FLOUR);
    const [pin] = await s.pins();
    expect(await s.ask("DELETE", `${UNIT}/pins/flour?expectedHash=${"0".repeat(64)}`)).toMatchObject({ status: 409, body: { error: "pin-changed" } });
    expect(await s.ask("DELETE", `${UNIT}/pins/flour?expectedHash=latest`)).toMatchObject({ status: 400, body: { error: "bad-input" } });
    const removed = await s.ask("DELETE", `${UNIT}/pins/flour?expectedHash=${pin!.hash}`);
    expect(removed).toMatchObject({ status: 200, body: { id: "flour" } });
    expect(removed.body.affected[0]).toBe("narration");
    expect(await s.pins()).toEqual([]);
    expect(s.lines().slice(1)).toMatchObject([
      { type: "file-changed", actor: "human", data: { change: "deleted", path: "source/pins/flour.json" } },
      { type: "staleness-marked", actor: "human", data: { trigger: "pin:flour", removed: true } },
    ]);
    expect(s.changes().at(-1)).toMatchObject({ change: "removed", by: "human" });
    expect((await s.undoLast()).status).toBe(200);
    expect(await s.pins()).toEqual([pin]);
    expect(await s.ask("DELETE", `${UNIT}/pins/nowhere`)).toMatchObject({ status: 404, body: { error: "unknown-pin" } });
  });

  it("does not remove one renewed while the removal was at work: what was shown is asked under the file's lock", async () => {
    const s = await studio();
    await s.ask("PUT", `${UNIT}/pins/flour`, FLOUR);
    const [pin] = await s.pins();
    const file = join(s.episode, "source/pins/flour.json");
    const { lock } = (await placeIn(s.root, s.episode, file))!;
    let removal: ReturnType<typeof s.ask>;
    // Another writer has the pin's file: the removal has read the pin, and waits.
    await withLibraryLocks(s.root, [lock], async () => {
      removal = s.ask("DELETE", `${UNIT}/pins/flour?expectedHash=${pin!.hash}`);
      // It waits for a lock, so it has read the pin: nothing else in this gateway asks for one.
      while (!fileLockAsked(lock)) await new Promise((resolve) => setTimeout(resolve, 10));
      await new Promise((resolve) => setTimeout(resolve, 200));
      writeFileSync(file, readFileSync(file, "utf-8").replace('"pinnedAt": "2', '"pinnedAt": "3'));
    });
    expect(await removal!).toMatchObject({ status: 409, body: { error: "pin-changed" } });
    expect(await s.pins()).toMatchObject([{ id: "flour", pinnedAt: expect.stringMatching(/^3/) }]);
    expect(s.changes().filter(({ change }) => change === "removed")).toEqual([]);
    expect(s.lines().filter(({ type }) => type === "staleness-marked")).toEqual([]);
  });

  it("removes one that cannot be read, whose readers are every stage; never the style's", async () => {
    const s = await studio();
    s.put("kitchen/series/basics/episodes/bread/source/pins/broken.json", "{");
    s.put("kitchen/series/basics/episodes/bread/source/pins/style.json", "{}");
    expect(await s.pins()).toMatchObject([{ id: "broken", source: null, problem: expect.any(String) }, { id: "style" }]);
    const stages = (await s.ask("GET", `${UNIT}/status`)).body.data.stages.length;
    expect((await s.ask("DELETE", `${UNIT}/pins/broken`)).body.affected).toHaveLength(stages);
    expect(await s.ask("DELETE", `${UNIT}/pins/style`)).toMatchObject({ status: 409, body: { error: "style-pin" } });
  });
});

describe("a name that is no unit's (ADR-0097)", () => {
  const NAMES = ["..", "a/b", ".x", "_x", ""];
  const refused = { status: 400, body: { error: "BAD_REQUEST", details: { reason: "UNIT_NAME" } } };

  it("is refused by every route of an episode's spec, sources and footage, to a person and to the agent alike", async () => {
    const s = await studio();
    const ask = await s.asWritten();
    const unit = (names: { channel?: string; series?: string; episode?: string }) =>
      `/api/channels/${encodeURIComponent(names.channel ?? "kitchen")}/series/${encodeURIComponent(names.series ?? "basics")}/episodes/${encodeURIComponent(names.episode ?? "bread")}`;
    const routes = [
      ["GET", "/status"], ["POST", "/stages/spec/approve", {}], ["POST", "/stages/spec/reject", { note: "no" }],
      ["GET", "/pins"], ["PUT", "/pins/flour", FLOUR], ["POST", "/pins/flour/renew", {}], ["DELETE", "/pins/flour"],
      ["GET", "/footage"], ["POST", "/footage", { files: ["/nowhere.mp4"] }], ["PATCH", "/footage/clip", { notes: "x" }],
    ] as const;
    for (const who of ["person", "agent"] as const) {
      for (const name of NAMES) {
        expect(await ask("GET", `/api/channels/${encodeURIComponent(name)}/sources`, undefined, who), `sources of ${name}`).toMatchObject(refused);
        for (const word of ["channel", "series", "episode"] as const) {
          for (const [method, tail, body] of routes) {
            expect(await ask(method, `${unit({ [word]: name })}${tail}`, body, who), `${method} ${tail} ${word} ${name} [${who}]`).toMatchObject(refused);
          }
        }
        // A source is named in a body, and joined: held as a unit is.
        expect(await ask("PUT", `${UNIT}/pins/flour`, { ...FLOUR, source: { kind: "channel-source", name } }, who), `a source ${name}`).toMatchObject(refused);
        // An episode pinned, too; left empty it names nothing, and the body is not one the route takes.
        for (const source of [{ series: name, episode: "stock" }, { series: "basics", episode: name }]) {
          expect(await ask("PUT", `${UNIT}/pins/pot`, { usedBy: ["illustrations"], source: { kind: "episode", ...source } }, who), JSON.stringify(source))
            .toMatchObject(name === "" ? { status: 400, body: { error: "bad-input" } } : refused);
        }
      }
    }
    expect([s.lines(), s.changes(), existsSync(join(s.episode, "source"))]).toEqual([[], [], false]);
  });
});
