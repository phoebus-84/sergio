// A channel and a series made on disk by the gateway's routes (#299,
// ADR-0083): once, with a name and a title, never over anything, and never
// removing what this call did not write. The system's writes are wrapped
// here so that a test can make one fail, or let another writer in between.

import { afterEach, describe, expect, it, vi } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { parse as loadYaml } from "yaml";

const io = vi.hoisted(() => ({
  /** Called before each exclusive file write of the code under test; may throw. */
  beforeFile: null as null | ((target: string) => void),
  /** Called after each folder the code under test made. */
  afterFolder: null as null | ((dir: string) => void),
}));

vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    writeFile: async (...args: Parameters<typeof actual.writeFile>) => {
      io.beforeFile?.(String(args[0]));
      return actual.writeFile(...args);
    },
    mkdir: async (...args: Parameters<typeof actual.mkdir>) => {
      const made = await actual.mkdir(...args);
      io.afterFolder?.(String(args[0]));
      return made;
    },
  };
});

const { UnitCreationError, createChannel, createSeries } = await import("../src/workspace/create-units.js");
type UnitCreationErrorType = InstanceType<typeof UnitCreationError>;

const roots: string[] = [];
afterEach(() => {
  io.beforeFile = null;
  io.afterFolder = null;
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function library(): string {
  const root = mkdtempSync(join(tmpdir(), "create-units-"));
  roots.push(root);
  return root;
}

/** Every file and folder under `dir`, with a file's bytes: what "nothing changed" is compared on. */
function snapshot(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (at: string) => {
    for (const name of readdirSync(at)) {
      const full = join(at, name);
      const key = relative(dir, full);
      if (statSync(full).isDirectory()) {
        out[`${key}/`] = "";
        walk(full);
      } else out[key] = readFileSync(full, "utf-8");
    }
  };
  walk(dir);
  return out;
}

async function refusal(promise: Promise<unknown>): Promise<UnitCreationErrorType> {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(UnitCreationError);
  return error as UnitCreationErrorType;
}

describe("a channel made on disk (#299)", () => {
  it("is made with a name and a title alone, and says what it wrote, by its place in the library", async () => {
    const root = library();
    const made = await createChannel(root, { slug: "lessons", title: "  Lessons  " });
    expect(made).toMatchObject({ kind: "channel", slug: "lessons", title: "Lessons" });
    expect(made.createdFiles).toContain(join("lessons", "channel.json"));
    expect(JSON.parse(readFileSync(join(root, "lessons", "channel.json"), "utf-8"))).toMatchObject({ slug: "lessons", title: "Lessons", description: "" });
    expect(statSync(join(root, "lessons", "series")).isDirectory()).toBe(true);
  });

  it("is refused the second time, name-taken by a channel, and nothing on disk changes", async () => {
    const root = library();
    await createChannel(root, { slug: "lessons", title: "Lessons", description: "First." });
    const before = snapshot(root);
    const error = await refusal(createChannel(root, { slug: "lessons", title: "Other", description: "Second." }));
    expect([error.code, error.details]).toEqual(["name-taken", { takenBy: "channel", unit: "lessons" }]);
    expect(snapshot(root)).toEqual(before);
  });

  it("is refused a film's name, a bare folder's (a channel to the listing) and a file's, writing nothing", async () => {
    const root = library();
    mkdirSync(join(root, "tide"));
    writeFileSync(join(root, "tide", "film.yaml"), "kind: Film\n");
    mkdirSync(join(root, "notes"));
    writeFileSync(join(root, "loose"), "a file\n");
    const before = snapshot(root);
    expect((await refusal(createChannel(root, { slug: "tide", title: "Tide" }))).details).toEqual({ takenBy: "film", unit: "tide" });
    expect((await refusal(createChannel(root, { slug: "notes", title: "Notes" }))).details).toEqual({ takenBy: "channel", unit: "notes" });
    expect((await refusal(createChannel(root, { slug: "loose", title: "Loose" }))).details).toEqual({ takenBy: "folder", unit: "loose" });
    expect(snapshot(root)).toEqual(before);
  });

  it("makes one of two asked at once, and refuses the other", async () => {
    const root = library();
    const both = await Promise.allSettled([
      createChannel(root, { slug: "lessons", title: "One" }),
      createChannel(root, { slug: "lessons", title: "Two" }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const lost = both.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((lost.reason as UnitCreationErrorType).code).toBe("name-taken");
  });

  it("takes the engine's names only, and refuses a text out of bounds, naming the field, writing nothing", async () => {
    const root = library();
    for (const [input, code, field] of [
      [{ slug: "../escape", title: "Escape" }, "bad-slug", "slug"],
      [{ slug: "Lessons", title: "Lessons" }, "bad-slug", "slug"],
      [{ slug: "a--b", title: "Lessons" }, "bad-slug", "slug"],
      [{ slug: "x".repeat(65), title: "Lessons" }, "bad-slug", "slug"],
      [{ slug: "lessons", title: "   " }, "bad-input", "title"],
      [{ slug: "lessons", title: "x".repeat(121) }, "bad-input", "title"],
      [{ slug: "lessons", title: "Lessons", description: "x".repeat(2001) }, "bad-input", "description"],
    ] as const) {
      const error = await refusal(createChannel(root, input as never));
      expect([error.code, error.details?.field], JSON.stringify(input)).toEqual([code, field]);
    }
    expect(readdirSync(root)).toEqual([]);
  });

  it("keeps a title one value in its front matter, whatever it holds", async () => {
    const root = library();
    const title = 'Notes: "first"\nchannelId: other';
    await createChannel(root, { slug: "lessons", title });
    const front = loadYaml(readFileSync(join(root, "lessons", "channel.md"), "utf-8").split("---")[1]!) as Record<string, unknown>;
    expect(front).toMatchObject({ channelId: "lessons", title });
    expect(Object.keys(front).sort()).toEqual(["channelId", "createdAt", "title"]);
  });
});

describe("a pipeline written with a unit, read as the runtime reads it (#299)", () => {
  it("is refused where a model it says is not there, does other work, or is for no kind of work (ADR-0096)", async () => {
    const root = library();
    const says = (role: string, model: string) => `models:\n  ${role}: ${model}`;
    for (const [pipeline, why] of [
      [says("still-from-prompt", "fal:someone/gone@v1"), /there is no such model\. These would do/],
      [says("words-timed", "elevenlabs:text-to-speech"), /it does other work/],
      [says("still-from-promt", "fal:someone/gone@v1"), /no kind of work "still-from-promt"/],
      [says("still-from-prompt", "someone"), /"someone" is not a model's id/],
    ] as const) {
      const error = await refusal(createChannel(root, { slug: "other", title: "Other", pipeline }));
      expect([error.code, error.details?.field], pipeline).toEqual(["bad-input", "pipeline"]);
      expect(error.message).toMatch(why);
    }
    await createChannel(root, { slug: "timed", title: "Timed", pipeline: says("words-timed", "elevenlabs:forced-alignment") });
    expect(readFileSync(join(root, "timed", "pipeline.yaml"), "utf-8")).toContain("elevenlabs:forced-alignment");
  }, 60_000);

  it("is written when the runtime takes it, and refused bad-input when it would fail every unit under it", async () => {
    const root = library();
    await createChannel(root, { slug: "lessons", title: "Lessons", pipeline: "pipeline: series-production" });
    expect(readFileSync(join(root, "lessons", "pipeline.yaml"), "utf-8")).toBe("pipeline: series-production\n");
    for (const pipeline of ["pipeline: 123", "pipeline: Not An Id", "pipeline: {stages: []}", "- a list", "a: [", 123, { pipeline: "x" }]) {
      const error = await refusal(createChannel(root, { slug: "other", title: "Other", pipeline }));
      expect([error.code, error.details?.field], JSON.stringify(pipeline)).toEqual(["bad-input", "pipeline"]);
    }
    expect(existsSync(join(root, "other"))).toBe(false);
  });
});

describe("a series made on disk (#299)", () => {
  it("is made in a channel with a name and a title alone, once", async () => {
    const root = library();
    await createChannel(root, { slug: "lessons", title: "Lessons" });
    const made = await createSeries(root, "lessons", { slug: "physics", title: "Physics" });
    expect(made).toMatchObject({ kind: "series", channel: "lessons", slug: "physics" });
    expect(made.createdFiles).toContain(join("lessons", "series", "physics", "series.json"));
    const before = snapshot(root);
    const error = await refusal(createSeries(root, "lessons", { slug: "physics", title: "Again" }));
    expect([error.code, error.details]).toEqual(["name-taken", { takenBy: "series", unit: "lessons/physics" }]);
    expect(snapshot(root)).toEqual(before);
  });

  it("is made in whatever the listing calls a channel, and refused where there is none or a film", async () => {
    const root = library();
    mkdirSync(join(root, "bare"));
    await expect(createSeries(root, "bare", { slug: "physics", title: "Physics" })).resolves.toMatchObject({ kind: "series" });
    mkdirSync(join(root, "tide"));
    writeFileSync(join(root, "tide", "film.yaml"), "kind: Film\n");
    const missing = await refusal(createSeries(root, "lessons", { slug: "physics", title: "Physics" }));
    expect([missing.code, missing.details]).toEqual(["no-channel", { level: "channel", unit: "lessons" }]);
    const film = await refusal(createSeries(root, "tide", { slug: "physics", title: "Physics" }));
    expect(film.code).toBe("no-channel");
    expect(existsSync(join(root, "lessons"))).toBe(false);
    expect(existsSync(join(root, "tide", "series"))).toBe(false);
  });

  it("writes nothing through a link that leads out of the library", async () => {
    const root = library();
    const outside = library();
    await createChannel(root, { slug: "lessons", title: "Lessons" });
    rmSync(join(root, "lessons", "series"), { recursive: true });
    symlinkSync(outside, join(root, "lessons", "series"));
    const error = await refusal(createSeries(root, "lessons", { slug: "physics", title: "Physics" }));
    expect(error.code).toBe("outside-library");
    expect(readdirSync(outside)).toEqual([]);
  });
});

describe("a making that fails takes back what it wrote, and nothing else (#299)", () => {
  it("leaves nothing of a unit whose write failed, the name free, and no place of the machine in the error", async () => {
    const root = library();
    let writes = 0;
    io.beforeFile = (target) => {
      if (++writes === 3) throw Object.assign(new Error(`EACCES: permission denied, open '${target}'`), { code: "EACCES", syscall: "open", path: target });
    };
    const error = await refusal(createChannel(root, { slug: "lessons", title: "Lessons" }));
    expect(error.code).toBe("write-failed");
    expect(error.message).not.toContain(root);
    expect(JSON.stringify(error.details ?? {})).not.toContain(root);
    expect(readdirSync(root)).toEqual([]);
    io.beforeFile = null;
    await expect(createChannel(root, { slug: "lessons", title: "Lessons" })).resolves.toMatchObject({ slug: "lessons" });

    // A series' too, and the channel's own files are untouched.
    const before = snapshot(root);
    writes = 0;
    io.beforeFile = (target) => {
      if (++writes === 4) throw Object.assign(new Error(`EIO: i/o error, open '${target}'`), { code: "EIO", syscall: "open", path: target });
    };
    expect((await refusal(createSeries(root, "lessons", { slug: "physics", title: "Physics" }))).code).toBe("write-failed");
    expect(snapshot(root)).toEqual(before);
  });

  it("refuses name-taken, and keeps every file of another writer making the same unit at the same time", async () => {
    const root = library();
    const dir = join(root, "tide");
    // Another writer (as the runtime's init would) fills the folder the moment it appears.
    io.afterFolder = (made) => {
      if (made !== dir) return;
      io.afterFolder = null;
      mkdirSync(join(dir, "brand"));
      writeFileSync(join(dir, "brand", "logo-notes.md"), "someone else's\n");
      writeFileSync(join(dir, "channel.md"), "---\ntitle: init\n---\n", { flag: "wx" });
    };
    const error = await refusal(createChannel(root, { slug: "tide", title: "Tide" }));
    // The folder stays, the other writer's: the refusal says so.
    expect([error.code, error.details]).toEqual(["name-taken", { takenBy: "channel", unit: "tide", left: ["tide"] }]);
    expect(error.message).not.toContain(root);
    expect(error.message).toMatch(/tide stayed/);
    expect(snapshot(dir)).toEqual({ "brand/": "", "brand/logo-notes.md": "someone else's\n", "channel.md": "---\ntitle: init\n---\n" });
  });

  it("keeps another writer's series made in a channel's new series/ while its own series failed", async () => {
    const root = library();
    mkdirSync(join(root, "lessons"));
    const container = join(root, "lessons", "series");
    io.afterFolder = (made) => {
      if (made !== container) return;
      io.afterFolder = null;
      mkdirSync(join(container, "chemistry"));
      writeFileSync(join(container, "chemistry", "series.json"), "{}\n");
    };
    let writes = 0;
    io.beforeFile = (target) => {
      if (++writes === 2) throw Object.assign(new Error("ENOSPC"), { code: "ENOSPC", syscall: "write", path: target });
    };
    const error = await refusal(createSeries(root, "lessons", { slug: "physics", title: "Physics" }));
    expect([error.code, error.details?.left]).toEqual(["write-failed", [join("lessons", "series")]]);
    expect(error.message).not.toMatch(/nothing of it was kept/);
    expect(snapshot(join(root, "lessons"))).toEqual({ "series/": "", "series/chemistry/": "", "series/chemistry/series.json": "{}\n" });
  });

  it("says what stayed of a unit whose write failed when another writer put things in it, and claims no more", async () => {
    const root = library();
    const dir = join(root, "lessons");
    io.afterFolder = (made) => {
      if (made !== dir) return;
      io.afterFolder = null;
      writeFileSync(join(dir, "notes.md"), "someone else's\n");
    };
    let writes = 0;
    io.beforeFile = (target) => {
      if (++writes === 2) throw Object.assign(new Error("EIO"), { code: "EIO", syscall: "open", path: target });
    };
    const error = await refusal(createChannel(root, { slug: "lessons", title: "Lessons" }));
    expect([error.code, error.details]).toEqual(["write-failed", { unit: "lessons", left: ["lessons"] }]);
    expect(error.message).not.toMatch(/nothing of it was kept/);
    expect(error.message).toMatch(/lessons stayed/);
    expect(error.message).not.toContain(root);
    expect(snapshot(dir)).toEqual({ "notes.md": "someone else's\n" });
  });
});
