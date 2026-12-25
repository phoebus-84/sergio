// ---------------------------------------------------------------------------
// A project of the library on a disk that does not answer (ADR-0073)
// ---------------------------------------------------------------------------
// Every change of a file looks at the whole library first, and a channel may be
// kept on a disk that is asleep or gone. A person's changes elsewhere are
// answered all the same; the agent's are refused, in words a person can act on;
// and when the disk is back all is as before. The thread that looks is really
// held here (contracts scripts/lib/silent-disk.mjs).
// ---------------------------------------------------------------------------

import { afterAll, beforeAll, expect, it } from "vitest";
import Fastify from "fastify";
import multipart from "@fastify/multipart";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beginThread, threads } from "@studio/contracts/src/look-threads.mjs";
import { createFilm, createScene, createShot } from "@studio/film";
import { registerErrorHandler } from "../src/errors/middleware.js";
import { registerPersonWrites } from "../src/journal/person-writes.js";
import { registerFilmRoutes } from "../src/routes/films.js";
import { registerWorkspaceFileRoutes } from "../src/routes/workspace-files.js";

const HELD = new URL("../../contracts/scripts/lib/silent-disk.mjs", import.meta.url).href;
const was = { ...threads };
const top = realpathSync(mkdtempSync(join(tmpdir(), "gw-looks-silent-")));
const root = join(top, "library");
beforeAll(() => {
  Object.assign(threads, { silentMs: 300, begin: () => beginThread(["--import", HELD]) });
});
afterAll(() => {
  rmSync(join(top, "silent"), { force: true });
  Object.assign(threads, was);
  rmSync(top, { recursive: true, force: true });
});

it("a person's write and move elsewhere are answered, the agent's refused with what to do, by the file routes and the others; when the disk is back, the agent's are made", async () => {
  mkdirSync(join(root, "near"), { recursive: true });
  writeFileSync(join(root, "near", "notes.md"), "as it was");
  mkdirSync(join(top, "silent-disk", "far", "series"), { recursive: true });
  symlinkSync(join(top, "silent-disk", "far"), join(root, "far"));
  createFilm(root, { slug: "tide", title: "Tide" });
  createScene(root, { film: "tide", slug: "010-shore", title: "The shore" });
  createShot(root, { film: "tide", scene: "010-shore", slug: "010-sky", title: "The sky", source: "generated" });
  const app = Fastify();
  registerErrorHandler(app);
  app.decorateRequest("principal", "agent");
  app.addHook("preHandler", async (request) => {
    (request as { principal?: string }).principal = request.headers["x-test-principal"] === "operator" ? "operator" : "agent";
  });
  await app.register(multipart);
  registerPersonWrites(app, root);
  registerFilmRoutes(app, { root });
  registerWorkspaceFileRoutes(app, { root, level: "channel", prefix: "/api/channels/:channel" });
  await app.ready();
  const NEAR = "/api/channels/near";
  const asked = {
    write: (who: string) => app.inject({ method: "PUT", url: `${NEAR}/files`, headers: { "x-test-principal": who }, payload: { path: "notes.md", content: who } }),
    move: (who: string, from = "notes.md", to = "moved.md") => app.inject({ method: "POST", url: `${NEAR}/move`, headers: { "x-test-principal": who }, payload: { from, to } }),
    shot: (who: string, slug: string) => app.inject({ method: "POST", url: "/api/films/tide/scenes/010-shore/shots", headers: { "x-test-principal": who }, payload: { slug, title: "A shot", source: "generated" } }),
  };
  writeFileSync(join(top, "silent"), "");
  for (const res of [await asked.write("operator"), await asked.move("operator"), await asked.move("operator", "moved.md", "notes.md"), await asked.shot("operator", "020-sea")]) expect(res.statusCode, res.body).toBeLessThan(300);
  for (const [what, res] of Object.entries({ write: await asked.write("agent"), move: await asked.move("agent"), shot: await asked.shot("agent", "030-sand") })) {
    expect(res.statusCode, `${what}: ${res.body}`).toBe(409);
    expect(res.json(), what).toMatchObject({ error: "FILE_BUSY", message: expect.stringMatching(/^far does not answer: .*Nothing was changed.*try again$/s) });
  }
  expect(readFileSync(join(root, "near", "notes.md"), "utf-8")).toBe("operator");
  rmSync(join(top, "silent"));
  let last = await asked.write("agent");
  while (last.statusCode === 409) last = await asked.write("agent");
  expect(last.statusCode, last.body).toBe(200);
  await app.close();
});
