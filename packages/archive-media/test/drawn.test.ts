// An SVG is drawn, never kept: with what it holds and nothing else.

import { expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { drawSvg } from "../src/drawn.js";
import { sizeOf } from "../src/image-size.js";

const svg = (inside: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10">${inside}</svg>`;
const draw = (text: string) => drawSvg(Buffer.from(text), { width: 20 });
/** Five kB that take the renderer half a minute. */
const ENDLESS = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512"><filter id="f"><feTurbulence baseFrequency="0.9" numOctaves="9"/><feGaussianBlur stdDeviation="40"/></filter>${'<rect width="512" height="512" filter="url(#f)"/>'.repeat(100)}</svg>`;

it("draws an SVG with its own links, the web's and the data it carries", async () => {
  const red = await draw(svg('<rect width="10" height="10" fill="red"/>'));
  for (const inside of ['<g id="a"/><use href="#a"/>', '<a href="https://museum.example"><rect width="1" height="1"/></a>', `<image width="10" height="10" href="data:image/png;base64,${red.toString("base64")}"/>`]) {
    expect(sizeOf(await draw(svg(inside))), inside).toEqual({ mime: "image/png", width: 20, height: 20 });
  }
});

it("does not draw one that names a file of this machine", async () => {
  const dir = mkdtempSync(join(tmpdir(), "drawn-"));
  try {
    const file = join(dir, "own.png");
    writeFileSync(file, await draw(svg('<rect width="10" height="10" fill="red"/>')));
    for (const text of [svg(`<image width="10" height="10" href="${file}"/>`), svg(`<image width="10" height="10" xlink:href=' own.png'/>`),
      `<!DOCTYPE svg [<!ENTITY a '<image width="10" height="10" href="${file}"/>'>]>${svg("&a;")}`]) {
      await expect(draw(text), text).rejects.toThrow(/outside/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("ends a drawing that takes too long, or that is told to stop, with the process it was in", async () => {
  await expect(drawSvg(Buffer.from(ENDLESS), { side: 512 }, { withinMs: 300 })).rejects.toThrow(/too long/);
  const stop = new AbortController();
  const drawing = drawSvg(Buffer.from(ENDLESS), { side: 512 }, { signal: stop.signal });
  const ended = expect(drawing).rejects.toThrow(/stopped/);
  setImmediate(() => stop.abort());
  await ended;
  // Another is drawn after them: they hold no place.
  await expect(draw(svg(""))).resolves.toBeTruthy();
});

it("does not draw one whose picture would be larger than it may be", async () => {
  await expect(drawSvg(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="1" height="100000"/>'), { width: 2048 })).rejects.toThrow(/could not be drawn/);
});
