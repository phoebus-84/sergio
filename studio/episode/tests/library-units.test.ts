// A channel and a series made on disk (#299): one implementation for the
// agent's tools and the gateway's routes. Made once with only a name and a
// title, never over anything: a name a channel, a series, a film or any
// folder already has is refused, and nothing is written.

import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { load as loadYaml } from "js-yaml";
import { LibraryUnitError, createChannelWorkspace, createSeriesWorkspace } from "../src/library-units.js";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function library(): string {
  const root = mkdtempSync(join(tmpdir(), "library-units-"));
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

async function refusal(promise: Promise<unknown>): Promise<LibraryUnitError> {
  const error = await promise.then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(LibraryUnitError);
  return error as LibraryUnitError;
}

describe("a channel made on disk (#299)", () => {
  it("is made with a name and a title alone, and says what it wrote, by its place in the library", async () => {
    const root = library();
    const made = await createChannelWorkspace(root, { slug: "lessons", title: "  Lessons  " });
    expect(made).toMatchObject({ kind: "channel", slug: "lessons", path: join(root, "lessons") });
    expect(made.createdFiles).toContain(join("lessons", "channel.json"));
    expect(made.existingFiles).toEqual([]);
    expect(JSON.parse(readFileSync(join(root, "lessons", "channel.json"), "utf-8"))).toMatchObject({ slug: "lessons", title: "Lessons", description: "" });
    expect(statSync(join(root, "lessons", "series")).isDirectory()).toBe(true);
  });

  it("is refused the second time, name-taken by a channel, and nothing on disk changes", async () => {
    const root = library();
    await createChannelWorkspace(root, { slug: "lessons", title: "Lessons", description: "First." });
    const before = snapshot(root);
    const error = await refusal(createChannelWorkspace(root, { slug: "lessons", title: "Other", description: "Second." }));
    expect(error.code).toBe("name-taken");
    expect(error.details).toEqual({ takenBy: "channel", unit: "lessons" });
    expect(snapshot(root)).toEqual(before);
  });

  it("is refused a film's name, and a folder's that is neither, writing nothing in either", async () => {
    const root = library();
    mkdirSync(join(root, "tide"));
    writeFileSync(join(root, "tide", "film.yaml"), "kind: Film\n");
    mkdirSync(join(root, "notes"));
    const before = snapshot(root);
    expect((await refusal(createChannelWorkspace(root, { slug: "tide", title: "Tide" }))).details).toEqual({ takenBy: "film", unit: "tide" });
    expect((await refusal(createChannelWorkspace(root, { slug: "notes", title: "Notes" }))).details).toEqual({ takenBy: "folder", unit: "notes" });
    expect(snapshot(root)).toEqual(before);
  });

  it("makes one of two asked at once, and refuses the other", async () => {
    const root = library();
    const both = await Promise.allSettled([
      createChannelWorkspace(root, { slug: "lessons", title: "One" }),
      createChannelWorkspace(root, { slug: "lessons", title: "Two" }),
    ]);
    expect(both.map((r) => r.status).sort()).toEqual(["fulfilled", "rejected"]);
    const lost = both.find((r) => r.status === "rejected") as PromiseRejectedResult;
    expect((lost.reason as LibraryUnitError).code).toBe("name-taken");
  });

  it("refuses a slug, a title or a description out of bounds, naming the field, and writes nothing", async () => {
    const root = library();
    for (const [input, code, field] of [
      [{ slug: "../escape", title: "Escape" }, "bad-slug", "slug"],
      [{ slug: "Lessons", title: "Lessons" }, "bad-slug", "slug"],
      [{ slug: "lessons", title: "   " }, "bad-input", "title"],
      [{ slug: "lessons", title: "x".repeat(121) }, "bad-input", "title"],
      [{ slug: "lessons", title: "Lessons", description: "x".repeat(2001) }, "bad-input", "description"],
      [{ slug: "lessons", title: "Lessons", pipelineYaml: "- a list" }, "bad-input", "pipeline"],
    ] as const) {
      const error = await refusal(createChannelWorkspace(root, input as never));
      expect([error.code, error.details?.field], JSON.stringify(input)).toEqual([code, field]);
    }
    expect(readdirSync(root)).toEqual([]);
  });
});

describe("a series made on disk (#299)", () => {
  it("is made in a channel with a name and a title alone, once", async () => {
    const root = library();
    await createChannelWorkspace(root, { slug: "lessons", title: "Lessons" });
    const made = await createSeriesWorkspace(root, { channel: "lessons", slug: "physics", title: "Physics" });
    expect(made).toMatchObject({ kind: "series", slug: "lessons/physics", path: join(root, "lessons", "series", "physics") });
    expect(made.createdFiles).toContain(join("lessons", "series", "physics", "series.json"));
    const before = snapshot(root);
    const error = await refusal(createSeriesWorkspace(root, { channel: "lessons", slug: "physics", title: "Again" }));
    expect([error.code, error.details]).toEqual(["name-taken", { takenBy: "series", unit: "lessons/physics" }]);
    expect(snapshot(root)).toEqual(before);
  });

  it("is refused in a channel that is not there, or in a film, and makes neither", async () => {
    const root = library();
    mkdirSync(join(root, "tide"));
    writeFileSync(join(root, "tide", "film.yaml"), "kind: Film\n");
    const missing = await refusal(createSeriesWorkspace(root, { channel: "lessons", slug: "physics", title: "Physics" }));
    expect([missing.code, missing.details]).toEqual(["no-channel", { level: "channel", unit: "lessons" }]);
    const film = await refusal(createSeriesWorkspace(root, { channel: "tide", slug: "physics", title: "Physics" }));
    expect(film.code).toBe("no-channel");
    expect(film.message).toMatch(/film/);
    expect(existsSync(join(root, "lessons"))).toBe(false);
    expect(existsSync(join(root, "tide", "series"))).toBe(false);
  });

  it("reads a channel made by the runtime's init, which has no channel.json, as a channel", async () => {
    const root = library();
    mkdirSync(join(root, "lessons", ".workspace"), { recursive: true });
    writeFileSync(join(root, "lessons", ".workspace", "contract.json"), "{}\n");
    await expect(createSeriesWorkspace(root, { channel: "lessons", slug: "physics", title: "Physics" })).resolves.toMatchObject({ kind: "series" });
  });

  it("writes nothing through a link that leads out of the library", async () => {
    const root = library();
    const outside = library();
    await createChannelWorkspace(root, { slug: "lessons", title: "Lessons" });
    rmSync(join(root, "lessons", "series"), { recursive: true });
    symlinkSync(outside, join(root, "lessons", "series"));
    const error = await refusal(createSeriesWorkspace(root, { channel: "lessons", slug: "physics", title: "Physics" }));
    expect(error.code).toBe("outside-library");
    expect(readdirSync(outside)).toEqual([]);
  });
});

describe("a title written into a unit's front matter (#299)", () => {
  it("stays the title, whatever it holds: a colon, a quote or a line of its own cannot write another key", async () => {
    const root = library();
    const title = 'Notes: "first"\nchannelId: other';
    await createChannelWorkspace(root, { slug: "lessons", title });
    await createSeriesWorkspace(root, { channel: "lessons", slug: "physics", title });
    for (const [file, key] of [[join(root, "lessons", "channel.md"), "channelId"], [join(root, "lessons", "series", "physics", "series.md"), "seriesId"]] as const) {
      const front = loadYaml(readFileSync(file, "utf-8").split("---")[1]!) as Record<string, unknown>;
      expect(front.title).toBe(title);
      expect(front[key]).toBe(key === "channelId" ? "lessons" : "physics");
      expect(Object.keys(front).sort()).toEqual(["createdAt", key, "title"].sort());
    }
  });
});

describe("a caller's own check before anything is written (#299)", () => {
  it("is asked only once every check has passed, and a refusal of it writes nothing", async () => {
    const root = library();
    let asked = 0;
    const check = () => {
      asked += 1;
      throw new Error("the style asked for is not there");
    };
    await refusal(createChannelWorkspace(root, { slug: "Lessons", title: "Lessons" }, check));
    await refusal(createSeriesWorkspace(root, { channel: "lessons", slug: "physics", title: "Physics" }, check));
    expect(asked).toBe(0);
    await expect(createChannelWorkspace(root, { slug: "lessons", title: "Lessons" }, check)).rejects.toThrow(/not there/);
    expect(asked).toBe(1);
    expect(readdirSync(root)).toEqual([]);
    await createChannelWorkspace(root, { slug: "lessons", title: "Lessons" });
    const before = snapshot(root);
    await expect(createSeriesWorkspace(root, { channel: "lessons", slug: "physics", title: "Physics" }, check)).rejects.toThrow(/not there/);
    expect(asked).toBe(2);
    expect(snapshot(root)).toEqual(before);
  });
});
