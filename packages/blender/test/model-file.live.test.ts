// An FBX turned into a binary glTF, in Blender: run with BLENDER_LIVE=1.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { blenderExecutable } from "../src/index.js";
import { fbxToGlb } from "../src/model-file.js";

const live = { skip: process.env.BLENDER_LIVE !== "1", timeout: 300_000 };

// A body 1 m tall with a nose 0.3 m out in front, its front at +x as a generated model's is, and
// a painted texture packed into the FBX, as Tripo's quad meshes come.
const MAKE_FBX = `
import sys
import bpy
out = sys.argv[sys.argv.index("--") + 1]
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.mesh.primitive_cube_add(size=1, location=(0, 0, 0.5))
body = bpy.context.object
bpy.ops.mesh.primitive_cube_add(size=0.1, location=(0.55, 0, 0.8))
bpy.ops.object.select_all(action="SELECT")
bpy.context.view_layer.objects.active = body
bpy.ops.object.join()
image = bpy.data.images.new("skin", 8, 8)
image.pixels = [0.8, 0.3, 0.2, 1.0] * 64
image.filepath_raw = out.replace(".fbx", ".png")
image.file_format = "PNG"
image.save()
material = bpy.data.materials.new("skin")
material.use_nodes = True
texture = material.node_tree.nodes.new("ShaderNodeTexImage")
texture.image = image
material.node_tree.links.new(texture.outputs["Color"], material.node_tree.nodes["Principled BSDF"].inputs["Base Color"])
body.data.materials.append(material)
bpy.ops.export_scene.fbx(filepath=out, path_mode="COPY", embed_textures=True)
print("MADE-FBX")
`;

/** A binary glTF's JSON chunk. */
function gltfJson(bytes: Buffer): { images?: unknown[]; meshes?: unknown[]; accessors?: { min?: number[]; max?: number[] }[]; nodes?: { scale?: number[] }[] } {
  assert.equal(bytes.toString("latin1", 0, 4), "glTF");
  return JSON.parse(bytes.subarray(20, 20 + bytes.readUInt32LE(12)).toString("utf8"));
}

test("LIVE: an FBX becomes a binary glTF with its texture inside, facing where it faced, and nothing is left beside the FBX", live, async (t) => {
  const root = await mkdtemp(join(tmpdir(), "model-file-live-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const fbx = join(root, "source", "figure.fbx");
  await writeFile(join(root, "make.py"), MAKE_FBX);
  await mkdir(join(root, "source"));
  const made = spawnSync(blenderExecutable(), ["--background", "--factory-startup", "--python", join(root, "make.py"), "--", fbx], { encoding: "utf8" });
  assert.ok(made.stdout.includes("MADE-FBX"), made.stdout + made.stderr);
  await rm(join(root, "source", "figure.png"));

  const { glbPath } = await fbxToGlb({ fbxPath: fbx, outputDir: join(root, "glb") });
  const json = gltfJson(await readFile(glbPath));
  assert.equal(json.images?.length, 1, "the texture is inside");
  assert.equal(json.meshes?.length, 1);
  // The nose is still at +x, the front the FBX had: no turn was made (glTF's x is Blender's x).
  const box = json.accessors!.find((accessor) => accessor.min?.length === 3)!;
  assert.ok(box.max![0]! > 0.55 && box.min![0]! > -0.55, `x from ${box.min![0]} to ${box.max![0]}`);
  assert.ok(Math.abs(box.max![2]! + box.min![2]!) < 0.01, `z from ${box.min![2]} to ${box.max![2]}`);
  // The importer unpacks an FBX's textures beside it: it read a copy, so the FBX's folder holds the FBX alone.
  assert.deepEqual(await readdir(join(root, "source")), ["figure.fbx"]);
});

test("refuses what is not an FBX before Blender is started", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "model-file-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  await writeFile(join(root, "notes.fbx"), "not an fbx");
  await assert.rejects(fbxToGlb({ fbxPath: join(root, "notes.fbx"), outputDir: join(root, "out") }, { blenderPath: "/nonexistent/blender" }), /is not a binary FBX/);
  await assert.rejects(fbxToGlb({ fbxPath: join(root, "absent.fbx"), outputDir: join(root, "out") }, { blenderPath: "/nonexistent/blender" }), /Missing or empty file/);
});
