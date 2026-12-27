import { describe, it, expect, vi, afterEach } from "vitest";
import { mkdtemp, mkdir, readdir, writeFile, symlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { blenderEpisodePath, registerBlenderTools } from "../src/blender-tools.js";

// Which tool answers a capability is written by `npm run compose`, which a test does not wait for.
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  const readFile = ((...args: Parameters<typeof actual.readFile>) => String(args[0]).endsWith("/composed.json")
    ? Promise.resolve(JSON.stringify({ capabilities: { "scene.create": { provider: "blender" } } }))
    : actual.readFile(...args)) as typeof actual.readFile;
  return { ...actual, readFile };
});

const ref = { channel: "channel", series: "series", episode: "episode" };
const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { force: true, recursive: true }); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "blender-path-")); roots.push(root);
  const episode = join(root, "channel/series/series/episodes/episode");
  await mkdir(episode, { recursive: true });
  return { root, episode };
}
describe("Blender studio adapter", () => {
  it("registers separate create/render/probe/acquisition tools", () => {
    const registerTool = vi.fn();
    registerBlenderTools({ registerTool } as never);
    expect(registerTool.mock.calls.map(([tool]) => tool.name)).toEqual([
      "pva_blender_probe", "pva_blender_create_scene", "pva_blender_render", "pva_poly_haven",
    ]);
  });
  it("uses canonical layout and checks new parent paths, including symlinks", async () => {
    const { root, episode } = await fixture();
    expect(await blenderEpisodePath(root, ref, "@assets/blender/a/new")).toBe(join(episode, "assets/blender/a/new"));
    await writeFile(join(root, "outside.py"), "print('no')");
    await symlink(root, join(episode, "escape"));
    await expect(blenderEpisodePath(root, ref, "escape/outside.py")).rejects.toThrow(/escapes episode/);
    await expect(blenderEpisodePath(root, ref, "escape/new/file")).rejects.toThrow(/escapes episode/);
    await symlink(join(root, "absent"), join(episode, "dangling"));
    await expect(blenderEpisodePath(root, ref, "dangling/new")).rejects.toThrow(/Dangling/);
    await expect(blenderEpisodePath(root, ref, "../sibling/file")).rejects.toThrow();
    await expect(blenderEpisodePath(root, ref, "/tmp/a.py")).rejects.toThrow(/relative/);
    await expect(blenderEpisodePath(root, { ...ref, channel: "../bad" }, "a.py")).rejects.toThrow();
  });
});

describe("pva_poly_haven", () => {
  afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
  /** The tool on a library with an episode, a film's shot and a channel's source, against a stand-in for Poly Haven. */
  async function polyHaven() {
    const root = await mkdtemp(join(tmpdir(), "blender-haven-")); roots.push(root);
    const units = { episode: "channel/series/series/episodes/episode", shot: "tide/scenes/010-shore/shots/010-sky", source: "channel/sources/walk" };
    for (const dir of Object.values(units)) await mkdir(join(root, dir), { recursive: true });
    await writeFile(join(root, "tide", "film.yaml"), "title: Tide\n");
    vi.stubEnv("AVG_LIBRARY_ROOT", root);
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (input: string | URL) => {
      const { hostname } = new URL(input);
      asked.push(hostname);
      if (hostname === "api.polyhaven.com") return Response.json({ hdri: { "1k": { hdr: { url: "https://dl.polyhaven.org/sky_1k.hdr", size: 9 } } } });
      if (hostname === "dl.polyhaven.org") return new Response("radiance!");
      throw new Error(`no network in a test: ${hostname}`);
    });
    const registerTool = vi.fn();
    registerBlenderTools({ registerTool } as never);
    const tool = registerTool.mock.calls.map(([one]) => one).find((one) => one.name === "pva_poly_haven")!;
    const run = (params: Record<string, unknown>) => tool.execute("call", { action: "download", assetId: "sky", fileKey: "hdri.1k.hdr", ...params }) as Promise<{ details: { path: string } }>;
    return { root, units, asked, run, parameters: tool.parameters };
  }

  it.each([
    ["an episode", "episode", { channel: "channel", series: "series", episode: "episode" }],
    ["a film's shot", "shot", { channel: "tide", series: "010-shore", episode: "010-sky" }],
    ["a channel's source", "source", { channel: "channel", source: "walk" }],
  ] as const)("downloads into %s, the file with its record", async (_what, unit, named) => {
    const { root, units, run, parameters } = await polyHaven();
    expect(Object.keys(parameters.properties)).toEqual(expect.arrayContaining(Object.keys(named)));
    const downloads = join(root, units[unit], "assets/blender/downloads");
    const { details } = await run(named);
    const [made] = await readdir(downloads);
    expect(details.path.startsWith(join(downloads, made!))).toBe(true);
    expect((await readdir(join(downloads, made!))).sort()).toEqual(["asset.json", expect.stringMatching(/^sky-[0-9a-f]{16}\.hdr$/)]);
  });

  it("says what to give when the names are of no unit, or of two, and asks nobody", async () => {
    const { asked, run } = await polyHaven();
    await expect(run({ channel: "channel" })).rejects.toThrow("name the episode (series and episode) or a channel source (source)");
    await expect(run({ channel: "channel", series: "series", episode: "episode", source: "walk" })).rejects.toThrow("give either series and episode, or source, not both");
    await expect(run({ channel: "channel", source: "run" })).rejects.toThrow("there is no source channel/sources/run: create it with pva_create_source");
    expect(asked).toEqual([]);
  });

  it("does not leave the source through a link", async () => {
    const { root, units, asked, run } = await polyHaven();
    await symlink(root, join(root, units.source, "assets"));
    await expect(run({ channel: "channel", source: "walk" })).rejects.toThrow(/outside|link|escape/i);
    expect(asked).toEqual([]);
  });
});
