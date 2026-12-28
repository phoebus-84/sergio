import { expect, test, vi } from "vitest";

/* The gateway makes a unit and says, beside it, what of its style is not there (made 201, `styleNotApplied`). */
const answers: { styleNotApplied?: { code: string; message: string }; results?: unknown[]; refused?: unknown[] }[] = [];

vi.mock("$lib/film-api", () => ({
  FilmApiError: class extends Error {},
  gatewayUrl: (path: string | null) => path,
  filmApi: async (_path: string, init: { method?: string } = {}) => (init.method === "POST" ? answers.shift() : { scenes: [], rendering: null }),
}));
vi.mock("$lib/gateway.svelte.ts", () => ({ onGatewayEvent: () => () => {} }));
vi.mock("$lib/library-store.svelte.ts", () => ({ library: { reload: async () => {} } }));

const { film } = await import("$lib/film-store.svelte.ts");

test("a scene or a shot made without its style noted is made, and the gateway's sentence is shown", async () => {
  film.film = "tide";
  const said = "tide/storm/_ is made, but which style it reads could not be noted: the library was busy.";
  for (const make of [() => film.createScene({ slug: "storm" }), () => film.createShot("storm", { slug: "close" })]) {
    answers.push({ styleNotApplied: { code: "FILE_BUSY", message: said } });
    expect(await make()).toBe(true);
    expect(film.notice).toEqual({ tone: "info", text: said });
    answers.push({});
    expect(await make()).toBe(true);
    expect(film.notice).toBeNull();
  }
});

test("a file that is no media is answered with its path and why, and is not taken for one that came in", async () => {
  film.film = "tide";
  const refused = { index: 1, file: "list.mp4", error: "unreadable-media", message: "list.mp4 is not media FFmpeg can read" };
  answers.push({ results: [{}], refused: [refused] });
  expect(await film.ingest(["/card/dawn.mp4", "/card/list.mp4"])).toEqual([{ ...refused, path: "/card/list.mp4" }]);
  answers.push({ results: [{}] });
  expect(await film.ingest(["/card/dawn.mp4"])).toEqual([]);
});
