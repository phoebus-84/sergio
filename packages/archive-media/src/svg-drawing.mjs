// The renderer: resvg as WebAssembly, which has no way to a file or to the
// network and is given no font. Its memory is bounded by the process it runs in
// (CHILD_FLAGS of drawn.ts).

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { initWasm, Resvg } from "@resvg/resvg-wasm";
import { Refused } from "./svg-reading.mjs";

/** @type {Promise<void> | undefined} */
let ready;
export const load = () => (ready ??= initWasm(readFileSync(createRequire(import.meta.url).resolve("@resvg/resvg-wasm/index_bg.wasm"))));

/**
 * A PNG of an SVG, `width` px wide or, with `side`, that long on its long side, of `most` pixels at most.
 * @param {Uint8Array} svg
 * @param {{ width: number } | { side: number }} fit
 * @param {number} most
 */
export async function render(svg, fit, most) {
  await load();
  const value = "side" in fit ? fit.side : fit.width;
  /** @param {"width" | "height"} mode */
  const opened = (mode) => {
    try {
      return new Resvg(svg, { fitTo: { mode, value } });
    } catch (error) {
      throw new Refused(/(?:nodes|elements) limit/i.test(String(error)) ? "too-many-elements" : "not-drawn");
    }
  };
  let drawn = opened("width");
  const { width, height } = drawn;
  const tall = "side" in fit && height > width;
  if (!(value * value * (tall ? width / height : height / width) <= most)) throw new Refused("too-large-a-picture");
  if (tall) drawn = opened("height");
  try {
    return drawn.render().asPng();
  } catch {
    throw new Refused("not-drawn");
  }
}
