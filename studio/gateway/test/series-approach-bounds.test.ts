// What is wrong with a record is said, and never at length (ADR-0082): a file
// of any size is answered in a few kilobytes of problems, to a client, to the
// agent's tools and in the context it gathers. And what is read is what was
// opened, inside its level, whatever its name leads to meanwhile.

import { afterEach, describe, expect, it, vi } from "vitest";
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import Fastify from "fastify";
import { validateSeriesAnswer } from "@studio/contracts/src/series-answers.mjs";
import { gatherContext } from "../../agent/src/context.js";
import { registerApproachTools } from "../../agent/src/approach-tools.js";
import { registerErrorHandler } from "../src/errors/middleware.js";
import { registerSeriesRoutes } from "../src/routes/series.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});
const scratch = () => {
  const dir = mkdtempSync(join(tmpdir(), "gw-approach-bounds-"));
  cleanups.push(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const SERIES = "/api/channels/harbour/series/tides";
const EPISODE = `${SERIES}/episodes/spring`;
const NAMES = { channel: "harbour", series: "tides", episode: "spring" };

async function studio(series: string, episode = '{"title":"Spring","approach":{"direction":"Mine."}}') {
  const root = scratch();
  const at = join(root, "harbour", "series", "tides");
  const dir = join(at, "episodes", "spring");
  mkdirSync(join(dir, "journal"), { recursive: true });
  writeFileSync(join(at, "series.json"), series);
  writeFileSync(join(dir, "episode.json"), episode);
  const app = Fastify();
  registerErrorHandler(app, { libraryRoots: [root] });
  registerSeriesRoutes(app, { root, operatorKey: null });
  await app.ready();
  cleanups.push(() => app.close());
  vi.stubEnv("SERGIO_ENV_FILE", join(root, "no.env"));
  vi.stubEnv("AVG_LIBRARY_ROOT", root);
  vi.stubEnv("AVG_GATEWAY_URL", "http://127.0.0.1:9");
  const tools = new Map<string, any>();
  registerApproachTools({ registerTool: (tool: { name: string }) => tools.set(tool.name, tool) } as never);
  const say = async (params: object) => (await tools.get("pva_approach").execute("call", params)).content[0].text as string;
  return { root, at, dir, app, say };
}

const bad = (count: number, item = "x") => JSON.stringify({ title: "Tides", approach: { picture: { sources: Array(count).fill(item) }, direction: "Slow." } });
const CASES: [string, string][] = [
  ["120,000 sources that are none", bad(120_000)],
  ["5,000 of them", bad(5_000)],
  ["one of 100,000 letters, twice", bad(2, "y".repeat(100_000))],
  ["20,000 parts that are none", JSON.stringify({ title: "Tides", approach: Object.fromEntries(Array.from({ length: 20_000 }, (_, i) => [`part-${i}`, 1])) })],
  ["a part whose name is 200,000 letters", JSON.stringify({ title: "Tides", approach: { ["\u0001".repeat(30_000)]: 1 } })],
];

describe("a record with more wrong in it than is said", () => {
  for (const [name, text] of CASES) {
    it(`${name}, in series.json: the episode is answered and renamed, its own parts with it, and the agent is told in a few words`, async () => {
      const s = await studio(text);
      const read = await s.app.inject({ url: `${EPISODE}/manifest` });
      expect(read.statusCode, read.body.slice(0, 300)).toBe(200);
      expect(validateSeriesAnswer("EpisodeManifestAnswer", read.json())).toEqual([]);
      expect(read.json().approach.direction).toEqual({ value: "Mine.", from: "episode" });
      expect(read.body.length).toBeLessThan(12_000);
      const renamed = await s.app.inject({ method: "PUT", url: `${EPISODE}/manifest`, payload: { set: { title: "Neap" } } });
      expect(renamed.statusCode, renamed.body.slice(0, 300)).toBe(200);
      const series = await s.app.inject({ url: `${SERIES}/manifest` });
      expect(series.statusCode).toBe(200);
      expect(validateSeriesAnswer("SeriesManifestAnswer", series.json())).toEqual([]);
      expect(JSON.stringify(series.json().problems).length).toBeLessThanOrEqual(8_192);
      for (const said of [await s.say(NAMES), await s.say({ ...NAMES, episode: undefined }), (await gatherContext("harbour", "tides", "spring")).summary]) expect(said.length).toBeLessThan(2_500);
    });

    it(`${name}, in episode.json: the series' parts are answered, and what is wrong in a few kilobytes`, async () => {
      const s = await studio('{"approach":{"sound":{"voice":"none"}}}', text);
      const read = await s.app.inject({ url: `${EPISODE}/manifest` });
      expect(read.statusCode).toBe(200);
      expect(validateSeriesAnswer("EpisodeManifestAnswer", read.json())).toEqual([]);
      expect(read.json()).toMatchObject({ title: "Tides", approach: { sound: { voice: { value: "none", from: "series" } } }, approachUnread: [] });
      expect(JSON.stringify(read.json().problems).length).toBeLessThanOrEqual(8_192);
      expect((await s.app.inject({ method: "PUT", url: `${EPISODE}/manifest`, payload: { set: { title: "Neap" } } })).statusCode).toBe(200);
      expect((await s.say(NAMES)).length).toBeLessThan(2_500);
    });
  }
});

describe("an approach refused for more than is said", () => {
  it("is refused in a few kilobytes, changed or made, with how many more there are", async () => {
    const s = await studio('{"title":"Tides"}');
    const { approach } = JSON.parse(bad(20_000));
    for (const [method, url, body, status] of [
      ["PUT", `${SERIES}/manifest`, { set: { approach } }, 422], ["PUT", `${EPISODE}/manifest`, { set: { approach } }, 422], ["POST", `${SERIES}/episodes`, { title: "Ebb", approach }, 400],
      ["PUT", `${SERIES}/manifest`, Object.fromEntries(Array.from({ length: 5_000 }, (_, i) => [`k${i}`, 1])), 400],
      ["PUT", `${EPISODE}/manifest`, Object.fromEntries(Array.from({ length: 5_000 }, (_, i) => [`k${i}`, 1])), 400],
    ] as const) {
      const refused = await s.app.inject({ method, url, payload: body });
      expect(refused.statusCode, refused.body.slice(0, 300)).toBe(status);
      expect(refused.body.length).toBeLessThan(6_000);
      expect(refused.json().details.problems).toHaveLength(5);
      expect(refused.json().details.problemsLeft).toBeGreaterThan(4_000);
      expect(refused.json().message).toMatch(/and \d+ more/);
    }
  });

  it("says a series.json longer than is read of one, and an episode's own parts all the same", async () => {
    const s = await studio(`{"title":"Tides","approach":{"direction":"Slow."}}`.padEnd(256 * 1024 + 1));
    const read = (await s.app.inject({ url: `${EPISODE}/manifest` })).json();
    expect(read).toMatchObject({ approach: { direction: { value: "Mine.", from: "episode" } }, approachUnread: ["series"], problems: expect.arrayContaining([expect.objectContaining({ file: "series.json", code: "unreadable" })]) });
    writeFileSync(join(s.at, "series.json"), `{"title":"Tides","approach":{"direction":"Slow."}}`.padEnd(256 * 1024));
    expect((await s.app.inject({ url: `${SERIES}/manifest` })).json()).toMatchObject({ approach: { direction: { value: "Slow." } }, approachUnread: [] });
  });
});

/** Another process that swaps `file` for a link out of the library and back, as fast as it can, until it is killed. */
async function swapping(file: string, outside: string, inside: string) {
  const child = spawn(process.execPath, ["-e", `
    const fs = require("node:fs"); const [file, out, text] = process.argv.slice(1); let n = 0;
    for (;;) { fs.symlinkSync(out, file + ".a"); fs.renameSync(file + ".a", file); fs.writeFileSync(file + ".b", text); fs.renameSync(file + ".b", file); if (++n === 50) fs.writeFileSync(file + ".on", ""); }
  `, file, outside, inside], { stdio: "ignore" });
  const ended = new Promise((resolve) => child.once("exit", resolve));
  cleanups.push(async () => { child.kill("SIGKILL"); await ended; });
  await vi.waitFor(() => { if (!existsSync(`${file}.on`)) throw new Error("not yet"); }, { timeout: 60_000 });
}

describe("a file changed for a link out of the library as it is read", () => {
  const READS = Number(process.env.SWAP_READS ?? 400);
  for (const [name, url, at] of [["series.json", `${SERIES}/manifest`, "at"], ["episode.json", `${EPISODE}/manifest`, "dir"]] as const) {
    it(`${name}: what is outside is never answered`, async () => {
      const s = await studio('{"title":"Tides"}');
      const outside = join(scratch(), "outside.json");
      writeFileSync(outside, '{"title":"outside","approach":{"direction":"outside"}}');
      const file = join(s[at], name);
      await swapping(file, outside, '{"title":"Within"}');
      const seen: Record<string, number> = {};
      for (let i = 0; i < READS; i += 1) {
        const { statusCode, body } = await s.app.inject({ url });
        const what = body.includes("outside") ? "outside" : body.includes("Within") ? "inside" : `${statusCode}`;
        seen[what] = (seen[what] ?? 0) + 1;
      }
      if (process.env.SWAP_READS) console.log(name, JSON.stringify(seen));
      expect(seen.outside ?? 0).toBe(0);
      expect(readFileSync(outside, "utf-8")).toContain("outside");
    });
  }

  it("is refused by what was opened, whichever part of the way was changed, and where the system does not say its place", async () => {
    const { readCheckedFileSync } = await import("@studio/contracts/src/read-checked.mjs");
    const [root, out] = [scratch(), scratch()];
    const put = (dir: string, text: string) => { mkdirSync(join(dir, "in"), { recursive: true }); writeFileSync(join(dir, "in", "a.json"), text); };
    for (const kernelPlace of [true, false]) {
      for (const [part, swap] of [
        ["the file", () => { rmSync(join(root, "in", "a.json")); symlinkSync(join(out, "in", "a.json"), join(root, "in", "a.json")); }],
        ["a folder on the way", () => { rmSync(join(root, "in"), { recursive: true }); symlinkSync(join(out, "in"), join(root, "in")); }],
      ] as const) {
        rmSync(join(root, "in"), { recursive: true, force: true });
        put(root, "within");
        put(out, "outside");
        expect(readCheckedFileSync(root, join(root, "in", "a.json"), { kernelPlace }).toString()).toBe("within");
        expect(() => readCheckedFileSync(root, join(root, "in", "a.json"), { kernelPlace, beforeOpen: swap }), `${part}, ${kernelPlace}`).toThrow(expect.objectContaining({ code: "PATH_LINK_ESCAPE" }));
      }
    }
  });
});
