import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { takesAlongside, takesFollowing } from "../src/take-register.js";
import { sha256 } from "../src/testing.js";

/** The takes that were a line of narration, made the line that takes its place (ADR-0106). */

let root: string;
const [OLD, NEW, OTHER] = ["old", "new", "other"].map((name) => Buffer.from(`RIFF ${name}`)) as [Buffer, Buffer, Buffer];
const TAKES = "artifacts/narration/takes.json";
const LINE = "artifacts/narration/n1.wav";
const file = (id: string, bytes: Buffer) => ({ path: `assets/takes/${id}.${sha256(bytes).slice(7, 15)}.wav`, hash: sha256(bytes), durationSeconds: 1 });
const take = (id: string, bytes: Buffer, more: object = {}) => ({ id, audio: file(id, bytes), text: "A line.", language: "en", role: "guide", voice: { provider: "a-voice", settings: { speed: 1 } }, ...more });
function put(takes: object[]): void {
  const doc = { apiVersion: "studio.video/v1alpha1", kind: "NarrationTakes", takes, units: [] };
  mkdirSync(join(root, "artifacts/narration"), { recursive: true });
  mkdirSync(join(root, "assets/takes"), { recursive: true });
  writeFileSync(join(root, TAKES), JSON.stringify(doc));
  for (const one of takes as { audio: { path: string } }[]) writeFileSync(join(root, one.audio.path), "x");
}
const follow = (record: Record<string, unknown> | null, more: object = {}) => takesFollowing(root, [{ path: LINE, replaced: OLD, audio: NEW, extension: ".wav", record, ...more }]);
const said = (files: { path: string; content: Buffer }[]) => JSON.parse(files.at(-1)!.content.toString()).takes as Record<string, unknown>[];
const RECORD = { provider: "elevenlabs", model: "a-model", voiceId: "v1", text: "Another line.", durationSeconds: 2.3456 };

beforeEach(() => { root = mkdtempSync(join(tmpdir(), "takes-following-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("takesFollowing", () => {
  it("makes each take that is the line the new one, and leaves the others as they are", async () => {
    const other = take("other", OTHER, { timing: { path: "artifacts/timing/other.json", hash: sha256("t") } });
    put([take("title", OLD, { timing: { path: "artifacts/timing/title.json", hash: sha256("t") } }), other, take("again", OLD)]);
    const made = (await follow(RECORD))!;
    expect(made.takes).toEqual(["title", "again"]);
    expect(said(made.files)).toEqual([
      { id: "title", audio: { ...file("title", NEW), durationSeconds: 2.346 }, text: "Another line.", language: "en", role: "guide", voice: { provider: "elevenlabs", model: "a-model", voiceId: "v1" }, registeredFrom: LINE },
      other, expect.objectContaining({ id: "again", audio: { ...file("again", NEW), durationSeconds: 2.346 } }),
    ]);
    expect(made.files.map(({ path }) => path)).toEqual([file("title", NEW).path, file("again", NEW).path, TAKES]);
    // Only while the document is the one read; and it writes nothing itself.
    expect(made.files.at(-1)!.expected).toBe(sha256(readFileSync(join(root, TAKES))).slice(7, 23));
    expect(made.remove).toEqual([file("title", OLD).path, file("again", OLD).path]);
  });

  it("keeps the written text when the voice is given other words than it, and says those", async () => {
    put([take("title", OLD, { text: "S'aprì.", spokenText: "Saprì." })]);
    expect(said((await follow({ ...RECORD, text: "Saprìi." }))!.files)[0]).toMatchObject({ text: "S'aprì.", spokenText: "Saprìi." });
    expect(said((await follow({ ...RECORD, text: "S'aprì." }))!.files)[0]).not.toHaveProperty("spokenText");
    // With no record, only the sound is known.
    expect(said((await takesFollowing(root, [{ path: LINE, replaced: OLD, audio: NEW, extension: ".wav", record: { durationSeconds: 1 } }]))!.files)[0]).toMatchObject({ text: "S'aprì.", spokenText: "Saprì.", voice: { provider: "a-voice" } });
  });

  it("is nothing where no take is the line: none registered, another's, the same sound again, or no line before", async () => {
    expect(await follow(RECORD)).toBeNull();
    put([take("other", OTHER)]);
    expect(await follow(RECORD)).toBeNull();
    put([take("title", OLD)]);
    expect(await follow(RECORD, { audio: OLD })).toBeNull();
    expect(await follow(RECORD, { replaced: null })).toBeNull();
  });

  it("follows the line it was registered from, and not another with the same sound", async () => {
    const other = "artifacts/narration/n2.wav";
    put([take("t1", OLD, { registeredFrom: LINE }), take("t2", OLD, { registeredFrom: other })]);
    for (const line of [LINE, other]) writeFileSync(join(root, line), OLD);
    const first = (await follow(RECORD))!;
    expect([first.takes, first.left]).toEqual([["t1"], []]);
    expect(said(first.files)[1]).toEqual(take("t2", OLD, { registeredFrom: other }));
    expect((await follow(RECORD, { path: other }))!.takes).toEqual(["t2"]);
  });

  it("leaves a take that does not say its line when two lines have its sound, and says which and why", async () => {
    put([take("old", OLD), take("t1", OLD, { registeredFrom: LINE })]);
    for (const line of [LINE, "artifacts/narration/n2.wav"]) writeFileSync(join(root, line), OLD);
    const made = (await follow(RECORD))!;
    expect([made.takes, made.left]).toEqual([["t1"], [{ take: "old", why: "it does not say which file it was registered from, and artifacts/narration/n1.wav and artifacts/narration/n2.wav had the same sound" }]]);
    expect(said(made.files)[0]).toEqual(take("old", OLD));
    put([take("old", OLD)]);
    expect(await follow(RECORD)).toEqual({ takes: [], files: [], remove: [], left: [expect.objectContaining({ take: "old" })] });
    // A line of its own sound again: it is that one, and says so from then on.
    writeFileSync(join(root, "artifacts/narration/n2.wav"), OTHER);
    const alone = (await follow(RECORD))!;
    expect([alone.takes, alone.left, said(alone.files)[0]!.registeredFrom]).toEqual([["old"], [], LINE]);
  });

  it("leaves a take whose sound is not the one that was there, and says so", async () => {
    put([take("cut", OTHER, { registeredFrom: LINE }), take("is", NEW, { registeredFrom: LINE })]);
    const left = [{ take: "cut", why: "it was registered from artifacts/narration/n1.wav, and its sound is not the one that was there" }];
    expect(await follow(RECORD)).toEqual({ takes: [], files: [], remove: [], left });
    expect((await follow(RECORD, { replaced: null }))!.left).toEqual([{ take: "cut", why: "it was registered from artifacts/narration/n1.wav, and nothing was there" }]);
    writeFileSync(join(root, "to.wav"), NEW);
    expect(await takesAlongside({ dir: root, asset: "artifacts/narration/n1", file: { path: LINE, now: null, to: join(root, "to.wav") }, record: null })).toEqual({ changes: [{ path: TAKES, put: { as: sha256(readFileSync(join(root, TAKES))).slice(7, 23) } }], said: { takes: [], left: expect.stringMatching(/^cut: /) } });
  });

  it("has a choice count on the document as it was read when no take is of the line, so that one registered meanwhile is not left behind", async () => {
    writeFileSync(join(root, "to.wav"), NEW);
    const asked = { dir: root, asset: "artifacts/narration/n1", file: { path: LINE, now: null, to: join(root, "to.wav") }, record: null };
    expect(await takesAlongside(asked)).toEqual({ changes: [{ path: TAKES, put: null, expected: null }], said: { takes: [], left: null } });
    put([take("other", OTHER)]);
    expect((await takesAlongside(asked))!.changes).toEqual([{ path: TAKES, put: { as: sha256(readFileSync(join(root, TAKES))).slice(7, 23) } }]);
  });

  it("says why when it cannot, and a choice goes on without the takes", async () => {
    put([take("title", OLD)]);
    await expect(follow(RECORD, { extension: ".flac" })).rejects.toMatchObject({ code: "bad-audio" });
    writeFileSync(join(root, TAKES), readFileSync(join(root, TAKES), "utf-8").replace("NarrationTakes", "Other"));
    await expect(follow(RECORD)).rejects.toMatchObject({ code: "bad-take" });
    for (const [name, bytes] of [["now.wav", OLD], ["to.wav", NEW]] as const) writeFileSync(join(root, name), bytes);
    const asked = { dir: root, file: { path: "artifacts/narration/n1.wav", now: join(root, "now.wav"), to: join(root, "to.wav") }, record: null };
    expect(await takesAlongside({ ...asked, asset: "assets/sounds/n1" })).toBeNull();
    // Its length is measured when no record says it, and what cannot be is said with no place of the machine.
    expect(await takesAlongside({ ...asked, asset: "artifacts/narration/n1" })).toEqual({ changes: [], said: { takes: [], left: "the new line is no sound that can be measured" } });
    writeFileSync(join(root, "record.json"), JSON.stringify(RECORD));
    expect(await takesAlongside({ ...asked, record: join(root, "record.json"), asset: "artifacts/narration/n1" })).toEqual({ changes: [], said: { takes: [], left: expect.stringContaining(TAKES) } });
    expect(await takesAlongside({ ...asked, record: join(root, "gone.json"), asset: "artifacts/narration/n1" })).toEqual({ changes: [], said: { takes: [], left: expect.not.stringContaining(root) } });
  });
});
