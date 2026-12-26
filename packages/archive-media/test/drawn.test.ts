// An SVG is drawn, never kept: with what it holds and nothing else, in a process that ends when it has to.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { spawnSync, type ChildProcess, type SpawnOptions } from "node:child_process";
import { ownRuntime } from "@av/start-environment/runtime";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { asDrawn, CHILD_FLAGS, drawnApart, drawSvg } from "../src/drawn.js";
import { LIMITS } from "../src/svg-reading.mjs";
import { fakePng } from "./support/pictures.js";
import { sizeOf } from "../src/image-size.js";

/** Each process started to draw, with what it was started with; `held` keeps this one from ending it. */
const started: { child: ChildProcess; options: SpawnOptions; args: readonly string[] }[] = [];
let held = false;
/** What a test makes of what a process is started with. */
let altered = (arg: string): string => arg;
let program = process.execPath;
vi.mock("node:child_process", async (original) => {
  const real = await original<typeof import("node:child_process")>();
  return { ...real, spawn: (command: string, args: string[], options: SpawnOptions) => {
    const child = real.spawn(command === process.execPath ? program : command, args.map(altered), options);
    started.push({ child, options, args });
    if (held) child.kill = () => true;
    return child;
  } };
});

// Each starts processes, some of them with tens of MiB to read.
vi.setConfig({ testTimeout: 60_000 });

let dir: string;
beforeEach(() => { dir = mkdtempSync(join(tmpdir(), "drawn-")); started.length = 0; });
afterEach(() => { held = false; altered = (arg) => arg; program = process.execPath; rmSync(dir, { recursive: true, force: true }); });

const svg = (inside: string, more = "") => `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="10" height="10"${more}>${inside}</svg>`;
/** With all the time a loaded machine may need to start a process: how long one may take is what other tests are of. */
const draw = async (text: string | Buffer, how: Parameters<typeof drawSvg>[2] = { withinMs: 60_000 }) => (await drawSvg(Buffer.from(text), { width: 20 }, how)).png;
const RED = fakePng(4, [255, 0, 0]);
const data = (bytes: Buffer, type = "image/png") => `data:${type};base64,${bytes.toString("base64")}`;
const NOTHING = await draw(svg(""));
/** Five kB that take the renderer half a minute and more. */
const ENDLESS = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><filter id="f"><feTurbulence baseFrequency="0.9" numOctaves="9"/><feGaussianBlur stdDeviation="40"/></filter>${'<rect width="512" height="512" filter="url(#f)"/>'.repeat(100)}</svg>`;

const endless = async (how: Parameters<typeof drawSvg>[2]) => drawSvg(Buffer.from(ENDLESS), { side: 512 }, how);

it("is drawn by a process that takes nothing of the folder this one is in: it is in the engine's own, and on bun its command says so too", async () => {
  await draw(svg(""));
  const [{ args, options }] = started as [(typeof started)[number]];
  expect(options.cwd).toBe(dirname(args.find((arg) => arg.endsWith("draw-child.mjs"))!));
  const bun = spawnSync(process.env.AV_TEST_BUN ?? "bun", ["-e", "console.log(process.execPath)"], { encoding: "utf-8", cwd: tmpdir() });
  if (bun.status !== 0) return console.warn("Not looked at with bun: there is none on this machine");
  writeFileSync(join(dir, "bunfig.toml"), 'preload = ["./first.mjs"]\n');
  writeFileSync(join(dir, "first.mjs"), `import { writeFileSync } from "node:fs";\nwriteFileSync(${JSON.stringify(join(dir, "ran-first"))}, "");\n`);
  // the module as bun runs it, from that folder: what comes of the drawing is not what is asked here
  const module = join(dirname(args.find((arg) => arg.endsWith("draw-child.mjs"))!), "drawn.ts");
  const code = `const { drawSvg } = await import(${JSON.stringify(module)}); await drawSvg(Buffer.from(${JSON.stringify(svg(""))}), { width: 20 }, { withinMs: 30000 }).catch(() => undefined);`;
  const file = join(dir, "asks.mjs");
  writeFileSync(file, code);
  const own = ownRuntime([file], { command: bun.stdout.trim(), isBun: true });
  const ran = spawnSync(own.command, own.args, { cwd: dir, encoding: "utf-8", env: { PATH: process.env.PATH, HOME: dir } });
  expect(ran.status, ran.stderr).toBe(0);
  expect(existsSync(join(dir, "ran-first"))).toBe(false);
});

describe("what an SVG is drawn with", () => {
  it("is what it holds: its own links, and the pictures it carries", async () => {
    const red = await draw(svg(`<rect width="10" height="10" fill="red"/>`));
    expect(sizeOf(red)).toEqual({ mime: "image/png", width: 20, height: 20 });
    for (const inside of [
      '<defs><rect id="a" width="10" height="10" fill="red"/></defs><use href="#a"/>', '<defs><rect id="a" width="10" height="10" fill="red"/></defs><use xlink:href=" #a "/>',
      `<image width="10" height="10" preserveAspectRatio="none" image-rendering="optimizeSpeed" xlink:href="${data(RED)}"/>`,
      `<image width="10" height="10" href="${data(Buffer.from(svg('<rect width="10" height="10" fill="red"/>')), "image/svg+xml")}"/>`,
    ]) expect((await draw(svg(inside))).equals(red), inside).toBe(true);
  });

  it("goes on without what loads nothing: a link of a page, one to the web, a base, a style's", async () => {
    const red = await draw(svg('<rect width="10" height="10" fill="red"/>'));
    for (const inside of ['<a xlink:href="/wiki/Foo"><rect width="10" height="10" fill="red"/></a>', '<image width="10" height="10" href="https://museum.example/1.png"/><rect width="10" height="10" fill="red"/>',
      '<g xml:base="file:///etc/"><rect width="10" height="10" fill="red"/></g>', '<style>rect{fill:red} text{background:url(/etc/hostname)}</style><rect width="10" height="10"/>', '<style><![CDATA[rect{fill:red}]]></style><rect width="10" height="10"/>']) {
      expect((await draw(svg(inside))).equals(red), inside).toBe(true);
    }
  });

  it("is told by entities of plain text, as drawing programs write them", async () => {
    const text = `<?xml version="1.0"?>\n<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [\n\t<!ENTITY ns_svg "http://www.w3.org/2000/svg">\n\t<!ENTITY colour 'red'>\n]>\n<svg xmlns="&ns_svg;" width="10" height="10"><rect width="10" height="10" fill="&colour;"/></svg>`;
    expect((await draw(text)).equals(await draw(svg('<rect width="10" height="10" fill="red"/>')))).toBe(true);
  });

  it("has no font of the machine: a text leaves nothing", async () => {
    expect((await draw(svg('<text x="1" y="9" font-size="9" font-family="sans-serif">M</text>'))).equals(NOTHING)).toBe(true);
  });
});

describe("a file of this machine", () => {
  /** Ways a picture's link may be written, `@` being the file. */
  const WRITTEN = [
    '<image width="10" height="10" href="@"/>', `<image width="10" height="10" xlink:href=' @ '/>`, `<g id="href='#"/><image width="10" height="10" href="@" id="'"/>`,
    `<!-- href=" --><image width="10" height="10" href="@"/><!-- " -->`, `<desc><![CDATA[ href=' ]]></desc><image width="10" height="10" href="@"/><desc>'</desc>`,
    '<image width="10" height="10" href="&#47;@"/>', '<image width="10" height="10"\n href\n =\n "@"/>', '<image width="10" height="10" href="file://@"/>', '<image width="10" height="10" title="a>b" href="@"/>',
    '<filter id="f"><feImage href="@"/></filter><rect width="10" height="10" filter="url(#f)"/>', '<pattern id="p" width="10" height="10"><image width="10" height="10" href="@"/></pattern><rect width="10" height="10" fill="url(#p)"/>',
    '<mask id="m"><image width="10" height="10" href="@"/></mask><rect width="10" height="10" mask="url(#m)"/>', '<s:image xmlns:s="http://www.w3.org/2000/svg" width="10" height="10" href="@"/>',
    '<image xmlns:q="http://www.w3.org/1999/xlink" width="10" height="10" q:href="@"/>',
  ];
  it.each(WRITTEN)("is not what a picture may be: %s", async (written) => {
    const file = join(dir, "own.png");
    writeFileSync(file, RED);
    for (const place of [file, join(dir, "none.png"), "own.png"]) await expect(draw(svg(written.replace("@", place))), place).rejects.toMatchObject({ why: "names-a-file" });
  });

  it("is refused in an SVG that one carries, and in an entity", async () => {
    const file = join(dir, "own.png");
    writeFileSync(file, RED);
    const inner = svg(`<image width="10" height="10" href="${file}"/>`);
    await expect(draw(svg(`<image width="10" height="10" href="${data(Buffer.from(inner), "image/svg+xml")}"/>`))).rejects.toMatchObject({ why: "names-a-file" });
    await expect(draw(svg(`<image width="10" height="10" href="data:image/svg+xml,${encodeURIComponent(inner)}"/>`))).rejects.toMatchObject({ why: "names-a-file" });
    await expect(draw(`<!DOCTYPE svg [<!ENTITY f "${file}">]>${svg('<image width="10" height="10" href="&f;"/>')}`)).rejects.toMatchObject({ why: "names-a-file" });
  });

  it("is not opened by what draws, even when it is given its name", async () => {
    // Without the reading, as if that had missed the link: the renderer itself has no way to a file.
    const file = join(dir, "own.png");
    writeFileSync(file, RED);
    const { render } = await import("../src/svg-drawing.mjs");
    const blank = Buffer.from(await render(Buffer.from(svg("")), { width: 20 }, 1e6));
    for (const inside of [`<image width="10" height="10" href="${file}"/>`, '<image width="10" height="10" href="/dev/zero"/>', `<style>image{href:url(${file})}</style><image width="10" height="10"/>`]) {
      expect(Buffer.from(await render(Buffer.from(svg(inside)), { width: 20 }, 1e6)).equals(blank), inside).toBe(true);
    }
  });
});

describe("an SVG that is refused", () => {
  it("has entities that are more than plain text, name others or files, or come to too much", async () => {
    const laughs = `<!ENTITY a "${"ha".repeat(400)}">`;
    for (const [subset, inside] of [
      [`<!ENTITY a '<rect width="1" height="1"/>'>`, "&a;"], ['<!ENTITY a "x"><!ENTITY b "&a;&a;">', "<desc>&b;</desc>"], ['<!ENTITY a SYSTEM "file:///etc/hostname">', "<desc>&a;</desc>"], ['<!ENTITY % a "x"> %a;', ""],
      [laughs, `<desc>${"&a;".repeat(5_000)}</desc>`], [Array.from({ length: 200 }, (_, i) => `<!ENTITY a${i} "x">`).join(""), ""],
    ] as const) await expect(draw(`<!DOCTYPE svg [${subset}]>${svg(inside)}`), subset.slice(0, 60)).rejects.toMatchObject({ why: "entities" });
  });

  it("is not well formed", async () => {
    for (const text of ["", "<svg", svg("<g>"), svg("&none;"), svg('<g id=a/>'), `${svg("")}<g/>`]) await expect(draw(text), text).rejects.toMatchObject({ why: "not-xml" });
  });

  it("carries pictures of more pixels than may be drawn, all together", async () => {
    const large = data(fakePng(9000)), half = data(fakePng(7000));
    for (const inside of [`<image width="1" height="1" href="${large}"/>`, `<image width="1" height="1" href="${half}"/>`.repeat(2)]) await expect(draw(svg(inside))).rejects.toMatchObject({ why: "too-many-pixels" });
    await expect(draw(svg(`<image width="1" height="1" href="${half}"/>`))).resolves.toBeTruthy();
  });

  it("is a preview over 1 MiB", async () => {
    const file = join(dir, "p");
    writeFileSync(file, svg(`<desc>${"x".repeat(1024 * 1024)}</desc>`));
    await expect(asDrawn(file)).rejects.toMatchObject({ code: "too-large" });
    writeFileSync(file, svg(`<desc>${"x".repeat(1024 * 1000)}</desc>`));
    await expect(asDrawn(file, { withinMs: 60_000 })).resolves.toMatchObject({ mime: "image/png" });
  });

  it("would make a picture larger than it may be", async () => {
    await expect(drawSvg(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="100000"/>'), { width: 2048 }, { withinMs: 60_000 })).rejects.toMatchObject({ why: "too-large-a-picture" });
  });

  it("has more elements than what draws takes, and that is said, by its limit or by ours", async () => {
    const many = Buffer.from(svg("<g/>".repeat(1_000_001)));
    await expect(drawSvg(many, { width: 20 }, { withinMs: 60_000 })).rejects.toMatchObject({ why: "too-many-elements" });
    await expect(drawnApart(many, { width: 20 }, 60_000, undefined, { ...LIMITS, elements: 1e9 })).rejects.toMatchObject({ why: "too-many-elements" });
  });
});

describe("the process that draws", () => {
  it("is given nothing of this one's settings, its keys among them", async () => {
    vi.stubEnv("PEXELS_API_KEY", "a-key-for-tests");
    vi.stubEnv("NODE_OPTIONS", "--no-warnings");
    try {
      const stop = new AbortController();
      const drawing = expect(endless({ signal: stop.signal })).rejects.toThrow();
      await vi.waitFor(() => expect(started).toHaveLength(1), { timeout: 30_000, interval: 5 });
      const { child, options, args } = started[0]!;
      expect(Object.keys(options.env!).filter((name) => name !== "SystemRoot")).toEqual([]);
      expect(args.join(" ")).not.toContain("a-key-for-tests");
      if (process.platform === "linux") expect(readFileSync(`/proc/${child.pid}/environ`, "utf-8")).not.toMatch(/PEXELS|NODE_OPTIONS|HOME|PATH/);
      stop.abort();
      await drawing;
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("ends when it takes too long, or is told to stop, and leaves its place", async () => {
    await expect(endless({ withinMs: 300 })).rejects.toMatchObject({ why: "too-slow" });
    const stop = new AbortController();
    const drawing = expect(endless({ withinMs: 600_000, signal: stop.signal })).rejects.toBe("told to stop");
    await vi.waitFor(() => expect(started).toHaveLength(2), { timeout: 30_000, interval: 5 });
    stop.abort("told to stop");
    await drawing;
    for (const { child } of started) expect(child.exitCode ?? child.signalCode).not.toBeNull();
    await expect(draw(svg(""))).resolves.toBeTruthy();
  });

  it("ends by itself when its time is over and nobody ends it", async () => {
    held = true;
    await expect(endless({ withinMs: 300 })).rejects.toMatchObject({ why: "too-slow" });
  });

  it("ends by itself when the process that asked is gone, though it is drawing", async () => {
    held = true;
    const drawing = expect(endless({ withinMs: 600_000 })).rejects.toThrow();
    await vi.waitFor(() => expect(started).toHaveLength(1), { timeout: 30_000, interval: 5 });
    // What a process that is killed leaves of its pipes: closed.
    started[0]!.child.stdin!.end();
    await drawing;
  });

  it("is one of two at most, and one that waits for a place can be told to stop", async () => {
    const stops = [new AbortController(), new AbortController(), new AbortController()];
    const ended = stops.map(({ signal }) => endless({ withinMs: 600_000, signal }).then(() => "drawn", () => "stopped"));
    await vi.waitFor(() => expect(started).toHaveLength(2), { timeout: 30_000, interval: 5 });
    stops[2]!.abort();
    expect(await ended[2]).toBe("stopped");
    expect(started).toHaveLength(2);
    const last = draw(svg(""));
    stops[0]!.abort();
    await expect(last).resolves.toBeTruthy();
    expect(started).toHaveLength(3);
    stops[1]!.abort();
    expect(await Promise.all(ended)).toEqual(["stopped", "stopped", "stopped"]);
  });

  it("is refused more memory than it may take", async () => {
    // Without the reading, which refuses it first: 900 million pixels.
    const file = join(dir, "large.svg");
    writeFileSync(file, svg(`<image width="10" height="10" href="${data(fakePng(30_000))}"/>`));
    const script = `import { render } from ${JSON.stringify(new URL("../src/svg-drawing.mjs", import.meta.url).href)}; import { readFileSync } from "node:fs";
      await render(readFileSync(${JSON.stringify(file)}), { width: 20 }, 1e6).then(() => console.log("drawn"), () => console.log("refused")); console.log(process.memoryUsage().rss);`;
    const { execFileSync } = await vi.importActual<typeof import("node:child_process")>("node:child_process");
    const [said, rss] = execFileSync(process.execPath, [...CHILD_FLAGS, "--input-type=module", "-e", script], { encoding: "utf-8" }).trim().split("\n");
    expect(said).toBe("refused");
    expect(Number(rss)).toBeLessThan(1.6 * 1024 ** 3);
    expect(CHILD_FLAGS.join(" ")).toMatch(/--wasm-max-mem-pages=16384\b/);
  });

  it("is refused more memory to read in than it may take, and says so", async () => {
    // One value of 40 MB, some hundred times over as it is made.
    const greedy = `<!DOCTYPE svg [<!ENTITY a "${"x".repeat(1000)}">]>${svg(`<g id="${"&a;".repeat(300_000)}"/>`.repeat(3))}`;
    await expect(drawnApart(Buffer.from(greedy), { width: 20 }, 60_000, undefined, { ...LIMITS, entitiesAdd: 1e12 })).rejects.toMatchObject({ why: "too-much-memory" });
  });

  it("is not used without its bound: a Node that has none is asked once, and every SVG is refused with that reason", async () => {
    vi.resetModules();
    const fresh = await import("../src/drawn.js");
    altered = (arg) => arg.replace("--wasm-max-mem-pages", "--no-such-bound");
    for (let i = 0; i < 2; i++) await expect(fresh.drawSvg(Buffer.from(svg("")), { width: 20 }, { withinMs: 60_000 })).rejects.toMatchObject({ why: "no-bound", message: expect.stringContaining(process.version) });
    expect(started).toHaveLength(1);
  });
});

describe("a place among the drawings", () => {
  it("is waited for as long as the drawing may take, and then given up, with nothing started", async () => {
    const stop = new AbortController();
    const busy = [1, 2].map(() => expect(endless({ withinMs: 600_000, signal: stop.signal })).rejects.toBeTruthy());
    await vi.waitFor(() => expect(started).toHaveLength(2), { timeout: 30_000, interval: 5 });
    await expect(draw(svg(""), { withinMs: 200 })).rejects.toMatchObject({ why: "too-busy" });
    expect(started).toHaveLength(2);
    stop.abort();
    await Promise.all(busy);
    // Who gave up holds no place.
    await expect(Promise.all([draw(svg("")), draw(svg("")), draw(svg(""))])).resolves.toHaveLength(3);
  });
});

describe("an installation that is not whole", () => {
  /** The files of the process that draws, in a folder of their own with the packages named, `left` out. */
  const copied = (left: string): string => {
    const own = join(dir, "own");
    mkdirSync(join(own, "node_modules", "@resvg"), { recursive: true });
    for (const name of ["draw-child.mjs", "svg-reading.mjs", "svg-drawing.mjs", "picture-size.mjs"]) cpSync(new URL(`../src/${name}`, import.meta.url), join(own, name));
    const packages = createRequire(import.meta.url);
    for (const name of ["saxes", "@resvg/resvg-wasm"]) cpSync(dirname(packages.resolve(name)), join(own, "node_modules", name), { recursive: true });
    cpSync(dirname(createRequire(packages.resolve("saxes")).resolve("xmlchars")), join(own, "node_modules", "xmlchars"), { recursive: true });
    if (left) rmSync(join(own, left), { recursive: true });
    return own;
  };
  it.each(["draw-child.mjs", "svg-reading.mjs", "svg-drawing.mjs", "node_modules/saxes", "node_modules/@resvg/resvg-wasm/index_bg.wasm"])("without %s says that the drawing did not start, whatever the SVG", async (left) => {
    const own = copied(left);
    altered = (arg) => (arg.endsWith("draw-child.mjs") ? join(own, "draw-child.mjs") : arg);
    for (const text of [svg(""), svg("<g>")]) await expect(draw(text), text).rejects.toMatchObject({ why: "not-started", message: expect.not.stringContaining(dir) });
  });

  it("whole, draws from there", async () => {
    const own = copied("");
    altered = (arg) => (arg.endsWith("draw-child.mjs") ? join(own, "draw-child.mjs") : arg);
    await expect(draw(svg(""))).resolves.toBeTruthy();
  });

  it("with a Node that cannot be run says the same, and holds no place", async () => {
    program = join(dir, "no-node");
    for (let i = 0; i < 3; i++) await expect(draw(svg(""))).rejects.toMatchObject({ why: "not-started" });
    program = process.execPath;
    await expect(draw(svg(""))).resolves.toBeTruthy();
  });
});

describe("the process that asks", () => {
  /** How many bytes this process made text of while it asked: whatever reads a document, a parser or a pattern, has to. */
  const madeText = async (document: Buffer): Promise<number> => {
    let bytes = 0;
    const { toString } = Buffer.prototype, { decode } = TextDecoder.prototype;
    Buffer.prototype.toString = function (this: Buffer, encoding?: BufferEncoding, start = 0, end = this.length) {
      bytes += Math.min(end, this.length) - start;
      return toString.call(this, encoding, start, end);
    };
    TextDecoder.prototype.decode = function (this: TextDecoder, input, options) {
      bytes += input?.byteLength ?? 0;
      return decode.call(this, input, options);
    };
    try {
      await drawSvg(document, { width: 20 }, { withinMs: 3_000 }).catch(() => undefined);
      return bytes;
    } finally {
      Buffer.prototype.toString = toString;
      TextDecoder.prototype.decode = decode;
    }
  };
  const HOSTILE: [string, () => string][] = [
    ["elements 60,000 deep", () => svg("<g>".repeat(60_000) + "</g>".repeat(60_000))],
    ["an SVG of 25 MiB that one carries", () => svg(`<image width="1" height="1" href="data:image/svg+xml;base64,${Buffer.from(svg("<g/>".repeat(4_600_000))).toString("base64")}"/>`)],
    ["a million attributes", () => svg(`<g ${Array.from({ length: 1_000_000 }, (_, i) => `a${i}="x"`).join(" ")}/>`)],
    ["30 MiB of escaped text", () => svg(`<desc>${"&lt;".repeat(7_800_000)}</desc>`)],
  ];
  it.each(HOSTILE)("reads nothing of an SVG, whatever is in it: %s", async (_what, make) => {
    const document = Buffer.from(make());
    expect(document.length).toBeGreaterThan(400_000);
    // The line that says what came of it, and nothing of the document.
    expect(await madeText(document)).toBeLessThan(200);
    expect(started).toHaveLength(1);
  });

  it("ends the reading as it ends the drawing, when its time is over", async () => {
    const deep = Buffer.from(svg("<g>".repeat(100_000) + "</g>".repeat(100_000)));
    await expect(drawnApart(deep, { width: 20 }, 300, undefined, { ...LIMITS, depth: 1e9 })).rejects.toMatchObject({ why: "too-slow" });
    expect(started[0]!.child.signalCode).toBe("SIGKILL");
    await expect(draw(deep)).rejects.toMatchObject({ why: "too-deep" });
  });
});
