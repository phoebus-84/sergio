"""A small rigged figure whose round head has a face painted on it, for the face's live tests:
two dark eyes, two thin brows, a smiling mouth, on skin, in its colour texture; a flat normal
map, as generated models carry one; a clip in which the head nods. Faces -y, so its glTF faces +z.

blender -b --factory-startup --python face-head.py -- <out.glb> <painted: 1 | 0> [low]

With `low`, the face is painted 8 cm lower on the head, as on a figure whose cap makes its head tall:
the mouth then sits in the lowest quarter of the head's front picture.

Where the features are, in metres on the front of the head (x right, z up), is in FEATURES:
a test compares what is found with it.
"""
import math
import sys

import bmesh
import bpy
import numpy as np

argv = sys.argv[sys.argv.index("--") + 1:]
OUT, PAINTED, LOW = argv[0], argv[1] == "1", "low" in argv[2:]
HEAD = (0.0, 1.55)  # centre of the head, x and z
RADIUS = 0.25
DOWN = 0.08 if LOW else 0.0
FEATURES = {"eyes": [(-0.085, 1.58 - DOWN), (0.085, 1.58 - DOWN)], "eye": 0.028, "brows": 1.65 - DOWN, "mouth": (0.0, 1.47 - DOWN), "mouthHalf": 0.045}
SKIN, INK, JACKET = (0.95, 0.76, 0.62), (0.12, 0.08, 0.06), (0.15, 0.2, 0.35)
SIZE = 512

bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene

# The skeleton: hips, spine, neck, head.
arm_data = bpy.data.armatures.new("Armature")
arm = bpy.data.objects.new("Armature", arm_data)
scene.collection.objects.link(arm)
bpy.context.view_layer.objects.active = arm
bpy.ops.object.mode_set(mode="EDIT")
bones = {}
for name, head, tail, parent in (
    ("Hips", (0, 0, 0.5), (0, 0, 0.9), None),
    ("Spine", (0, 0, 0.9), (0, 0, 1.2), "Hips"),
    ("Neck", (0, 0, 1.2), (0, 0, 1.3), "Spine"),
    ("Head", (0, 0, 1.3), (0, 0, 1.8), "Neck"),
):
    b = arm_data.edit_bones.new(name)
    b.head, b.tail = head, tail
    if parent:
        b.parent = bones[parent]
    bones[name] = b
bpy.ops.object.mode_set(mode="OBJECT")

# The body: a column for the trunk, a sphere for the head, one mesh.
bm = bmesh.new()
bmesh.ops.create_cone(bm, cap_ends=True, segments=24, radius1=0.18, radius2=0.14, depth=0.9, matrix=__import__("mathutils").Matrix.Translation((0, 0, 0.85)))
trunk = len(bm.verts)
bmesh.ops.create_uvsphere(bm, u_segments=64, v_segments=48, radius=RADIUS, matrix=__import__("mathutils").Matrix.Translation((HEAD[0], 0, HEAD[1])))
me = bpy.data.meshes.new("body")
bm.to_mesh(me)
bm.free()
skin = bpy.data.objects.new("body", me)
scene.collection.objects.link(skin)
# The head's texture is laid on it from the front, (x, z) to (u, v); the trunk takes the jacket's corner.
uv = me.uv_layers.new(name="UVMap")
for poly in me.polygons:
    for li in poly.loop_indices:
        v = me.vertices[me.loops[li].vertex_index]
        uv.data[li].uv = ((v.co.x + 0.3) / 0.6, (v.co.z - 1.25) / 0.6) if v.index >= trunk else (0.02, 0.02)
for poly in me.polygons:
    poly.use_smooth = True
spine, head = skin.vertex_groups.new(name="Spine"), skin.vertex_groups.new(name="Head")
spine.add([v.index for v in me.vertices if v.index < trunk], 1.0, "REPLACE")
head.add([v.index for v in me.vertices if v.index >= trunk], 1.0, "REPLACE")
skin.parent = arm
skin.modifiers.new("Armature", "ARMATURE").object = arm

# The colour: skin in the head's disc, the jacket outside it, and the face painted on the skin.
yy, xx = np.mgrid[0:SIZE, 0:SIZE] / SIZE + 0.5 / SIZE
X, Z = xx * 0.6 - 0.3, yy * 0.6 + 1.25  # the place on the front each texel shows
img = np.zeros((SIZE, SIZE, 4), np.float32)
img[..., 3] = 1
img[..., :3] = JACKET
inside = (X - HEAD[0]) ** 2 + (Z - HEAD[1]) ** 2 <= RADIUS ** 2 * 1.05
img[inside, :3] = SKIN
if PAINTED:
    for ex, ez in FEATURES["eyes"]:
        img[(X - ex) ** 2 + (Z - ez) ** 2 <= FEATURES["eye"] ** 2, :3] = INK
        brow = (np.abs(X - ex) <= 0.04) & (np.abs(Z - (FEATURES["brows"] + 0.01 * (1 - ((X - ex) / 0.04) ** 2))) <= 0.005)
        img[brow, :3] = INK
    mx, mz = FEATURES["mouth"]
    smile = (np.abs(X - mx) <= FEATURES["mouthHalf"]) & (np.abs(Z - (mz + 6 * (X - mx) ** 2)) <= 0.006)
    img[smile, :3] = INK
colour = bpy.data.images.new("colour", SIZE, SIZE, alpha=True)
colour.pixels.foreach_set(img.ravel())
colour.pack()
flat = bpy.data.images.new("normal", 16, 16, alpha=False)
# Its colour space first: changing it later makes Blender make the generated image again, black.
flat.colorspace_settings.name = "Non-Color"
flat.pixels.foreach_set(np.tile(np.array([0.5, 0.5, 1.0, 1.0], np.float32), 16 * 16))
flat.pack()

mat = bpy.data.materials.new("body")
mat.use_nodes = True
nt = mat.node_tree
bsdf = nt.nodes["Principled BSDF"]
tex = nt.nodes.new("ShaderNodeTexImage")
tex.image = colour
nt.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
ntex = nt.nodes.new("ShaderNodeTexImage")
ntex.image = flat
nmap = nt.nodes.new("ShaderNodeNormalMap")
nt.links.new(ntex.outputs["Color"], nmap.inputs["Color"])
nt.links.new(nmap.outputs["Normal"], bsdf.inputs["Normal"])
bsdf.inputs["Roughness"].default_value = 0.5
me.materials.append(mat)

# A clip: the head nods once in a second.
arm.animation_data_create()
action = bpy.data.actions.new("nod")
arm.animation_data.action = action
pose = arm.pose.bones["Head"]
pose.rotation_mode = "XYZ"
scene.render.fps = 24
for frame, angle in ((1, 0), (12, 12), (24, 0)):
    pose.rotation_euler = (math.radians(angle), 0, 0)
    pose.keyframe_insert("rotation_euler", frame=frame)
scene.frame_start, scene.frame_end = 1, 24

bpy.ops.export_scene.gltf(filepath=OUT, export_format="GLB", export_animations=True, export_skins=True)
print("FACE-HEAD", OUT, "painted" if PAINTED else "plain")
