// ---------------------------------------------------------------------------
// pva_release_model: a model or a rig of an episode, released as a form
// ---------------------------------------------------------------------------
// The real tool on real binary glTFs (tests/fixtures/rig-glb.ts) and a real
// character on disk: what lands in the character's folder is read back from
// its bytes, and the record from the character's own manifest.
// ---------------------------------------------------------------------------

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import fs from "node:fs";
import { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { castRole, checkCharacter, createCharacter, readCharacter, resolveCast, updateCharacter } from "@studio/cast";
import { readGlb, writeGlb } from "../src/glb.js";
import { examineRig } from "../src/rig-exam.js";
import { readReleasedForm, registerReleaseTools } from "../src/release-tools.js";
import { STOOD_NODE, figureBox } from "../src/stand.js";
import { undoStep } from "@studio/contracts/src/generation-results.mjs";
import { JOURNAL_RELATIVE_PATH, parseJournal } from "@studio/contracts/src/journal.mjs";
import { BIPED, rigGlb, type FixtureRig } from "./fixtures/rig-glb.js";

const REF = { channel: "sample-channel", series: "sample-series", episode: "ep" };
const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const round = (values: readonly number[]) => values.map((v) => Math.round(v * 1000) / 1000 + 0);

/** The biped as a rigging service leaves it: one unit tall, its origin at its middle. */
const AS_MADE: FixtureRig = {
  ...BIPED,
  box: { min: [-1 / 3, -0.5, -1 / 9], max: [1 / 3, 0.5, 1 / 9] },
  joints: BIPED.joints.map((joint) => ({ ...joint, at: [joint.at[0] / 1.8, joint.at[1] / 1.8 - 0.5, joint.at[2] / 1.8] as [number, number, number] })),
};
const RIG = rigGlb(AS_MADE);
const clipOf = (name: string) => rigGlb({ ...AS_MADE, clips: [{ name, seconds: 1, moves: [7, 9] }] });

interface Tool {
  name: string;
  description: string;
  execute: (...args: unknown[]) => Promise<{ content: Array<{ text: string }>; details: Record<string, unknown> }>;
}

function listed(folder: string, under = ""): string[] {
  return readdirSync(join(folder, under)).sort().flatMap((name) => (statSync(join(folder, under, name)).isDirectory() ? listed(folder, `${under}${name}/`) : [`${under}${name}`]));
}

describe("pva_release_model", () => {
  let root: string;
  let models: string;
  let tool: Tool;
  const saved = process.env.AVG_LIBRARY_ROOT;
  const character = () => join(root, REF.channel, "characters", "guide");
  const release = (params: Record<string, unknown> = {}) => tool.execute("call", { ...REF, modelPath: "assets/models/guide.glb", character: "guide", ...params });
  const put = (name: string, content: string | Uint8Array) => writeFileSync(join(models, name), content);
  /** The sheet pva_rig_sheet leaves beside a rig: what was posed, and which clips were played. */
  const pose = (rig: Uint8Array, played: string[], poses = [{ name: "rest", strained: 0, torn: 0 }, { name: "arms up", strained: 0.004, torn: 3 }]) => {
    put("guide.poses.png", "the pose sheet");
    for (const name of played) put(`guide.clip.${name}.sheet.png`, `six moments of ${name}`);
    put("guide.sheet.json", JSON.stringify({
      version: 1, rigFile: "guide.glb", rigSha256: sha256(rig), faces: "+z", rig: { bones: 11, vertices: 11, edges: 45000, skeleton: "biped" },
      poses: { sheet: "guide.poses.png", list: poses },
      clips: played.map((name) => ({ name, from: "file", sheet: `guide.clip.${name}.sheet.png`, seconds: 1.04, travel: name === "walking" ? 0.05 : 0 })),
    }));
  };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pva-release-"));
    const episode = join(root, REF.channel, "series", REF.series, "episodes", REF.episode);
    models = join(episode, "assets", "models");
    mkdirSync(models, { recursive: true });
    mkdirSync(join(episode, "assets", "images"), { recursive: true });
    writeFileSync(join(episode, "assets", "images", "boy.png"), "the picture");
    put("boy.glb", "the model the rig was made from");
    put("boy.preview.webp", "its preview");
    put("boy.provenance.json", JSON.stringify({ provider: "fal.ai", model: "Tripo H3.1 image to 3D", imagePath: "assets/images/boy.png" }));
    put("guide.glb", RIG);
    put("guide.provenance.json", JSON.stringify({ provider: "fal.ai", model: "Hyper3D Rigging", engine: "hyper3d", skinning: "core", modelPath: "assets/models/boy.glb", clips: [{ name: "walking" }, { name: "running" }] }));
    put("guide.clip.walking.glb", clipOf("walk"));
    put("guide.clip.running.glb", clipOf("run"));
    put("guide.clip.wave.glb", clipOf("wave"));
    put("guide.clip.wave.provenance.json", JSON.stringify({ tool: "pva_generate_motion", generation: { provider: "fal.ai", model: "Hunyuan Motion", prompt: "A person waves hello." } }));
    pose(RIG, ["walking", "wave"]);
    process.env.AVG_LIBRARY_ROOT = root;
    createCharacter(root, [REF.channel], { id: "guide", name: "The Guide" });
    const tools: Tool[] = [];
    registerReleaseTools({ registerTool: (one: Tool) => tools.push(one) } as never);
    tool = tools[0]!;
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
    if (saved === undefined) delete process.env.AVG_LIBRARY_ROOT; else process.env.AVG_LIBRARY_ROOT = saved;
  });

  it("is one tool, and says it is local and free", () => {
    expect(tool.name).toBe("pva_release_model");
    expect(tool.description).toContain("in one step. Local, free");
  });

  it("releases a rig with the clips that were played, its sheets and the records of what made it", async () => {
    const result = await release({ height: 1.2, licence: { id: "LicenseRef-channel", holder: "The channel", redistributable: false } });
    const folder = join(character(), "forms", "rig", "v1");
    expect(listed(folder)).toEqual([
      "clips/walking.glb", "clips/wave.glb", "form.json",
      "provenance/boy.provenance.json", "provenance/guide.clip.wave.provenance.json", "provenance/guide.provenance.json",
      "reference/picture.png", "reference/preview.webp", "rig.glb",
      "sheets/clip.walking.png", "sheets/clip.wave.png", "sheets/poses.png", "sheets/sheet.json",
    ]);
    expect(result.content[0]!.text.split("\n")).toEqual([
      expect.stringMatching(/^✅ The Guide \(sample-channel\/guide\): "rig" v1 released — rig-3d, 13 files, 0\.0MB, tree [0-9a-f]{12}…$/),
      "   stood (sized ×1.2, moved 0, 0.6, 0): faces +z, feet on y 0, 0.8 wide × 1.2 tall × 0.267 deep",
      "   in sample-channel/characters/guide/forms/rig/v1: open rig.glb; clips in clips/",
      "   actions: walking, wave",
      "   left out: running (not played on the rig's sheet)",
      '   next: give it a role — pva_cast { channel, series, role, character: "guide" } — then film it by its role: pva_rig_shot { role }',
    ]);

    // The released rig stands: read from its own bytes, by the exam every rig sits.
    const stood = readFileSync(join(folder, "rig.glb"));
    expect(examineRig(stood)).toMatchObject({ ok: true, floor: 0, size: [0.8, 1.2, 0.267] });
    // Nothing of the body was rewritten: the numbers are the bytes the service returned.
    expect(Buffer.from(readGlb(stood)!.bin!).equals(Buffer.from(readGlb(RIG)!.bin!))).toBe(true);
    // A clip stands where its rig does, and still holds its motion.
    const clip = readGlb(readFileSync(join(folder, "clips", "walking.glb")))!;
    expect(clip.json.nodes!.at(-1)).toMatchObject({ name: STOOD_NODE, translation: [0, 0.6, 0], scale: [1.2, 1.2, 1.2] });
    expect(clip.json.animations).toHaveLength(1);
    expect(round(figureBox(clip)!.min)).toEqual([-0.4, 0, -0.133]);

    const record = readReleasedForm(folder)!;
    expect(record).toMatchObject({
      version: 1, tool: "pva_release_model", medium: "rig-3d", entry: "rig.glb", faces: "+z", floor: 0, size: [0.8, 1.2, 0.267],
      from: { ...REF, path: "assets/models/guide.glb", sha256: sha256(RIG) },
      stand: { degrees: 0, scale: 1.2, move: [0, 0.6, 0], faced: "+z" },
      skeleton: { joints: 11, kind: "biped", influences: 1 },
      leftOut: [{ name: "running", why: "not played on the rig's sheet" }],
      sheet: { poses: "sheets/poses.png", report: "sheets/sheet.json", pulled: [] },
    });
    expect(record.clips).toEqual([
      { name: "walking", file: "clips/walking.glb", seconds: 1.04, travel: 0.05, made: "came with the rig", sheet: "sheets/clip.walking.png", from: { path: "assets/models/guide.clip.walking.glb", sha256: sha256(clipOf("walk")) } },
      { name: "wave", file: "clips/wave.glb", seconds: 1.04, travel: 0, made: "generated from a sentence", sheet: "sheets/clip.wave.png", from: { path: "assets/models/guide.clip.wave.glb", sha256: sha256(clipOf("wave")) } },
    ]);
    expect(record.files.find((file) => file.file === "reference/picture.png")).toEqual({ file: "reference/picture.png", from: "assets/images/boy.png", sha256: sha256(Buffer.from("the picture")) });

    // The character has the form, says what it can do, and the release is on record with what made it.
    const manifest = readCharacter(root, [REF.channel], "guide").manifest!;
    expect(manifest.forms).toHaveLength(1);
    expect(manifest.forms![0]).toMatchObject({ id: "rig", medium: "rig-3d", current: "v1", can: { actions: ["walking", "wave"], views: ["front", "three-quarter", "side", "back"] } });
    expect(manifest.forms![0]!.releases![0]).toMatchObject({
      id: "v1", path: "forms/rig/v1", entry: "rig.glb", tree: { files: 13 }, licence: { id: "LicenseRef-channel", holder: "The channel", redistributable: false },
      madeWith: [
        { tool: "pva_generate_model", provider: "fal.ai", model: "Tripo H3.1 image to 3D" },
        { tool: "pva_rig_model", provider: "fal.ai", model: "Hyper3D Rigging", note: "engine hyper3d, core skinning; clips that came with it: walking, running" },
        { tool: "pva_generate_motion", provider: "fal.ai", model: "Hunyuan Motion", note: 'the clip wave: "A person waves hello."' },
        { tool: "pva_release_model", note: "stood: sized ×1.2, moved 0, 0.6, 0" },
      ],
    });
    expect(checkCharacter(root, [REF.channel], "guide").filter((problem) => problem.severity === "error")).toEqual([]);

    // It can be cast as it is: the role pins the release.
    await castRole(root, { channel: REF.channel, series: REF.series }, { role: "host", character: "guide" });
    expect(resolveCast(root, { channel: REF.channel, series: REF.series }, { verify: true })[0]).toMatchObject({ state: "ready", reason: 'The Guide as "rig" v1' });
  });

  it("leaves what it copies to whoever might use it where it was", async () => {
    chmodSync(join(models, "..", "images", "boy.png"), 0o640);
    await release();
    expect(statSync(join(character(), "forms", "rig", "v1", "reference", "picture.png")).mode & 0o777).toBe(0o640);
  });

  it("is one step of the character's level, undone whole", async () => {
    await release();
    const lines = parseJournal(readFileSync(join(root, REF.channel, JOURNAL_RELATIVE_PATH), "utf-8")) as unknown as { correlationId: string; data: { path: string } }[];
    const paths = lines.map(({ data }) => data.path).sort();
    expect(paths).toEqual(["characters/guide/character.yaml", ...listed(join(character(), "forms", "rig", "v1")).map((name) => `characters/guide/forms/rig/v1/${name}`)].sort());
    expect(new Set(lines.map(({ correlationId }) => correlationId)).size).toBe(1);
    const undone = await undoStep({ root, unit: { channel: REF.channel, series: "_", episode: "_" }, levelDir: join(root, REF.channel), origin: "human", asked: true }, lines[0]!.correlationId);
    expect(undone.outcome).toBe("undone");
    expect(listed(character()).filter((name) => name.startsWith("forms/"))).toEqual([]);
    expect(readFileSync(join(character(), "character.yaml"), "utf-8")).not.toContain("rig");
  });

  it("takes the next release id, leaves the first as it was, and says what the form can do now", async () => {
    await release();
    const first = join(character(), "forms", "rig", "v1");
    const before = listed(first).map((file) => sha256(readFileSync(join(first, file))));
    put("guide.clip.bow.glb", clipOf("bow"));
    pose(RIG, ["bow"]);
    const second = await release({ clips: ["bow"], note: "a bow, and no walk" });
    expect(second.content[0]!.text).toContain('"rig" v2 released');
    expect(second.content[0]!.text).toContain("   stood (moved 0, 0.5, 0): faces +z, feet on y 0, 0.667 wide × 1 tall × 0.222 deep");
    expect(listed(first).map((file) => sha256(readFileSync(join(first, file))))).toEqual(before);
    const form = readCharacter(root, [REF.channel], "guide").manifest!.forms![0]!;
    expect(form).toMatchObject({ current: "v2", can: { actions: ["bow"] } });
    expect(form.releases!.map((entry) => entry.id)).toEqual(["v1", "v2"]);
    expect(form.releases![1]).toMatchObject({ note: "a bow, and no walk" });
    // The same file, stood the same way: a release does not depend on the one before it.
    expect(readReleasedForm(join(character(), "forms", "rig", "v2"))!.stand.move).toEqual([0, 0.5, 0]);
    await expect(release({ release: "v2" })).rejects.toThrow('the release "v2" of guide\'s form "rig" is already there: a release is never edited');
    await expect(release({ release: "Second One" })).rejects.toThrow("must be lowercase letters, digits and single hyphens");
  });

  it("asked for again as it was makes no other release, and makes one where anything asked is other than it is", async () => {
    await release({ note: "the first", licence: { id: "CC0-1.0" } });
    const manifest = () => readFileSync(join(character(), "character.yaml"), "utf-8");
    const before = [manifest(), listed(character())];
    for (const params of [{}, { note: "the first" }, { licence: { id: "CC0-1.0" }, clips: ["wave", "walking"] }]) {
      const again = await release(params);
      expect(again.content[0]!.text).toBe('The Guide (sample-channel/guide): "rig" v1 is this already, file by file: nothing was released again');
      expect(again.details).toMatchObject({ release: { id: "v1" }, form: { entry: "rig.glb" } });
    }
    expect([manifest(), listed(character())]).toEqual(before);
    const ids = () => readCharacter(root, [REF.channel], "guide").manifest!.forms![0]!.releases!.map(({ id }) => id);
    await release({ note: "another" });
    await release({ height: 1.3 });
    await release({ release: "by-name", height: 1.3 });
    expect(ids()).toEqual(["v1", "v2", "v3", "by-name"]);
    // It is the newest that is compared, whichever is current; and one whose folder is gone is no release to answer with.
    updateCharacter(root, [REF.channel], "guide", { form: { id: "rig", current: "v1" } });
    expect((await release({ height: 1.3 })).content[0]!.text).toContain("It is not the form's current release");
    rmSync(join(character(), "forms/rig/by-name"), { recursive: true });
    await release({ height: 1.3 });
    expect(ids()).toEqual(["v1", "v2", "v3", "by-name", "v4"]);
    // Nor is one whose files are not what was released.
    writeFileSync(join(character(), "forms/rig/v4/clips/wave.glb"), "another");
    await release({ height: 1.3 });
    expect(ids()).toEqual(["v1", "v2", "v3", "by-name", "v4", "v5"]);
  });

  it("a face asked for again as it was makes no other release", async () => {
    pose(RIG, ["walking"]);
    await release();
    const face = faceOf(readFileSync(join(character(), "forms/rig/v1/rig.glb")));
    const give = () => tool.execute("call", { ...REF, character: "guide", face });
    expect((await give()).content[0]!.text).toContain('"rig" v2 released from v1 with a face');
    expect((await give()).content[0]!.text).toContain('"rig" v2 is this already');
    expect(existsSync(join(character(), "forms/rig/v3"))).toBe(false);
  });

  it("asked for twice at once is one, and the other is told so in plain words", async () => {
    const both = await Promise.allSettled([release({ note: "one" }), release({ note: "two" })]);
    const [lost] = both.filter((each) => each.status === "rejected") as PromiseRejectedResult[];
    expect(both.filter(({ status }) => status === "fulfilled")).toHaveLength(1);
    expect(String(lost!.reason.message)).toBe("the release v1 is already there: another was made meanwhile. Ask again to take the next one");
    expect(readCharacter(root, [REF.channel], "guide").manifest!.forms![0]!.releases).toHaveLength(1);
    expect(checkCharacter(root, [REF.channel], "guide").filter(({ severity }) => severity === "error")).toEqual([]);
  });

  it("on another disk than its level's, mounted there or by a link, is refused, with why, and nothing of it is left", async () => {
    const before = [readFileSync(join(character(), "character.yaml"), "utf-8"), listed(character())];
    const { renameSync } = fs;
    fs.renameSync = (from, to) => {
      if (String(to).endsWith(join("rig", "v1"))) throw Object.assign(new Error(`EXDEV: cross-device link not permitted, rename '${String(from)}' -> '${String(to)}'`), { code: "EXDEV" });
      renameSync(from, to);
    };
    syncBuiltinESMExports();
    const failed = await release().catch((error: Error) => error).finally(() => { fs.renameSync = renameSync; syncBuiltinESMExports(); });
    expect((failed as Error).message).toMatch(/on another disk than the rest of its level.*nothing was released/);
    expect((failed as Error).message).not.toContain(root);
    expect([readFileSync(join(character(), "character.yaml"), "utf-8"), listed(character())]).toEqual(before);

    const elsewhere = mkdtempSync(join(tmpdir(), "pva-elsewhere-"));
    fs.cpSync(join(root, REF.channel, "characters"), join(elsewhere, "characters"), { recursive: true });
    rmSync(join(root, REF.channel, "characters"), { recursive: true });
    symlinkSync(join(elsewhere, "characters"), join(root, REF.channel, "characters"));
    try {
      await expect(release()).rejects.toThrow("through a symbolic link");
      expect(listed(character())).toEqual(before[1]);
    } finally {
      rmSync(elsewhere, { recursive: true });
    }
  });

  describe.each(["making", "placing", "placed"])("killed as it is %s: no release that a role can have, and the next is whole", (when) => {
    const killed = (params: object) => spawnSync(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./release-killed.worker.ts", import.meta.url)), root, when, JSON.stringify({ ...REF, character: "guide", ...params })], { stdio: "inherit" }).signal;
    /** What a killed process held lapses by itself after 30 seconds: nothing here waits for a clock. */
    const lapse = () => {
      for (const name of readdirSync(root, { recursive: true }) as string[]) {
        const file = join(root, name);
        if (name.endsWith(".lock")) writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, "utf-8")), expiresAt: new Date(0).toISOString() }));
      }
    };
    const said = () => readCharacter(root, [REF.channel], "guide").manifest!.forms ?? [];
    const errors = () => checkCharacter(root, [REF.channel], "guide").filter(({ severity }) => severity === "error");
    const ids = () => said()[0]!.releases!.map(({ id }) => id);

    it("a rig's", { timeout: 60_000 }, async () => {
      pose(RIG, ["walking"]);
      expect(killed({ modelPath: "assets/models/guide.glb" })).toBe("SIGKILL");
      expect([said(), errors()]).toEqual([[], []]);
      lapse();
      await release();
      // The folder of one killed right after it had its place is on no record, and its number is passed over.
      expect([ids(), errors()]).toEqual([[when === "placed" ? "v2" : "v1"], []]);
      expect(existsSync(join(root, REF.channel, ".making"))).toBe(false);
    });

    it("a face's", { timeout: 60_000 }, async () => {
      pose(RIG, ["walking"]);
      await release();
      const face = faceOf(readFileSync(join(character(), "forms/rig/v1/rig.glb")));
      const before = readFileSync(join(character(), "character.yaml"), "utf-8");
      expect(killed({ face })).toBe("SIGKILL");
      expect([readFileSync(join(character(), "character.yaml"), "utf-8"), errors()]).toEqual([before, []]);
      lapse();
      await tool.execute("call", { ...REF, character: "guide", face });
      expect([ids(), errors()]).toEqual([["v1", when === "placed" ? "v3" : "v2"], []]);
      expect(existsSync(join(root, REF.channel, ".making"))).toBe(false);
    });
  });

  it("stopped before it has its place, leaves neither the folder nor the record, nor what it was made in", async () => {
    const before = readFileSync(join(character(), "character.yaml"), "utf-8");
    await expect(tool.execute("call", { ...REF, modelPath: "assets/models/guide.glb", character: "guide" }, AbortSignal.abort(new Error("stopped")))).rejects.toThrow("stopped");
    expect([existsSync(join(character(), "forms")), readFileSync(join(character(), "character.yaml"), "utf-8"), existsSync(join(root, REF.channel, ".making"))]).toEqual([false, before, false]);
  });

  it("says when its sheet showed poses that pulled the surface, and that no licence was stated", async () => {
    pose(RIG, [], [{ name: "rest", strained: 0, torn: 0 }, { name: "arms up", strained: 0.05, torn: 3 }, { name: "bow", strained: 0.001, torn: 200 }, { name: "step", strained: 0.01, torn: 10 }]);
    const lines = (await release()).content[0]!.text.split("\n");
    expect(lines).toContain("   no actions: it has no clip that was played on its sheet. It can stand");
    expect(lines).toContain("   left out: running (not played on the rig's sheet), walking (not played on the rig's sheet), wave (not played on the rig's sheet)");
    expect(lines).toContain("   ⚠️ on its sheet these poses pulled the surface further than a sound rig does: arms up, bow. It was released as it is; look at sheets/poses.png");
    expect(lines).toContain("   no licence was stated: say whose it is and whether it may be published with pva_update_character before the channel is shared");
    const form = readCharacter(root, [REF.channel], "guide").manifest!.forms![0]!;
    expect(form.can).toEqual({ views: ["front", "three-quarter", "side", "back"] });
  });

  it("releases a model with no skeleton as a statue, turned from the way it was told it faces", async () => {
    const rig = readGlb(RIG)!;
    put("boy.glb", writeGlb({ ...rig.json, skins: [], nodes: rig.json.nodes!.map((node) => (node.mesh !== undefined ? { name: node.name, mesh: node.mesh } : node)) }, rig.bin));
    await expect(release({ modelPath: "assets/models/boy.glb" })).rejects.toThrow("say which way the model faces in its file (`faces`: +z, +x, -x or -z)");
    await expect(release({ modelPath: "assets/models/boy.glb", faces: "+x", clips: ["walking"] })).rejects.toThrow("a model with no skeleton has no clips to release");
    const result = await release({ modelPath: "assets/models/boy.glb", faces: "+x" });
    const folder = join(character(), "forms", "model", "v1");
    expect(listed(folder)).toEqual(["form.json", "model.glb", "provenance/boy.provenance.json", "reference/picture.png", "reference/preview.webp"]);
    const lines = result.content[0]!.text.split("\n");
    expect(lines[0]).toContain('"model" v1 released — model-3d, 5 files');
    expect(lines[1]).toBe("   stood (turned -90°, moved 0, 0.5, 0): faces +z, feet on y 0, 0.222 wide × 1 tall × 0.667 deep");
    expect(lines.at(-1)).toBe('   next: give it a role — pva_cast { channel, series, role, character: "guide" }. It is a statue: it can be placed, turned and lit');
    expect(readReleasedForm(folder)).toMatchObject({ medium: "model-3d", entry: "model.glb", stand: { degrees: -90, faced: "+x" }, clips: [], leftOut: [] });
    expect(readReleasedForm(folder)).not.toHaveProperty("skeleton");
    const form = readCharacter(root, [REF.channel], "guide").manifest!.forms![0]!;
    expect(form).toMatchObject({ id: "model", medium: "model-3d", can: { views: ["front", "three-quarter", "side", "back"] } });
    expect(form.releases![0]!.madeWith).toEqual([
      { tool: "pva_generate_model", provider: "fal.ai", model: "Tripo H3.1 image to 3D" },
      { tool: "pva_release_model", note: "stood: turned -90°, moved 0, 0.5, 0" },
    ]);
  });

  it("refuses a rig that failed its exam, one never posed, and one changed since it was posed", async () => {
    const forms = join(character(), "forms");
    rmSync(join(models, "guide.sheet.json"));
    await expect(release()).rejects.toThrow("the rig was never posed: assets/models/guide.sheet.json is not there. Run pva_rig_sheet, look at the sheet, then release it");
    pose(clipOf("another file"), []);
    await expect(release()).rejects.toThrow("the rig changed since it was posed: assets/models/guide.sheet.json is of another file");
    const unbound = rigGlb({ ...AS_MADE, unbound: true });
    put("guide.glb", unbound);
    pose(unbound, []);
    await expect(release()).rejects.toThrow("the rig failed its exam and is not released:\n  - no part of the body is bound to the skeleton");
    expect(existsSync(forms)).toBe(false);
    expect(readCharacter(root, [REF.channel], "guide").manifest!.forms).toEqual([]);
  });

  it("refuses a clip that is not there, one that was not played, and one of another skeleton", async () => {
    await expect(release({ clips: ["jump"] })).rejects.toThrow("the rig has no clip named jump: assets/models/guide.clip.jump.glb is not there. It has: running, walking, wave");
    await expect(release({ clips: ["running"] })).rejects.toThrow("the clip running was not played on the rig's sheet: run pva_rig_sheet, look at guide.clip.running.sheet.png, then release it");
    put("guide.clip.walking.glb", rigGlb({ ...AS_MADE, joints: AS_MADE.joints.map((joint) => ({ ...joint, name: `mixamorig:${joint.name}` })), clips: [{ seconds: 1, moves: [7] }] }));
    await expect(release({ clips: ["walking"] })).rejects.toThrow("the clip walking is not of this rig: its skeleton has other bones. Carry it to the rig with pva_retarget_clip");
    expect(existsSync(join(character(), "forms"))).toBe(false);
    // Left to choose, it leaves that clip out and says why.
    const lines = (await release()).content[0]!.text.split("\n");
    expect(lines).toContain("   actions: wave");
    expect(lines).toContain("   left out: running (not played on the rig's sheet), walking (its skeleton is not this rig's)");
  });

  it("releases a clip only as the bytes its sheet played, when the sheet says which they were", async () => {
    const record = JSON.parse(readFileSync(join(models, "guide.sheet.json"), "utf8"));
    for (const clip of record.clips) Object.assign(clip, { file: `guide.clip.${clip.name}.glb`, sha256: sha256(readFileSync(join(models, `guide.clip.${clip.name}.glb`))) });
    put("guide.sheet.json", JSON.stringify(record));
    // The walk is carried to the rig again after its sheet: nobody has seen this one.
    put("guide.clip.walking.glb", clipOf("walk, carried again"));
    await expect(release({ clips: ["walking"] })).rejects.toThrow("the clip walking is not the file its sheet played: it changed since, or the sheet played another file of that name. Run pva_rig_sheet with it, look at guide.clip.walking.sheet.png, then release it");
    const lines = (await release()).content[0]!.text.split("\n");
    expect(lines).toContain("   actions: wave");
    expect(lines).toContain("   left out: running (not played on the rig's sheet), walking (changed since it was played on the rig's sheet)");
  });

  it("refuses what it cannot place: no such file, no such character, a form of another medium", async () => {
    await expect(release({ modelPath: "assets/models/none.glb" })).rejects.toThrow("Model not found: assets/models/none.glb");
    await expect(release({ modelPath: "../../../../../outside.glb" })).rejects.toThrow();
    put("guide.fbx", "Kaydara FBX Binary");
    await expect(release({ modelPath: "assets/models/guide.fbx" })).rejects.toThrow("a model is released from a binary glTF (.glb)");
    put("broken.glb", "not a model");
    await expect(release({ modelPath: "assets/models/broken.glb" })).rejects.toThrow("assets/models/broken.glb could not be read as a binary glTF");
    await expect(release({ character: "nobody" })).rejects.toThrow('there is no character "nobody" in sample-channel/sample-series or sample-channel: make the character first (pva_create_character)');
    updateCharacter(root, [REF.channel], "guide", { form: { id: "rig", medium: "puppet-2d" } });
    await expect(release()).rejects.toThrow('guide already has a form "rig" and it is puppet-2d: this file is rig-3d. Give it another form id');
    const result = await release({ form: "body" });
    expect(result.content[0]!.text).toContain('"body" v1 released');
  });

  it("finds a series' own character before its channel's", async () => {
    createCharacter(root, [REF.channel, REF.series], { id: "guide", name: "The Series' Guide" });
    const result = await release();
    expect(result.content[0]!.text).toContain("The Series' Guide (sample-channel/sample-series/guide)");
    expect(existsSync(join(root, REF.channel, "series", REF.series, "characters", "guide", "forms", "rig", "v1", "rig.glb"))).toBe(true);
    expect(existsSync(join(character(), "forms"))).toBe(false);
  });

  /** A face pva_make_face kept in the episode: its record, its images, its sheet, made on `rig`. */
  const faceOf = (rig: Uint8Array, options: { sheet?: boolean } = {}) => {
    const kept = join(root, REF.channel, "series", REF.series, "episodes", REF.episode, "artifacts", "face", "guide");
    mkdirSync(kept, { recursive: true });
    writeFileSync(join(kept, "face.json"), JSON.stringify({ format: "face-layer/1", found: "painted" }));
    for (const file of ["base.png", "masks.png", "landmark.png", "sheet.png"]) writeFileSync(join(kept, file), file);
    rmSync(join(kept, "sheet.json"), { force: true });
    if (options.sheet !== false) {
      writeFileSync(join(kept, "sheet.json"), JSON.stringify({
        found: "painted", rigSha256: sha256(rig), mouths: ["A", "B", "C", "D", "E", "F", "G", "H", "X"], expressions: ["neutral", "happy", "sad"], holdsTo: 60,
      }));
    }
    return "artifacts/face/guide";
  };

  it("a face stopped before it has its place leaves neither the folder nor the record, nor what it was made in", async () => {
    pose(RIG, ["walking"]);
    await release();
    const face = faceOf(readFileSync(join(character(), "forms/rig/v1/rig.glb")));
    const before = [readFileSync(join(character(), "character.yaml"), "utf-8"), listed(character())];
    await expect(tool.execute("call", { ...REF, character: "guide", face }, AbortSignal.abort(new Error("stopped")))).rejects.toThrow("stopped");
    expect([readFileSync(join(character(), "character.yaml"), "utf-8"), listed(character())]).toEqual(before);
    expect(existsSync(join(root, REF.channel, ".making"))).toBe(false);
  });

  it("releases a rig with the face made on it: its files, its sheet, and what its form can now do with it", async () => {
    pose(RIG, ["walking"]);
    const result = await release({ face: faceOf(RIG) });
    const folder = join(character(), "forms", "rig", "v1");
    expect(listed(folder)).toEqual(expect.arrayContaining(["face/base.png", "face/face.json", "face/landmark.png", "face/masks.png", "sheets/face.json", "sheets/face.png"]));
    expect(readReleasedForm(folder)!.face).toEqual({ dir: "face", sheet: "sheets/face.json", picture: "sheets/face.png", found: "painted" });
    const can = readCharacter(root, [REF.channel], "guide").manifest!.forms![0]!.can!;
    expect(can).toMatchObject({ mouths: ["A", "B", "C", "D", "E", "F", "G", "H", "X"], expressions: ["neutral", "happy", "sad"], gaze: true });
    expect(result.content[0]!.text).toMatch(/face: 9 mouths, 3 feelings, it looks where it is told/);
  });

  it("refuses a face made on another rig, and a face whose sheet is not there", async () => {
    pose(RIG, ["walking"]);
    await expect(release({ face: faceOf(clipOf("walk")) })).rejects.toThrow(/the face was made on another rig: make it again on this one \(pva_make_face\)/);
    await expect(release({ face: faceOf(RIG, { sheet: false }) })).rejects.toThrow(/the face has no sheet: make it with pva_make_face and look at it/);
  });

  it("gives a released rig a face in a new release, from the release the face was made on", async () => {
    pose(RIG, ["walking"]);
    await release();
    const first = join(character(), "forms", "rig", "v1");
    chmodSync(join(first, "rig.glb"), 0o640);
    const result = await tool.execute("call", { ...REF, character: "guide", face: faceOf(readFileSync(join(first, "rig.glb"))) });
    const second = join(character(), "forms", "rig", "v2");
    expect(listed(second)).toEqual([...listed(first).filter((file) => file !== "form.json"), "face/base.png", "face/face.json", "face/landmark.png", "face/masks.png", "form.json", "sheets/face.json", "sheets/face.png"].sort());
    expect(readReleasedForm(second)!.clips.map((clip) => clip.name)).toEqual(["walking"]);
    expect(readFileSync(join(second, "rig.glb"))).toEqual(readFileSync(join(first, "rig.glb")));
    expect(statSync(join(second, "rig.glb")).mode & 0o777).toBe(0o640);
    expect(result.content[0]!.text).toContain('"rig" v2 released from v1 with a face');
    const manifest = readCharacter(root, [REF.channel], "guide").manifest!;
    expect(manifest.forms![0]!.current).toBe("v2");
    await castRole(root, { channel: REF.channel, series: REF.series }, { role: "guide", character: "guide" });
    const { resolveRig } = await import("../src/rig-source.js");
    expect((await resolveRig(root, REF, { role: "guide" })).face).toBe(join(second, "face"));
    await expect(tool.execute("call", { ...REF, character: "guide", face: faceOf(RIG) })).rejects.toThrow(/no release of guide's form "rig" is the rig the face was made on/);
  });

  it("starts a face's release from the newest release of the rig the face was made on, with its clips", async () => {
    // v1 with a walk; v2 the same rig with a wave too.
    pose(RIG, ["walking"]);
    await release({ clips: ["walking"] });
    pose(RIG, ["walking", "wave"]);
    await release({ clips: ["walking", "wave"] });
    const v2 = join(character(), "forms", "rig", "v2");
    const result = await tool.execute("call", { ...REF, character: "guide", face: faceOf(readFileSync(join(v2, "rig.glb"))) });
    expect(result.content[0]!.text).toContain('"rig" v3 released from v2 with a face');
    expect(readReleasedForm(join(character(), "forms", "rig", "v3"))!.clips.map((clip) => clip.name)).toEqual(["walking", "wave"]);
  });

  it("is made whole or not at all: not where one of its files would be a person's, for the agent", async () => {
    const folder = join(character(), "forms", "rig", "v1");
    symlinkSync(join(folder, "form.json"), join(root, REF.channel, "settings.yaml"));
    const before = readFileSync(join(character(), "character.yaml"), "utf-8");
    const as = (by: "agent" | "human") => askedThrough({ by, entry: "a test" }, () => atTheDoors(root, () => release()));
    await expect(as("agent")).rejects.toMatchObject({ code: "operator" });
    expect([existsSync(join(character(), "forms")), readFileSync(join(character(), "character.yaml"), "utf-8")]).toEqual([false, before]);
    await as("human");
    expect(readReleasedForm(folder)).toMatchObject({ medium: "rig-3d" });
  });

  it("is taken back whole when it may not be put on record", async () => {
    symlinkSync(join(character(), "character.yaml"), join(root, REF.channel, "settings.yaml"));
    await expect(askedThrough({ by: "agent", entry: "a test" }, () => atTheDoors(root, () => release()))).rejects.toMatchObject({ code: "operator" });
    expect(existsSync(join(character(), "forms"))).toBe(false);
  });
});
