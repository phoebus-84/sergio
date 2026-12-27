// What pva_cast and pva_characters answer about a cast, byte for byte, with a
// role in every state there is. `fixtures/cast-answers.json` was recorded with
// the judgement and the reading of a cast in one function; they are apart
// since, for whoever reads the files in another way (@studio/cast judgeRole),
// and the tools' answers are the same. Recorded again only when an answer is
// meant to change: RECORD_CAST_ANSWERS=1.

import { afterAll, beforeAll, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { stringify } from "yaml";
import { registerCharacterTools } from "../src/character-tools.js";

const RECORDED = new URL("./fixtures/cast-answers.json", import.meta.url);
/** The tree of a folder with a rig.glb and an idle.glb beneath clips/, as put() below writes them. */
const TREE = "f42699e1bb374d2783b135df0e1966c2d3f02efc172a9ae1c826b7254f867344";
const previous = process.env.AVG_LIBRARY_ROOT;
let root: string;
const put = (path: string, content: unknown) => {
  mkdirSync(dirname(join(root, path)), { recursive: true });
  writeFileSync(join(root, path), typeof content === "string" ? content : stringify(content));
};
const character = (id: string, forms: unknown[], more: object = {}) => put(`jokes/characters/${id}/character.yaml`, { apiVersion: "studio.video/v1alpha1", kind: "Character", id, name: id.toUpperCase(), voice: { profile: `${id}-voice` }, forms, ...more });
const release = (id: string, tree: string) => ({ id, path: `forms/rig/${id}`, entry: "rig.glb", tree: { sha256: tree, files: 2, bytes: 8 }, createdAt: "2026-01-10T10:00:00.000Z" });
const files = (id: string, version: string, rig = "rig.") => {
  put(`jokes/characters/${id}/forms/rig/${version}/rig.glb`, rig);
  put(`jokes/characters/${id}/forms/rig/${version}/clips/idle.glb`, "idle");
};

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "cast-answers-"));
  process.env.AVG_LIBRARY_ROOT = root;
  mkdirSync(join(root, "jokes/series/sketches/episodes"), { recursive: true });
  const { hashTree } = await import("@studio/cast");
  files("ready", "v1");
  const tree = hashTree(join(root, "jokes/characters/ready/forms/rig/v1")).sha256;
  expect(tree).toBe(TREE);
  const rig = (releases: unknown[], more: object = {}) => ({ id: "rig", medium: "rig-3d", can: { actions: ["idle"], gaze: true }, releases, ...more });
  character("ready", [rig([release("v1", tree)])]);
  files("behind", "v1");
  files("behind", "v2");
  character("behind", [rig([release("v1", tree), release("v2", tree)], { current: "v2" })]);
  files("changed", "v1", "RIG.");
  character("changed", [rig([release("v1", tree)])]);
  character("missing", [rig([release("v1", tree)])]);
  character("rewritten", [rig([release("v1", "0".repeat(64))])]);
  character("dropped", [rig([release("v2", tree)])]);
  character("paper", []);
  character("unmade", [rig([])]);
  character("several", [rig([release("v1", tree)]), { id: "face", medium: "images" }]);
  character("formless", [{ id: "face", medium: "images" }]);
  put("jokes/characters/damaged/character.yaml", "id: [\n");
  const pinned = { form: "rig", release: "v1", treeSha256: tree };
  const names = ["ready", "behind", "changed", "missing", "rewritten", "dropped", "formless", "damaged", "nobody"];
  put("jokes/series/sketches/cast.yaml", {
    apiVersion: "studio.video/v1alpha1", kind: "Cast",
    roles: [
      ...names.map((id) => ({ role: `the-${id}`, character: id, ...pinned })),
      { role: "elsewhere", character: "jokes/ready", ...pinned, name: "Elsewhere", standing: "guest", voice: "own", note: "from its path" }, { role: "nowhere", character: "none/ready", ...pinned },
      { role: "on-paper", character: "paper" }, { role: "unmade", character: "unmade", form: "rig" }, { role: "unpinned", character: "ready", form: "rig" }, { role: "undecided", character: "several" },
    ],
  });
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  if (previous === undefined) delete process.env.AVG_LIBRARY_ROOT;
  else process.env.AVG_LIBRARY_ROOT = previous;
});

it("a cast with a role in every state is answered as it was, its files read or not", async () => {
  const registered = new Map<string, any>();
  registerCharacterTools({ registerTool: (tool: { name: string }) => registered.set(tool.name, tool) } as never);
  const at = { channel: "jokes", series: "sketches" };
  const answers: Record<string, string> = {};
  for (const [name, tool, params] of [
    ["the cast", "pva_cast", at], ["the cast, its files read", "pva_cast", { ...at, verify: true }],
    ["the cast, asked what it can do", "pva_cast", { ...at, asks: [{ role: "the-ready", actions: ["idle", "run"], gaze: true }, { role: "the-missing", actions: ["idle"] }, { role: "absent" }] }],
    ["a character whose files changed", "pva_characters", { owner: "jokes", id: "changed" }],
  ] as const) answers[name] = JSON.stringify(await registered.get(tool).execute("call", params)).replaceAll(root, "<library>");
  if (process.env.RECORD_CAST_ANSWERS) writeFileSync(RECORDED, `${JSON.stringify(answers, null, 2)}\n`);
  expect(answers).toEqual(JSON.parse(readFileSync(RECORDED, "utf-8")));
  const states = JSON.parse(answers["the cast, its files read"]!).details.roles.map(({ state }: { state: string }) => state);
  expect(new Set(states)).toEqual(new Set(["ready", "behind", "on-paper", "unpinned", "broken"]));
});
