"""A drawn face on a rigged head: found once, then put on the head in every shot.

Imported by the scripts that run inside Blender (face-make.py, rig-shot.py,
stage-shot.py).

- make: from a front render of the head's own colours, where its painted eyes,
  brows and mouth are (or, on a head with nothing painted, where a toy's face
  would have them, or where the caller says); the skin about them; a plane the
  layer is projected from, kept in the mesh's own space so that it holds however
  the body is placed; written as face.json with two images.
- apply: the `face` UV map from that plane on what the front of the head sees;
  the mouth's sculpted groove brought flat; the layer and the inside of the
  mouth as image sequences mixed over the model's own colour; its normal map
  given way under the layer, and the inside of the mouth made matte.
- write_frames: a FaceFrame a video frame, drawn by face_draw into those sequences.
"""
import json
import math
from pathlib import Path

import bmesh
import bpy
import mathutils
import numpy as np
from mathutils.bvhtree import BVHTree

import body
import face_draw

FORMAT = "face-layer/1"
R = 256  # the front render the face is found in
LUM = np.array([0.299, 0.587, 0.114])
FRONT, UP, RIGHT = mathutils.Vector((0, -1, 0)), mathutils.Vector((0, 0, 1)), mathutils.Vector((1, 0, 0))
# A toy's face, for a head with nothing painted on it: the eyes' height from the chin and the
# mouth's, as shares of the head's height; the eyes' distance and size as shares of its width.
PROPORTIONS = {"eyes": 0.45, "mouth": 0.22, "apart": 0.36, "eye": 0.082}
# The ring of skin about a feature its relief is fitted to, in radii of the feature.
RING = (1.35, 2.3)


# -- small tools ---------------------------------------------------------------
def components(mask):
    """Connected areas of a boolean picture: a label picture and, for each, its size and box."""
    rows, cols = mask.shape
    lab = np.zeros(mask.shape, int)
    found = []
    for r0, c0 in zip(*np.nonzero(mask)):
        if lab[r0, c0]:
            continue
        n = len(found) + 1
        stack, pts = [(r0, c0)], []
        lab[r0, c0] = n
        while stack:
            r, c = stack.pop()
            pts.append((r, c))
            for dr, dc in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                a, b = r + dr, c + dc
                if 0 <= a < rows and 0 <= b < cols and mask[a, b] and not lab[a, b]:
                    lab[a, b] = n
                    stack.append((a, b))
        p = np.array(pts)
        found.append({"n": len(p), "row": float(p[:, 0].mean()), "col": float(p[:, 1].mean()), "w": int(np.ptp(p[:, 1]) + 1), "h": int(np.ptp(p[:, 0]) + 1), "label": n})
    return lab, found


def blur(a, k):
    """A box blur of k pixels each way, twice: near enough a soft edge."""
    for _ in range(2):
        pad = np.pad(a, ((k, k), (k, k)) + ((0, 0),) * (a.ndim - 2), mode="edge")
        c = np.cumsum(np.cumsum(pad, 0), 1)
        c = np.pad(c, ((1, 0), (1, 0)) + ((0, 0),) * (a.ndim - 2))
        a = (c[2 * k + 1:, 2 * k + 1:] - c[:-2 * k - 1, 2 * k + 1:] - c[2 * k + 1:, :-2 * k - 1] + c[:-2 * k - 1, :-2 * k - 1]) / (2 * k + 1) ** 2
    return a


def grow(mask, k):
    out = mask.copy()
    for dr in range(-k, k + 1):
        for dc in range(-k, k + 1):
            out = np.maximum(out, np.roll(np.roll(mask, dr, 0), dc, 1))
    return out


def read_png(path):
    image = bpy.data.images.load(str(path))
    data = np.empty(image.size[0] * image.size[1] * 4, dtype=np.float32)
    image.pixels.foreach_get(data)
    shaped = data.reshape(image.size[1], image.size[0], 4)
    bpy.data.images.remove(image)
    return shaped


class PngWriter:
    """Writes arrays of one size as PNG files through one image datablock."""

    def __init__(self, name, size, non_color=False):
        self.image = bpy.data.images.new(name, size, size, alpha=True)
        if non_color:
            self.image.colorspace_settings.name = "Non-Color"

    def write(self, path, rgba):
        self.image.pixels.foreach_set(np.ascontiguousarray(rgba, dtype=np.float32).ravel())
        self.image.filepath_raw = str(path)
        self.image.file_format = "PNG"
        self.image.save()


def turned_from(camera, arm, bone, skin, front_local):
    """How far a face is turned from the camera about the vertical, in degrees: 0 facing it, 90 in profile, 180 away.
    `bone` is the head's pose bone as it is posed now; `front_local` the face's front in the skin's own space."""
    to_world = arm.matrix_world.to_3x3()
    deform = to_world @ (bone.matrix.to_3x3() @ bone.bone.matrix_local.to_3x3().inverted()) @ to_world.inverted()
    front = deform @ (skin.matrix_world.to_3x3() @ mathutils.Vector(front_local))
    way = camera.matrix_world.translation - arm.matrix_world @ bone.head
    a, b = mathutils.Vector((front.x, front.y)), mathutils.Vector((way.x, way.y))
    return 0.0 if a.length < 1e-9 or b.length < 1e-9 else math.degrees(a.angle(b))


# -- the body ---------------------------------------------------------------------
def skin_of(objects, notes, hide=True):
    """The skinned mesh of a rig; with `hide`, meshes with no weights (the importer's bone shapes) are left out of the picture."""
    meshes = [o for o in objects if o.type == "MESH"]
    weighted = [o for o in meshes if o.vertex_groups]
    if not weighted:
        raise RuntimeError("the rig has no skinned mesh: no head to draw a face on")
    skin = max(weighted, key=lambda o: len(o.data.vertices))
    # The glTF importer draws bones with a mesh of its own (an "Icosphere"): it is not in the rig's file.
    shapes = {pb.custom_shape for a in objects if a.type == "ARMATURE" for pb in a.pose.bones if pb.custom_shape}
    for o in meshes if hide else []:
        if o is not skin and not o.vertex_groups:
            o.hide_render = o.hide_viewport = True
            if o not in shapes:
                notes.append(f"the rig's file holds a mesh '{o.name}' with no weights ({len(o.data.vertices)} vertices): left out")
    return skin


def head_of(arm, skin):
    """The head's bone, and the vertices that follow it (with its end and front), as indices."""
    corners = [skin.matrix_world @ mathutils.Vector(c) for c in skin.bound_box]
    low = mathutils.Vector([min(c[i] for c in corners) for i in range(3)])
    high = mathutils.Vector([max(c[i] for c in corners) for i in range(3)])
    roles = body.read_roles(arm, RIGHT, low, high)
    bone = roles.get("head")
    if bone is None:
        bone = next((b for b in arm.pose.bones if b.name.lower() in ("head", "head_jnt", "mixamorig:head")), None)
    if bone is None:
        raise RuntimeError("no head bone found in the rig: no head to draw a face on")
    names = [b.name for b in [bone.bone] + list(bone.bone.children_recursive)]
    groups = {skin.vertex_groups[n].index for n in names if n in skin.vertex_groups}
    me = skin.data
    ids = [v.index for v in me.vertices if sum(g.weight for g in v.groups if g.group in groups) > 0.5]
    if len(ids) < 50:
        raise RuntimeError(f"only {len(ids)} vertices follow the head bone '{bone.name}': no head to draw a face on")
    return bone, names, ids


# -- finding the face ---------------------------------------------------------------
def _front_render(scene, skin, centre, size, path):
    """The head's own colours, flat, seen square from the front, as an R × R picture."""
    saved = []
    for slot in skin.material_slots:
        nt = slot.material.node_tree if slot.material and slot.material.use_nodes else None
        if nt is None:
            continue
        out = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL"), None)
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if out is None or bsdf is None or not out.inputs["Surface"].links:
            continue
        colour = _base_colour(nt, bsdf)
        em = nt.nodes.new("ShaderNodeEmission")
        nt.links.new(colour, em.inputs[0])
        saved.append((nt, out, out.inputs["Surface"].links[0].from_socket, em))
        nt.links.new(em.outputs[0], out.inputs["Surface"])
    render = scene.render
    keep = (render.engine, render.resolution_x, render.resolution_y, render.film_transparent, scene.view_settings.view_transform, scene.camera, render.filepath)
    camera = bpy.data.objects.new("face.camera", bpy.data.cameras.new("face.camera"))
    scene.collection.objects.link(camera)
    camera.data.type, camera.data.ortho_scale = "ORTHO", size
    camera.data.clip_start, camera.data.clip_end = 0.001, size * 50
    camera.location = centre + FRONT * size * 4
    camera.rotation_euler = (-FRONT).to_track_quat("-Z", "Y").to_euler()
    render.engine = "BLENDER_EEVEE" if bpy.app.version >= (5, 0, 0) else "BLENDER_EEVEE_NEXT"
    render.resolution_x = render.resolution_y = R
    render.film_transparent = True
    scene.view_settings.view_transform = "Standard"
    scene.camera = camera
    render.filepath = str(path)
    bpy.ops.render.render(write_still=True)
    render.engine, render.resolution_x, render.resolution_y, render.film_transparent, scene.view_settings.view_transform, scene.camera, render.filepath = keep
    bpy.data.objects.remove(camera)
    for nt, out, surface, em in saved:
        nt.links.new(surface, out.inputs["Surface"])
        nt.nodes.remove(em)
    return read_png(path)


def _base_colour(nt, bsdf):
    """The socket the model's own colour comes from: its texture, or a colour node holding its value."""
    socket = bsdf.inputs["Base Color"]
    if socket.links:
        return socket.links[0].from_socket
    rgb = nt.nodes.new("ShaderNodeRGB")
    rgb.outputs[0].default_value = socket.default_value
    return rgb.outputs[0]


def make(scene, arm, skin, out_dir, landmarks=None, layer=1024, notes=None):
    """Find the face on a rig at rest (stood as it will be filmed, facing -y) and write its layer."""
    notes = [] if notes is None else notes
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    bone, names, ids = head_of(arm, skin)
    me, mw = skin.data, skin.matrix_world
    hv = np.array([tuple(mw @ me.vertices[i].co) for i in ids])
    hmin, hmax = mathutils.Vector(hv.min(0)), mathutils.Vector(hv.max(0))
    hc = (hmin + hmax) / 2
    head_h, head_w = hmax.z - hmin.z, hmax.x - hmin.x
    size = max(head_w, head_h) * 1.05
    px = _front_render(scene, skin, hc, size, out_dir / "landmark.png")  # row 0 is the bottom
    lum = px[..., :3] @ LUM
    solid = px[..., 3] > 0.5

    def to_world(col, row):
        return mathutils.Vector((hc.x - size / 2 + (col + 0.5) / R * size, hc.y, hc.z - size / 2 + (row + 0.5) / R * size))

    def to_px(z_share_from_chin, x):
        return (hmin.z + z_share_from_chin * head_h - (hc.z - size / 2)) / size * R, (x - (hc.x - size / 2)) / size * R

    # The skin: the median of the light pixels in the lower middle of the head.
    zone = px[int(R * 0.15):int(R * 0.6), int(R * 0.3):int(R * 0.7), :3].reshape(-1, 3)
    zl = zone @ LUM
    skin_rgb = np.median(zone[zl > np.percentile(zl, 40)], axis=0) if len(zone) else np.array([0.8, 0.6, 0.5])
    sl = float(skin_rgb @ LUM)
    dark = (lum < 0.5 * sl) & solid
    centre_zone = np.zeros_like(dark)
    centre_zone[int(R * 0.25):int(R * 0.66), int(R * 0.22):int(R * 0.78)] = True
    lab, blobs = components(dark & centre_zone)

    eyes, painted_mouth, found = None, None, "painted"
    if landmarks and landmarks.get("eyes"):
        # Given as shares of the front picture, from its top left.
        (x0, y0), (x1, y1) = sorted(landmarks["eyes"])
        d = abs(x1 - x0) * R
        eyes = [{"col": x * R, "row": (1 - y) * R, "w": d * 0.23, "h": d * 0.23, "label": -1} for x, y in ((x0, y0), (x1, y1))]
        found = "given"
    else:
        cand = [k for k in blobs if k["n"] >= 6 and 0.6 <= k["h"] / k["w"] <= 1.8 and k["n"] < 0.01 * R * R and k["n"] >= 0.5 * k["w"] * k["h"]]
        best = None
        for i in range(len(cand)):
            for j in range(i + 1, len(cand)):
                a, b = cand[i], cand[j]
                if abs(a["row"] - b["row"]) < R * 0.04 and abs(a["col"] - b["col"]) > R * 0.08:
                    s = a["n"] + b["n"] - 3 * abs(a["n"] - b["n"])
                    if best is None or s > best[0]:
                        best = (s, a, b)
        if best is not None:
            eyes = sorted([best[1], best[2]], key=lambda k: k["col"])
    if eyes is None:
        # Nothing painted to follow: a toy's proportions, said so, to be looked at on the sheet.
        found = "proportions"
        row, _ = to_px(PROPORTIONS["eyes"], hc.x)
        d = PROPORTIONS["apart"] * head_w / size * R
        e = PROPORTIONS["eye"] * head_w / size * R
        eyes = [{"col": R / 2 + side * d / 2, "row": row, "w": e, "h": e, "label": -1} for side in (-1, 1)]
        notes.append("no painted eyes were found: the face is placed by a toy's proportions; look at the sheet, and give `landmarks` if it is wrong")
    eye_row = (eyes[0]["row"] + eyes[1]["row"]) / 2
    eye_d = abs(eyes[0]["col"] - eyes[1]["col"])
    mid_col = (eyes[0]["col"] + eyes[1]["col"]) / 2
    if landmarks and landmarks.get("mouth"):
        x, y = landmarks["mouth"]
        painted_mouth = {"col": x * R, "row": (1 - y) * R, "w": eye_d * 0.5, "h": 3, "label": -1}
    elif found == "painted":
        # Under the eyes, wherever the face sits in the picture (a cap makes a head tall and its face low):
        # the widest dark stroke no wider than the eyes are apart, which leaves out a collar.
        zone = np.zeros_like(dark)
        zone[max(0, int(eye_row - eye_d)):max(0, int(eye_row - eye_d * 0.25)), max(0, int(mid_col - eye_d * 0.5)):int(mid_col + eye_d * 0.5) + 1] = True
        mlab, mblobs = components(dark & zone)
        below = [k for k in mblobs if k["n"] >= 4 and k["w"] <= eye_d * 0.8 and k["h"] <= k["w"]]
        if below:
            k = max(below, key=lambda k: k["w"])
            painted_mouth = {**k, "mask": mlab == k["label"]}
    if painted_mouth is None:
        # Painted toys measured have the mouth 0.4 of the eyes' distance under them.
        row, _ = to_px(PROPORTIONS["mouth"], hc.x)
        painted_mouth = {"col": mid_col, "row": row if found == "proportions" else eye_row - eye_d * 0.45, "w": eye_d * 0.5, "h": 3, "label": -1}
        notes.append("no painted mouth was found: the mouth is placed below the eyes")

    # The painted brows: in a band above each eye, the widest thin dark stroke. They are as dark as the
    # hair and often touch the fringe, so the skin's mask takes them for hair: they are found on their own.
    brows = [None, None]
    if found == "painted":
        for side, e in enumerate(eyes):
            band_mask = np.zeros_like(dark)
            band_mask[int(e["row"] + e["h"] * 0.6):int(e["row"] + e["h"] * 2.6), int(e["col"] - e["w"] * 1.3):int(e["col"] + e["w"] * 1.3)] = True
            blab, bblobs = components((lum < 0.6 * sl) & solid & band_mask)
            thin = [k for k in bblobs if k["n"] >= 4 and k["h"] <= 0.5 * k["w"] and k["h"] <= 0.6 * e["h"] and 0.8 * e["w"] <= k["w"] <= 2.2 * e["w"]]
            if thin:
                k = min(thin, key=lambda k: abs(k["col"] - e["col"]))
                brows[side] = {**k, "mask": blab == k["label"], "mirrored": False}
        for side in (0, 1):
            other = brows[1 - side]
            if brows[side] is None and other is not None and not other["mirrored"]:
                # A face is near enough symmetric: the brow found on one side, mirrored about the middle.
                mask = np.roll(other["mask"][:, ::-1], int(round(2 * mid_col - (R - 1))), axis=1)
                brows[side] = {**other, "col": 2 * mid_col - other["col"], "mask": mask, "mirrored": True}
    browzone = np.zeros((R, R), np.float32)
    for b in brows:
        if b is not None:
            browzone[b["mask"]] = 1
    browzone = grow(browzone, 2)

    # The face's skin, with the painted features as holes filled: what the layer may cover.
    skinpx = (np.linalg.norm(px[..., :3] - skin_rgb, axis=2) < 0.12) & solid
    outside = np.zeros_like(skinpx)
    stack = [(r, c) for r in range(R) for c in (0, R - 1)] + [(r, c) for c in range(R) for r in (0, R - 1)]
    stack = [p for p in stack if not skinpx[p]]
    for p in stack:
        outside[p] = True
    while stack:
        r, c = stack.pop()
        for dr, dc in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            a, b = r + dr, c + dc
            if 0 <= a < R and 0 <= b < R and not outside[a, b] and not skinpx[a, b]:
                outside[a, b] = True
                stack.append((a, b))
    facemask = (~outside).astype(np.float32)
    weight = blur(skinpx.astype(np.float32), 6)
    local_skin = blur(px[..., :3] * skinpx[..., None], 6) / np.maximum(weight[..., None], 1e-4)
    local_skin = np.where(weight[..., None] > 1e-3, local_skin, skin_rgb)
    painted = np.zeros((R, R), np.float32)
    for k in [eyes[0], eyes[1], painted_mouth]:
        if "mask" in k:
            painted[k["mask"]] = 1
        elif k["label"] > 0:
            painted[lab == k["label"]] = 1
    painted = np.maximum(painted, browzone)
    allowed = np.maximum(facemask, np.clip(blur(browzone, 2) * 4, 0, 1))
    cover = np.clip(blur(painted, 3) * 4, 0, 1) * allowed
    spill = float(((allowed > 0.5) & ~skinpx & (grow(painted, 3) < 0.5)).sum() / max((allowed > 0.5).sum(), 1))

    # The plane the layer is projected from: centred between the eyes and the mouth, 2.6 eye distances wide.
    L, Rr = to_world(eyes[0]["col"], eyes[0]["row"]), to_world(eyes[1]["col"], eyes[1]["row"])
    M = to_world(painted_mouth["col"], painted_mouth["row"])
    fc = (L + Rr) / 2
    fc.z = (fc.z + M.z) / 2
    span = (Rr - L).length * 2.6

    # In the mesh's own space, so that it holds wherever the body is put: u = (p - c)·ru + 0.5.
    m3 = mw.to_3x3()
    inverse = mw.inverted()
    centre_l = inverse @ fc
    ru = (m3.transposed() @ RIGHT) / span
    rv = (m3.transposed() @ UP) / span
    front_l = (m3.inverted() @ FRONT).normalized()

    # The layer's pixels, and where each is in the front picture.
    N = int(layer)
    yy, xx = np.mgrid[0:N, 0:N].astype(np.float32) / N + 0.5 / N
    lcol = np.clip(((fc.x + (xx - 0.5) * span) - (hc.x - size / 2)) / size * R, 0, R - 1).astype(int)
    lrow = np.clip(((fc.z + (yy - 0.5) * span) - (hc.z - size / 2)) / size * R, 0, R - 1).astype(int)
    base = np.dstack([local_skin[lrow, lcol], cover[lrow, lcol]])
    masks = np.dstack([blur(allowed, 1)[lrow, lcol], skinpx[lrow, lcol].astype(np.float32), np.zeros((N, N)), np.ones((N, N))])
    PngWriter("face.base", N).write(out_dir / "base.png", base)
    PngWriter("face.masks", N, non_color=True).write(out_dir / "masks.png", masks)

    def uv(w):
        return [round((w.x - fc.x) / span + 0.5, 5), round((w.z - fc.z) / span + 0.5, 5)]

    def colour(mask, fallback, shade):
        sel = px[..., :3][(mask > 0.5) & (lum < 0.6 * sl)]
        rgb = np.median(sel, axis=0) * shade if len(sel) >= 4 else np.array(fallback)
        return [round(float(x), 4) for x in rgb]

    ink = [0.10, 0.06, 0.05]
    eye_mask = np.zeros((R, R), bool)
    for e in eyes:
        if e["label"] > 0:
            eye_mask |= lab == e["label"]
    brow_mask = np.zeros((R, R), bool)
    for b in brows:
        if b is not None:
            brow_mask |= b["mask"]
    to_layer = size / R / span
    face = {
        "format": FORMAT,
        "found": found,
        "head": {"bone": bone.name, "bones": names},
        "projection": {
            "centre": [round(x, 6) for x in centre_l], "ru": [round(x, 6) for x in ru], "rv": [round(x, 6) for x in rv],
            "front": [round(x, 6) for x in front_l], "span": round(span, 6),
        },
        # A bead as big as the painted eye and a little more, so that it covers its bump.
        "eyes": [{"u": uv(w)[0], "v": uv(w)[1], "rx": round(e["w"] * to_layer * 0.5 * 1.12, 5), "ry": round(e["h"] * to_layer * 0.5 * 1.12, 5)} for e, w in ((eyes[0], L), (eyes[1], Rr))],
        "brows": [None if b is None else {
            "u": uv(to_world(b["col"], b["row"]))[0], "v": uv(to_world(b["col"], b["row"]))[1],
            "half": round(b["w"] * to_layer * 0.5, 5), "thick": round(max(b["h"] * to_layer * 0.5, 2.0 / N), 5), "mirrored": b["mirrored"],
        } for b in brows],
        "mouth": {"u": uv(M)[0], "v": uv(M)[1], "halfWidth": round(max(painted_mouth["w"] * to_layer * 0.5 * 1.25, eye_d * to_layer * 0.24), 5)},
        # Inks: the eyes were painted dark and glossy, drawn a shade darker; a drawn line has no groove to shade it.
        "inks": {
            "eyes": colour(eye_mask, ink, 0.6) if eye_mask.any() else ink,
            "brows": colour(brow_mask, ink, 1.0) if brow_mask.any() else ink,
            "mouth": colour(painted_mouth["mask"], ink, 0.7) if "mask" in painted_mouth else ink,
        },
        "skin": [round(float(x), 4) for x in skin_rgb],
        "layer": N,
        # The mouth's groove is brought flat; the eyes keep their bumps, which give the drawn beads their roundness.
        "relief": {"normalMap": "fade", "flatten": [] if found != "painted" else [{
            "name": "mouth", "u": uv(M)[0], "v": uv(M)[1],
            "a": round(painted_mouth["w"] * to_layer * 0.5 * 1.5, 5),
            "b": round(max(painted_mouth["w"] * to_layer * 0.25, painted_mouth["h"] * to_layer * 2), 5),
        }]},
        "measured": {
            "eyeDistanceOverHeadWidth": round(eye_d / R * size / head_w, 3),
            "eyeHeightDifferenceOverHeadHeight": round(abs(eyes[0]["row"] - eyes[1]["row"]) / R * size / head_h, 4),
            "spill": round(spill, 4),
            "brows": {"found": sum(b is not None for b in brows), "mirrored": sum(bool(b and b["mirrored"]) for b in brows)},
        },
        "files": {"base": "base.png", "masks": "masks.png", "landmark": "landmark.png"},
        # How the layer's (u, v) lie on landmark.png: x = fc.x + (u - 0.5) · span, column = (x - left) / size · R.
        "frontPicture": {"size": round(size, 6), "left": round(hc.x - size / 2, 6), "bottom": round(hc.z - size / 2, 6), "fc": [round(fc.x, 6), round(fc.z, 6)], "span": round(span, 6), "pixels": R},
        "notes": notes,
    }
    (out_dir / "face.json").write_text(json.dumps(face, indent=1))
    return face


# -- putting it on ----------------------------------------------------------------
def load(face_dir):
    """A face written by make, from its directory: its record, and its drawing."""
    face_dir = Path(face_dir)
    return load_files(face_dir / "face.json", face_dir / "base.png", face_dir / "masks.png")


def load_files(face_json, base, masks):
    """A face from its three files, wherever each was put: its record, and its drawing."""
    face = json.loads(Path(face_json).read_text())
    if face.get("format") != FORMAT:
        raise RuntimeError(f"{face_json} is not a face layer ({FORMAT})")
    return face, face_draw.Drawing(face, read_png(base), read_png(masks))


def _uv(face, skin):
    """The `face` UV map, from the plane in the mesh's own space, on what the front of the head sees."""
    p = face["projection"]
    c, ru, rv = (mathutils.Vector(p[k]) for k in ("centre", "ru", "rv"))
    front = mathutils.Vector(p["front"])
    me = skin.data
    bm = bmesh.new()
    bm.from_mesh(me)
    tree = BVHTree.FromBMesh(bm)
    seen = {}
    eps = max(me.vertices[0].co.length, 1.0) * 1e-6
    for v in bm.verts:
        seen[v.index] = tree.ray_cast(v.co + front * eps, front)[0] is None
    bm.free()
    layer = me.uv_layers.get("face") or me.uv_layers.new(name="face")
    me.uv_layers[0].active_render = True
    coords = {}
    for poly in me.polygons:
        # A face with a corner the front does not see is left out whole: its corners' places would be
        # drawn between the plane and far outside it, a streak of the layer across the head's side.
        whole = all(seen[vi] for vi in poly.vertices)
        for li in poly.loop_indices:
            vi = me.loops[li].vertex_index
            if vi not in coords:
                d = me.vertices[vi].co - c
                coords[vi] = (d.dot(ru) + 0.5, d.dot(rv) + 0.5) if seen[vi] else (-1.0, -1.0)
            layer.data[li].uv = coords[vi] if whole else (-1.0, -1.0)
    return coords, front


def _surround(face, skin, coords, front, masks, f):
    """The vertices of a feature's footprint, and a smooth depth fitted to the skin about it."""
    me = skin.data
    c = mathutils.Vector(face["projection"]["centre"])
    N = masks.shape[0]
    head = {skin.vertex_groups[n].index for n in face["head"]["bones"] if n in skin.vertex_groups}
    follows = {v.index for v in me.vertices if sum(g.weight for g in v.groups if g.group in head) > 0.5}

    def mask(channel, u, v):
        col, row = int(u * N), int(v * N)
        return masks[row, col, channel] if 0 <= row < N and 0 <= col < N else 0.0

    fit, inner = [], []
    for vi in follows:
        u, v = coords.get(vi, (-1.0, -1.0))
        if u < 0:
            continue
        d = math.hypot((u - f["u"]) / f["a"], (v - f["v"]) / f["b"])
        if RING[0] <= d <= RING[1] and mask(1, u, v) > 0.5:
            fit.append((u - f["u"], v - f["v"], (me.vertices[vi].co - c).dot(front)))
        elif d < RING[0] and mask(0, u, v) > 0.5:
            inner.append((vi, u - f["u"], v - f["v"], d, (me.vertices[vi].co - c).dot(front)))
    if len(fit) < 12 or not inner:
        return None, inner, len(fit)
    X = np.array([[1, du, dv, du * du, du * dv, dv * dv] for du, dv, _ in fit])
    Y = np.array([depth for _, _, depth in fit])
    coef, *_ = np.linalg.lstsq(X, Y, rcond=None)
    return coef, inner, len(fit)


def standing_out(face, skin, coords, front, masks, f):
    """How far a feature's footprint stands out of the smooth skin about it, in the mesh's units; None when unknown."""
    coef, inner, _ = _surround(face, skin, coords, front, masks, f)
    inside = [(du, dv, depth) for _, du, dv, d, depth in inner if d <= 1.0]
    if coef is None or not inside:
        return None
    return max(abs(float(coef @ np.array([1, du, dv, du * du, du * dv, dv * dv])) - depth) for du, dv, depth in inside)


def _flatten(face, skin, coords, front, masks, notes):
    """Bring each feature's footprint onto a smooth surface fitted to the skin about it, in depth only."""
    out = {}
    me = skin.data
    for f in face["relief"]["flatten"]:
        coef, inner, fitted = _surround(face, skin, coords, front, masks, f)
        if coef is None:
            notes.append(f"{f['name']}: not flattened, {fitted} points of skin about it")
            continue
        moved = []
        for vi, du, dv, d, depth in inner:
            smooth = float(coef @ np.array([1, du, dv, du * du, du * dv, dv * dv]))
            k = 1.0 if d <= 1.0 else max(0.0, (RING[0] - d) / (RING[0] - 1.0))
            k = k * k * (3 - 2 * k)
            me.vertices[vi].co = me.vertices[vi].co + front * ((smooth - depth) * k)
            moved.append(abs((smooth - depth) * k))
        me.update()
        out[f["name"]] = {"vertices": len(inner), "fitPoints": fitted, "movedMax": round(max(moved), 6)}
    return out


class Applied:
    """The nodes a face added to a rig's materials, to switch to the measuring pass and back.

    Each material's surface goes through a Mix Shader: 0 is the picture, 1 the inside of the mouth alone,
    shining in the colour given. Switching is a value, so a renderer does not compile its shaders again."""

    def __init__(self):
        self.materials = []  # (node tree, its switch, its colour node)
        self.coords = {}  # vertex index: its (u, v) on the layer, or (-1, -1) where the front does not see it
        self.front = None
        self.textures = []  # the image nodes that play the sequences

    def show(self, index):
        """Show the sequences' frame `index` (from 0) whatever frame the scene is at: a clip may be posed at
        frames of its own. Blender clamps (scene frame - start + 1) to the sequence before it adds the offset,
        so the sequence is started at the scene's frame and the offset is the index."""
        current = bpy.context.scene.frame_current
        for node in self.textures:
            iu = node.image_user
            iu.frame_start, iu.frame_offset = current, index

    def measure(self, colour=None):
        for _nt, switch, tint in self.materials:
            if colour is not None:
                tint.inputs[7].default_value = (*colour, 1.0)
            switch.inputs[0].default_value = 1.0

    def picture(self):
        for _nt, switch, _tint in self.materials:
            switch.inputs[0].default_value = 0.0


def _sequence(directory, colourspace):
    first = sorted(Path(directory).glob("*.png"))[0]
    image = bpy.data.images.load(str(first))
    image.source = "SEQUENCE"
    image.colorspace_settings.name = colourspace
    return image


def apply(face, drawing, skin, layer_dir, hole_dir, frames, first_frame=1, notes=None):
    """Put a face whose frames are written in layer_dir and hole_dir on a rig's skin."""
    notes = [] if notes is None else notes
    coords, front = _uv(face, skin)
    flattened = _flatten(face, skin, coords, front, np.dstack([drawing.allowed, drawing.skin_mask]), notes)
    layer_image, hole_image = _sequence(layer_dir, "sRGB"), _sequence(hole_dir, "Non-Color")
    applied = Applied()
    applied.coords, applied.front = coords, front
    for slot in skin.material_slots:
        mat = slot.material
        if mat is None or not mat.use_nodes:
            continue
        nt = mat.node_tree
        out = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL"), None)
        bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if out is None or bsdf is None or not out.inputs["Surface"].links:
            continue
        surface = out.inputs["Surface"].links[0].from_socket
        uvn = nt.nodes.new("ShaderNodeUVMap")
        uvn.uv_map = "face"
        tex, hole = nt.nodes.new("ShaderNodeTexImage"), nt.nodes.new("ShaderNodeTexImage")
        tex.image, hole.image = layer_image, hole_image
        hole.interpolation = "Closest"
        applied.textures += [tex, hole]
        for node in (tex, hole):
            node.extension = "CLIP"
            nt.links.new(uvn.outputs[0], node.inputs[0])
            iu = node.image_user
            iu.frame_start, iu.frame_duration, iu.frame_offset, iu.use_auto_refresh = first_frame, frames, 0, True
        mix = nt.nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        nt.links.new(tex.outputs["Alpha"], mix.inputs[0])
        nt.links.new(_base_colour(nt, bsdf), mix.inputs[6])
        nt.links.new(tex.outputs["Color"], mix.inputs[7])
        nt.links.new(mix.outputs[2], bsdf.inputs["Base Color"])
        # Where the layer draws, the model's own painted relief gives way: drawn features are lit as the
        # surface they lie on. Only the inside of the mouth is made matte; the eyes keep their gloss.
        normal_map = next((n for n in nt.nodes if n.type == "NORMAL_MAP"), None)
        if normal_map is not None and not normal_map.inputs["Strength"].links:
            less = nt.nodes.new("ShaderNodeMath")
            less.operation = "SUBTRACT"
            less.inputs[0].default_value = normal_map.inputs["Strength"].default_value
            nt.links.new(tex.outputs["Alpha"], less.inputs[1])
            nt.links.new(less.outputs[0], normal_map.inputs["Strength"])
        rough = bsdf.inputs["Roughness"]
        matte = nt.nodes.new("ShaderNodeMix")
        matte.data_type = "FLOAT"
        nt.links.new(hole.outputs["Color"], matte.inputs[0])
        if rough.links:
            nt.links.new(rough.links[0].from_socket, matte.inputs[2])
        else:
            matte.inputs[2].default_value = rough.default_value
        matte.inputs[3].default_value = 0.7
        nt.links.new(matte.outputs[0], rough)
        # The measuring pass: the inside of the mouth alone, shining in the player's colour.
        tint = nt.nodes.new("ShaderNodeMix")
        tint.data_type, tint.blend_type = "RGBA", "MULTIPLY"
        tint.inputs[0].default_value = 1.0
        nt.links.new(hole.outputs["Color"], tint.inputs[6])
        em = nt.nodes.new("ShaderNodeEmission")
        nt.links.new(tint.outputs[2], em.inputs[0])
        switch = _switch(nt, out, surface, em)
        applied.materials.append((nt, switch, tint))
    if not applied.materials:
        raise RuntimeError("the rig's materials have no Principled BSDF to draw a face on")
    return applied, flattened


def _switch(nt, out, surface, other):
    """A Mix Shader between a material's own surface (0) and another (1), into its output."""
    switch = nt.nodes.new("ShaderNodeMixShader")
    switch.inputs[0].default_value = 0.0
    nt.links.new(surface, switch.inputs[1])
    nt.links.new(other.outputs[0], switch.inputs[2])
    nt.links.new(switch.outputs[0], out.inputs["Surface"])
    return switch


def blackout(materials):
    """Every other material dark in the measuring pass: switched, as a face's are, to black."""
    switches = []
    for mat in materials:
        if mat is None:
            continue
        if not mat.use_nodes:
            mat.use_nodes = True
        nt = mat.node_tree
        out = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL" and n.is_active_output), None) or next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL"), None)
        if out is None or not out.inputs["Surface"].links:
            continue
        black = nt.nodes.new("ShaderNodeEmission")
        black.inputs["Color"].default_value = (0, 0, 0, 1)
        black.inputs["Strength"].default_value = 0.0
        switches.append(_switch(nt, out, out.inputs["Surface"].links[0].from_socket, black))
    return switches


def write_frames(drawing, frames, layer_dir, hole_dir, gaze=None):
    """Draw each FaceFrame into the two sequences, 000001.png on. `gaze(i)`: degrees to add, from its target."""
    layer_dir, hole_dir = Path(layer_dir), Path(hole_dir)
    layer_dir.mkdir(parents=True, exist_ok=True)
    hole_dir.mkdir(parents=True, exist_ok=True)
    layer_png, hole_png = PngWriter("face.layer", drawing.N), PngWriter("face.hole", drawing.N, non_color=True)
    for i, frame in enumerate(frames, 1):
        rgba, hole = drawing.draw(frame, gaze(i) if gaze else (0.0, 0.0))
        layer_png.write(layer_dir / f"{i:06d}.png", rgba)
        hole_png.write(hole_dir / f"{i:06d}.png", np.dstack([hole, hole, hole, np.ones_like(hole)]))
