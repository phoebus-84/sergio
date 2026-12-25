// A style that cannot be applied to a channel or a series just made (#299):
// the route takes back what it wrote, the style's copy and the unit's files,
// and nothing else. Here the style's application is made to fail after it
// wrote, and, in one case, while another writer makes a series in the
// channel.

import { afterEach, describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import { copyFileSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { validateLibraryAnswer } from "@studio/contracts/src/library-answers.mjs";

const during = vi.hoisted(() => ({ apply: null as null | ((root: string, target: { project: string; series?: string }) => void) }));

vi.mock("@studio/style", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@studio/style")>();
  return {
    ...actual,
    applyStyle: async (...args: Parameters<typeof actual.applyStyle>) => {
      if (!during.apply) return actual.applyStyle(...args);
      const [root, target] = args;
      // The template's copy and its binding written, as applyStyle writes them, then a refusal.
      const dir = target.series ? join(root, target.project, "series", target.series, "style") : join(root, target.project, "style");
      const template = actual.findStyle(root, args[2].style!, { project: target.project }).path;
      for (const file of actual.folderFiles(template)) {
        mkdirSync(dirname(join(dir, file)), { recursive: true });
        copyFileSync(join(template, file), join(dir, file));
      }
      writeFileSync(join(dir, "style.yaml"), "kind: StyleBinding\n");
      during.apply(root, target);
      throw new actual.StyleError("the style's copy does not hold", "bad-style");
    },
  };
});

const { registerLibraryCreationRoutes } = await import("../src/routes/library-units.js");

const roots: string[] = [];
afterEach(async () => {
  during.apply = null;
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function gateway() {
  const root = await mkdtemp(join(tmpdir(), "gw-library-undo-"));
  roots.push(root);
  const app = Fastify();
  registerLibraryCreationRoutes(app, { root });
  await app.ready();
  const post = (url: string, payload: unknown) => app.inject({ method: "POST", url, payload: payload as object });
  const snapshot = (dir: string): Record<string, string> => {
    const out: Record<string, string> = {};
    const walk = (at: string) => {
      for (const name of readdirSync(at).filter((each) => each !== ".locks")) {
        const full = join(at, name);
        if (statSync(full).isDirectory()) {
          out[`${relative(dir, full)}/`] = "";
          walk(full);
        } else out[relative(dir, full)] = readFileSync(full, "utf-8");
      }
    };
    walk(dir);
    return out;
  };
  return { root, post, snapshot };
}

describe("a style that cannot be applied to a unit just made (#299)", () => {
  it("takes back the channel and its style's copy, leaves the name free, and refuses with the style's error", async () => {
    const { root, post } = await gateway();
    during.apply = () => {};
    const refused = await post("/api/channels", { slug: "harbour", title: "Harbour", style: "risograph" });
    expect(refused.statusCode).toBe(422);
    expect(validateLibraryAnswer("UnitCreationRefusal", refused.json())).toEqual([]);
    expect(refused.json()).toMatchObject({ error: "bad-style" });
    expect(refused.json().details?.left).toBeUndefined();
    // Beside the count of what was moved in the library, the engine's own.
    expect(readdirSync(root).filter((name) => name !== ".locks")).toEqual([]);
    during.apply = null;
    expect((await post("/api/channels", { slug: "harbour", title: "Harbour" })).statusCode).toBe(201);
  });

  it("keeps a series another writer made in the channel while its style was applied, and says what stayed", async () => {
    const { root, post, snapshot } = await gateway();
    during.apply = (library) => {
      mkdirSync(join(library, "harbour", "series", "nets"));
      writeFileSync(join(library, "harbour", "series", "nets", "series.json"), "{\"title\":\"Nets\"}\n");
    };
    const refused = await post("/api/channels", { slug: "harbour", title: "Harbour", style: "risograph" });
    expect(refused.statusCode).toBe(422);
    const body = refused.json();
    expect(validateLibraryAnswer("UnitCreationRefusal", body)).toEqual([]);
    expect(body.details.left).toEqual(["harbour", join("harbour", "series")]);
    expect(body.message).toMatch(/stayed/);
    expect(JSON.stringify(body)).not.toContain(root);
    // Only the other writer's series is left: none of the channel's files, none of the style's.
    expect(snapshot(join(root, "harbour"))).toEqual({ "series/": "", "series/nets/": "", "series/nets/series.json": "{\"title\":\"Nets\"}\n" });
  });

  it("takes back a series and its style's copy, and nothing of its channel", async () => {
    const { root, post, snapshot } = await gateway();
    expect((await post("/api/channels", { slug: "harbour", title: "Harbour" })).statusCode).toBe(201);
    const before = snapshot(root);
    during.apply = () => {};
    const refused = await post("/api/channels/harbour/series", { slug: "tides", title: "Tides", style: "risograph" });
    expect(refused.statusCode).toBe(422);
    expect(snapshot(root)).toEqual(before);
  });

  it("keeps a file another writer put in the new style/ while the style was applied, and names what stayed", async () => {
    const { root, post, snapshot } = await gateway();
    during.apply = (library) => {
      writeFileSync(join(library, "harbour", "style", "notes.md"), "someone else's\n");
    };
    const refused = await post("/api/channels", { slug: "harbour", title: "Harbour", style: "risograph" });
    expect(refused.statusCode).toBe(422);
    expect(validateLibraryAnswer("UnitCreationRefusal", refused.json())).toEqual([]);
    expect(refused.json().details.left).toEqual(["harbour", join("harbour", "style")]);
    expect(snapshot(join(root, "harbour"))).toEqual({ "style/": "", "style/notes.md": "someone else's\n" });
  });
});
