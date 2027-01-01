// A render asks for the same two approvals after the episode's journal was set
// aside (ADR-0142): that the spec was not sent back, which its journal says, and
// that its layout sheet was approved, which the review beside the sheet says.

import { afterEach, expect, it, vi } from "vitest";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { appendJournalEvent, buildJournalEvent } from "@studio/contracts/src/journal.mjs";
import { setJournalAside } from "@studio/contracts/src/journal-aside.mjs";
import { peopleOf } from "@studio/contracts/src/people.mjs";
import { signReceipt } from "@studio/contracts/src/receipt.mjs";
import { renderEpisode } from "../src/episode-render.js";
import { makeLayoutSheet } from "../src/layout-sheet.js";
import { recordSheetReading } from "../src/sheet-review.js";
import { approveSheet, sha256, specEpisode } from "../src/testing.js";

vi.mock("@av/remotion-composer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@av/remotion-composer")>();
  return {
    ...actual,
    renderLayoutSheet: async (options: { timeline: any; picks: { frame: number; label: string }[]; outDir: string }) => {
      mkdirSync(join(options.outDir, "frames"), { recursive: true });
      const frames = options.picks.map((p, index) => {
        const path = join(options.outDir, "frames", `${String(index).padStart(3, "0")}.jpg`);
        writeFileSync(path, `still ${p.frame}`);
        return { index, frame: p.frame, seconds: p.frame / options.timeline.fps, label: p.label, path, hash: sha256(`still ${p.frame}`) };
      });
      const path = join(options.outDir, "sheet.jpg");
      writeFileSync(path, "sheet");
      return { frames, sheet: { path, hash: sha256("sheet"), columns: 8, rows: 1, width: 2160, height: 1600 }, kits: actual.timelineKits(options.timeline)! };
    },
    renderTimeline: async (options: { timeline: any; outputPath: string }) => {
      mkdirSync(dirname(options.outputPath), { recursive: true });
      writeFileSync(options.outputPath, "fake mp4");
      return { path: options.outputPath, durationSeconds: 1, sizeBytes: 8, hash: sha256("fake mp4"), kits: [], profile: options.timeline.profile.id, loudness: null };
    },
    auditRender: async () => ({ passed: true, checks: ["decode"], findings: [] }),
  };
});

const KEY = "test-operator-key", REF = { channel: "sample", series: "poetry", episode: "morning" };
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }); });

const decided = (dir: string, decision: "approved" | "rejected", at: string, isSigned = true) => {
  const said = { stageId: "spec", decision, origin: isSigned ? "human" : "agent", actor: isSigned ? "human" : "agent", episode: "sample/poetry/morning", at, note: "said", binding: { inputs: [], outputs: [], planHash: "0".repeat(64) }, checks: [] };
  return appendJournalEvent(dir, { type: decision === "approved" ? "approval-granted" : "approval-rejected", actor: isSigned ? "human" : "pi", episode: REF, data: isSigned ? signReceipt(said, KEY) : said });
};
const NOON = "2027-01-01T12:00:00.000Z", LATER = "2027-01-01T13:00:00.000Z";
const CASES: Record<string, { is: "renders" | RegExp; make: (dir: string, root: string) => unknown }> = {
  "a sheet nobody approved": { is: /review-missing/, make: () => {} },
  "a sheet a person approved": { is: "renders", make: (dir) => approveSheet(dir, REF, KEY) },
  "a sheet a person sent back": { is: /review-rejected/, make: (dir) => approveSheet(dir, REF, KEY, "rejected", "no") },
  "the agent's own reading, where a person reviews": { is: /sheet-review/, make: (dir, root) => { writeFileSync(join(root, "sample/settings.yaml"), "sheet:\n  approval: auto\n"); recordSheetReading(dir, { episodeRef: REF }, { problems: [] }); rmSync(join(root, "sample/settings.yaml")); } },
  "the agent's own reading, where it counts": { is: "renders", make: (dir, root) => { writeFileSync(join(root, "sample/settings.yaml"), "sheet:\n  approval: auto\n"); recordSheetReading(dir, { episodeRef: REF }, { problems: [] }); } },
  "a spec a person sent back, its sheet approved": { is: /spec-sent-back/, make: async (dir) => { approveSheet(dir, REF, KEY); await decided(dir, "rejected", NOON); } },
  "one approved by the agent alone since": { is: /spec-sent-back/, make: async (dir) => { approveSheet(dir, REF, KEY); await decided(dir, "rejected", NOON); await decided(dir, "approved", LATER, false); } },
  "one a person approved since": { is: "renders", make: async (dir) => { approveSheet(dir, REF, KEY); await decided(dir, "rejected", NOON); await decided(dir, "approved", LATER); } },
};

it.each(Object.entries(CASES))("%s: a render is answered the same before the journal is set aside and after", async (_what, { is, make }) => {
  const root = mkdtempSync(join(tmpdir(), "render-aside-"));
  roots.push(root);
  const dir = join(root, "sample/series/poetry/episodes/morning"), journal = join(dir, "journal/events.jsonl");
  specEpisode(dir, REF);
  await makeLayoutSheet(dir, { episodeRef: REF });
  await make(dir, root);
  const answer = async (label: string) => renderEpisode(dir, { episodeRef: REF, label }).then(() => "renders", (error: Error & { code?: string; problems?: { code: string }[] }) => `${error.code} ${error.problems?.map(({ code }) => code).join(" ") ?? ""} ${error.message}`);
  const before = await answer("one");
  if (is === "renders") expect(before).toBe("renders");
  else expect(before).toMatch(is);
  mkdirSync(dirname(journal), { recursive: true });
  const line = `${JSON.stringify(buildJournalEvent({ type: "file-changed", actor: "human", episode: REF, data: { change: "written", path: "x".repeat(4_000), kind: "file", previous: null, origin: "human" } }))}\n`;
  if (!existsSync(journal)) writeFileSync(journal, "");
  appendFileSync(journal, line.repeat(Math.ceil((31 * 2 ** 20 - statSync(journal).size) / line.length)));
  await setJournalAside(root, dir, REF, { people: peopleOf(root, "sample", { key: KEY }) });
  expect(await answer("two")).toBe(before);
});
