// A route that makes a unit and the agent's tool that ensures it, at once
// (ADR-0083, ADR-0098). Each once made its folder in place and took back what
// it wrote when it found the other there: at some offsets both gave up, and
// left a tree of empty folders that held the name for good.

import { afterEach, expect, it } from "vitest";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createChannelWorkspace, createEpisodeWorkspace, createSeriesWorkspace } from "../../agent/src/workspace-authoring.js";
import { createEpisode } from "../src/workspace/create-episode.js";
import { UnitCreationError, createChannel, createSeries } from "../src/workspace/create-units.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

/** Wait as long as `n` small asks of the disk take, what each of the two is made of; or `n` turns of the loop, finer. */
const turns = async (n: number, fine: boolean) => { for (let i = 0; i < n; i += 1) await (fine ? new Promise((resolve) => setImmediate(resolve)) : stat(tmpdir())); };
const text = { title: "One", description: "One." };
const KINDS = {
  channel: { file: "channel.json", dir: (n: string) => [n], route: (r: string, n: string) => createChannel(r, { ...text, slug: n }), tool: (r: string, n: string) => createChannelWorkspace({ ...text, slug: n }, r) },
  series: { file: "series.json", dir: (n: string) => ["harbour", "series", n], route: (r: string, n: string) => createSeries(r, "harbour", { ...text, slug: n }), tool: (r: string, n: string) => createSeriesWorkspace({ ...text, channel: "harbour", slug: n }, r) },
  episode: { file: "episode.json", dir: (n: string) => ["harbour", "series", "tides", "episodes", n], route: (r: string, n: string) => createEpisode(r, "harbour", "tides", { ...text, slug: n }), tool: (r: string, n: string) => createEpisodeWorkspace({ ...text, channel: "harbour", series: "tides", slug: n }, r) },
} as const;

for (const [kind, { file, dir, route, tool }] of Object.entries(KINDS)) {
  it(`${kind}: at any offset the tool has its ${kind} and the route makes it or is refused, and it is whole`, { timeout: 60_000 }, async () => {
    const root = mkdtempSync(join(tmpdir(), "gw-race-"));
    roots.push(root);
    await createChannelWorkspace({ ...text, slug: "harbour" }, root);
    await createSeriesWorkspace({ ...text, channel: "harbour", slug: "tides" }, root);
    const whole = await tool(root, "alone");
    const count = whole.createdFiles.length;
    const ended = { route: 0, tool: 0 };
    // Every ask near the start, where the two meet, and further out.
    const offsets = Array.from({ length: 161 }, (_, i) => i - 80).filter((n) => Math.abs(n) <= 30 || n % 5 === 0)
      .concat(Array.from({ length: 24 }, (_, i) => 90 + 10 * i));
    // And each once the other has ended, however long it takes on this machine.
    const ends = [-Infinity, Infinity];
    for (const offset of [...offsets, ...ends]) {
      for (let again = 0; again < 4; again += 1) {
        const name = `n${Number.isFinite(offset) ? offset + 80 : offset > 0 ? "last" : "first"}-${again}`;
        const begin = { route: () => route(root, name), tool: () => tool(root, name) };
        let routed: ReturnType<typeof route>;
        let tooled: ReturnType<typeof tool>;
        if (offset === Infinity) {
          tooled = begin.tool();
          routed = tooled.then(begin.route);
        } else if (offset === -Infinity) {
          routed = begin.route();
          tooled = routed.then(begin.tool);
        } else {
          routed = turns(Math.max(0, offset), again > 1).then(begin.route);
          tooled = turns(Math.max(0, -offset), again > 1).then(begin.tool);
        }
        const [made, ensured] = await Promise.allSettled([routed, tooled]);
        const at = join(root, ...dir(name));
        expect(ensured.status, `offset ${offset}: ${ensured.status === "rejected" ? String(ensured.reason) : ""}`).toBe("fulfilled");
        if (made.status === "rejected") {
          expect((made.reason as UnitCreationError).code, `offset ${offset}: ${String(made.reason)}`).toBe("name-taken");
          ended.tool += 1;
        } else ended.route += 1;
        expect(JSON.parse(readFileSync(join(at, file), "utf-8")), `offset ${offset}`).toMatchObject({ slug: name, title: "One" });
        const { createdFiles, existingFiles } = (ensured as PromiseFulfilledResult<Awaited<ReturnType<typeof tool>>>).value;
        expect(createdFiles.length + existingFiles.length).toBe(count);
        for (const each of [...createdFiles, ...existingFiles]) expect(existsSync(join(root, each)), `offset ${offset}: ${each}`).toBe(true);
      }
    }
    // Both ends were met, or the offsets try nothing.
    expect(ended.route, JSON.stringify(ended)).toBeGreaterThan(0);
    expect(ended.tool, JSON.stringify(ended)).toBeGreaterThan(0);
    expect(readdirSync(join(root, ...dir("x").slice(0, -1))).filter((name) => name.startsWith(".") && name !== ".locks")).toEqual([]);
  });
}
