import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { blenderExecutable } from "../src/index.js";

const live = { skip: process.env.BLENDER_LIVE !== "1", timeout: 120_000 };

// python/body.py is imported by the scripts Blender runs. This runs a few lines of it there.
const SCRIPT = `
import json, sys
from pathlib import Path
sys.path.insert(0, sys.argv[sys.argv.index("--") + 1])
import bpy, mathutils
import body
bpy.ops.wm.read_factory_settings(use_empty=True)
data = bpy.data.armatures.new("skeleton")
arm = bpy.data.objects.new("skeleton", data)
bpy.context.scene.collection.objects.link(arm)
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode="EDIT")
for name in ("below", "above"):
    bone = data.edit_bones.new(name)
    bone.head, bone.tail = (0, 0, 0), (0, 0, 1)
bpy.ops.object.mode_set(mode="OBJECT")
turn = mathutils.Quaternion((0, 0, 1), 0.6)
action = bpy.data.actions.new("clip")
arm.animation_data_create().action = action
for name, sign in (("below", -1), ("above", 1)):
    bone = arm.pose.bones[name]
    for frame, angle in ((1, 0.2), (10, 0.6), (20, 0.4)):
        bone.rotation_quaternion = mathutils.Quaternion((0, 0, 1), angle) * sign
        bone.keyframe_insert("rotation_quaternion", frame=frame)
before = {}
for frame in (1, 5, 10, 15, 20):
    bpy.context.scene.frame_set(frame)
    before[frame] = {b.name: [round(v, 6) for v in b.matrix.to_quaternion()] for b in arm.pose.bones}
turned = body.shortest(action)
after, w = {}, {}
for frame in (1, 5, 10, 15, 20):
    bpy.context.scene.frame_set(frame)
    after[frame] = {b.name: [round(v, 6) for v in b.matrix.to_quaternion()] for b in arm.pose.bones}
    w[frame] = {b.name: round(b.rotation_quaternion.w, 6) for b in arm.pose.bones}
Path(sys.argv[-1]).write_text(json.dumps({"turned": turned, "same": before == after, "w": w}))
`;

test("LIVE: a clip whose turns are written below w 0 is turned over: the same pose, and blends take the short way", live, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "body-live-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const script = join(root, "check.py"), out = join(root, "out.json");
  await writeFile(script, SCRIPT);
  const python = fileURLToPath(new URL("../python", import.meta.url));
  const run = spawnSync(blenderExecutable(), ["--background", "--factory-startup", "--python-exit-code", "1", "--python", script, "--", python, out], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const found = JSON.parse(await readFile(out, "utf8"));
  // One bone's turns were all written as -q: they are now q. The other's were left alone. Neither pose moved.
  assert.equal(found.turned, 1);
  assert.equal(found.same, true);
  for (const frame of Object.keys(found.w)) {
    assert.ok(found.w[frame].below > 0, `below at ${frame}: ${found.w[frame].below}`);
    assert.ok(found.w[frame].above > 0, `above at ${frame}: ${found.w[frame].above}`);
  }
});

// Clips laid one after another on a body of two bones, at 12 frames a second: "arm" stands turned
// 0.2 when it plays nothing, "leg" stands at rest. Clip "one" turns both 0.6, clip "other" 0.3; a
// clip lasts a second. Says how far each bone is turned at each moment asked for.
const LAY_SCRIPT = `
import json, math, sys
from pathlib import Path
sys.path.insert(0, sys.argv[sys.argv.index("--") + 1])
import bpy, mathutils
import body
bpy.ops.wm.read_factory_settings(use_empty=True)
UP = (0, 0, 1)

def figure():
    data = bpy.data.armatures.new("skeleton")
    arm = bpy.data.objects.new("skeleton", data)
    bpy.context.scene.collection.objects.link(arm)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="EDIT")
    for name in ("arm", "leg"):
        bone = data.edit_bones.new(name)
        bone.head, bone.tail = (0, 0, 0), (0, 0, 1)
    bpy.ops.object.mode_set(mode="OBJECT")
    return arm

def clip(arm, name, angle):
    action = bpy.data.actions.new(name)
    arm.animation_data_create().action = action
    for bone in arm.pose.bones:
        bone.rotation_quaternion = mathutils.Quaternion(UP, angle)
        for frame in (1, 13):
            bone.keyframe_insert("rotation_quaternion", frame=frame)
    arm.animation_data.action = None
    body.rest(arm)
    return {"action": action, "first": 1, "last": 13, "seconds": 1.0}

def angles(arm, at):
    bpy.context.scene.frame_set(1 + round(at * 12))
    return {b.name: round(2 * math.atan2(b.matrix_basis.to_quaternion().z, b.matrix_basis.to_quaternion().w), 3) for b in arm.pose.bones}

found = {}
for case, times in (("two then a wait", (0.5, 1.05, 1.5, 3.0, 3.9)), ("one then a wait", (0.5, 1.5, 3.0)), ("two to the end", (0.5, 1.5, 3.9))):
    arm = figure()
    one, other = clip(arm, f"one.{case}", 0.6), clip(arm, f"other.{case}", 0.3)
    laid = {
        "two then a wait": [{**one, "start": 0.0, "lasts": 1.0}, {**other, "start": 1.0, "lasts": 1.0}],
        "one then a wait": [{**one, "start": 0.0, "lasts": 1.0}],
        "two to the end": [{**one, "start": 0.0, "lasts": 1.0}, {**other, "start": 1.0, "lasts": 3.0}],
    }[case]
    body.lay(arm, laid, [("arm", "QUATERNION", mathutils.Quaternion(UP, 0.2))], fps=12, first_frame=1, seconds=4.0, blend_seconds=0.25, name=case)
    found[case] = {str(at): angles(arm, at) for at in times}
    bpy.data.objects.remove(arm)
Path(sys.argv[-1]).write_text(json.dumps(found))
`;

test("LIVE: a body that plays clips one after another stands as it stands once the last has let go, and each comes in over the pose the one before left", live, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "body-lay-live-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const script = join(root, "lay.py"), out = join(root, "out.json");
  await writeFile(script, LAY_SCRIPT);
  const python = fileURLToPath(new URL("../python", import.meta.url));
  const run = spawnSync(blenderExecutable(), ["--background", "--factory-startup", "--python-exit-code", "1", "--python", script, "--", python, out], { encoding: "utf8" });
  assert.equal(run.status, 0, run.stdout + run.stderr);
  const found = JSON.parse(await readFile(out, "utf8"));
  const playing = (angle: number) => ({ arm: angle, leg: angle });
  const standing = { arm: 0.2, leg: 0 };
  // Two clips in a row, then nothing: once the second has let go, nothing of the first shows (#171).
  const two = found["two then a wait"];
  assert.deepEqual([two["0.5"], two["1.5"], two["3.0"], two["3.9"]], [playing(0.6), playing(0.3), standing, standing]);
  // The second comes in over where the first left the body, not out of standing.
  assert.ok(two["1.05"].leg > 0.3 && two["1.05"].leg < 0.6, `coming in: ${JSON.stringify(two["1.05"])}`);
  // One clip, then nothing: it gives way to standing.
  const one = found["one then a wait"];
  assert.deepEqual([one["0.5"], one["1.5"], one["3.0"]], [playing(0.6), standing, standing]);
  // A clip that lasts to the end of the shot stays to the end.
  const end = found["two to the end"];
  assert.deepEqual([end["0.5"], end["1.5"], end["3.9"]], [playing(0.6), playing(0.3), playing(0.3)]);
});
