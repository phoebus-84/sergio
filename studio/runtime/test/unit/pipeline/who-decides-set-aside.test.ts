// ---------------------------------------------------------------------------
// A unit whose journal was set aside is under way, by the journal in use alone
// (ADR-0141, ADR-0142)
// ---------------------------------------------------------------------------

import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { whoIsAskedLess } from "../../../src/pipeline/who-decides.js";

/** What was opened, in turn. */
const opened = vi.hoisted((): string[] => []);
vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  const seen = <F extends (at: never, ...rest: never[]) => unknown>(read: F): F => ((at: never, ...rest: never[]) => { opened.push(String(at)); return read(at, ...rest); }) as F;
  const spied = { openSync: seen(fs.openSync as never), readFileSync: seen(fs.readFileSync as never) };
  return { ...fs, ...spied, default: { ...fs, ...spied } };
});

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const OWN = `pipeline:\n  id: own\n  version: "1.0.0"\n  stages:\n    - { id: words, name: words, type: editorial, outputs: [{ contract: words.md, version: "1.0.0" }], gates: { autopilot: true, review: human, retry_on_failure: 0 }, depends_on: [] }\n`;
const SCENE = "a-film/scenes/010-one", KEPT = "journal/events-20270101T000000000Z.jsonl";
const line = (type: string, data: object) => `${JSON.stringify({ type, data })}\n`;
const spent = line("spend-reserved", { reserveId: "one" }).repeat(3), aside = line("journal-set-aside", { kept: [{ file: KEPT }], stages: {} });

it.each([["with what it was spent", `${aside}${spent}`, 1], ["with nothing", aside, 1], ["and one that was never set aside, with a file beside it", spent, 0]] as const)("its journal is opened once, and no kept one is: one %s", (_what, journal, isUnderWay) => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "who-aside-")));
  roots.push(root);
  const put = (file: string, text: string) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
  for (const [file, text] of Object.entries({ "a-film/film.yaml": "title: x\n", "a-film/pipelines/own.yaml": OWN, [`${SCENE}/scene.yaml`]: "title: x\n", [`${SCENE}/pipeline.yaml`]: "pipeline: own\n", [`${SCENE}/journal/events.jsonl`]: journal, [`${SCENE}/${KEPT}`]: line("stage-leased", { stageId: "words" }) })) put(file, text);
  const asked = (change: Parameters<typeof whoIsAskedLess>[2]) => {
    opened.length = 0;
    const answer = whoIsAskedLess(root, (file) => file, change);
    expect(opened.map((at) => relative(root, at)).filter((at) => at.includes("/journal/"))).toEqual([`${SCENE}/journal/events.jsonl`]);
    return answer;
  };
  const at = join(root, SCENE);
  for (const change of [
    { op: { taken: at, put: null } }, { op: { taken: at, put: join(root, "a-film/scenes/020-two") } }, { op: { taken: join(root, "a-film/scenes"), put: null } },
    { writes: [{ real: join(at, "pipeline.yaml"), content: "pipeline: film-scene-auto\n" }] },
  ]) expect(asked(change) !== null, JSON.stringify(change)).toBe(isUnderWay === 1);
});
