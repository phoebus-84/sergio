// A path that cannot be signed is left out of the batch, so it does not
// take the others down with it (#221). The gateway answers 400 for a whole
// request when one of its paths is not a library file's
// (canonicalLibraryPath refuses it): the studio sent every path asked in one
// tick together, so one empty path (`…/tide/`) blanked every picture and
// video of the view, and again every thirty seconds.

import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { canonicalLibraryPath } from "@studio/contracts/src/library-signature.mjs";

const BASE = "http://gateway.test";
const asked: string[][] = [];
vi.mock("$lib/gateway.svelte.ts", () => ({
  getGatewayClient: () => ({
    baseUrl: BASE,
    token: "",
    fetchJSON: async (_url: string, init: { body: string }) => {
      const { paths, life } = JSON.parse(init.body) as { paths: string[]; life: number };
      asked.push(paths);
      // As the gateway's route: one path it cannot sign refuses the request.
      if (paths.some((p) => canonicalLibraryPath(p) === null)) throw new Error("Gateway 400: BAD_REQUEST");
      const expires = Math.floor(Date.now() / 1000) + life;
      return { expires, signed: paths.map((path) => ({ path, url: `${path}?exp=${expires}&sig=${"s".repeat(43)}` })) };
    },
  }),
}));

const signing = await import("$lib/library-signing.svelte.ts");

beforeEach(() => { asked.length = 0; });
afterEach(() => signing.forgetLibrarySignatures());

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test("a drawn view with one path that is no file still gets the others' addresses", async () => {
  expect(signing.libraryUrl("/library/tide/output/render.mp4")).toBeNull();
  expect(signing.libraryUrl("/library/tide/")).toBeNull();
  expect(signing.libraryUrl("/library/tide/../keys/token")).toBeNull();
  await settle();
  expect(asked).toEqual([["/library/tide/output/render.mp4"]]);
  expect(signing.libraryUrl("/library/tide/output/render.mp4")).toMatch(/\?exp=/);
  expect(signing.libraryUrl("/library/tide/")).toBeNull();
});

test("signing a list leaves out what cannot be signed and signs the rest", async () => {
  const urls = await signing.signLibraryUrls(["/library/tide/still.jpg", "/library/tide//x.jpg", "/library/tide/"]);
  expect(asked).toEqual([["/library/tide/still.jpg"]]);
  expect([...urls.keys()]).toEqual(["/library/tide/still.jpg"]);
});
