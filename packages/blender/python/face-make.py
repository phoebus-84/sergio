"""A face for a rigged head: found, written as a layer, and shown on a sheet with its numbers.

blender -b --factory-startup --disable-autoexec --python face-make.py -- <request.json>

request: { path, outputDir, rigSha256, faces, landmarks, layer, tile, cells: [{row, name, yaw, frame}] }

Writes outputDir/face/ (face.json, base.png, masks.png, landmark.png), the sheet
(sheet.png: every mouth from the front and three quarters, every feeling and a
blink, nine looks, four views and the front picture with what was found marked),
its tiles, and sheet.json: where the face was found, which mouths and feelings
show, how far the head can turn before the layer smears, how far the painted
eyes stand out of the head.
"""
import json
import math
import sys
from pathlib import Path

import bpy
import mathutils
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import body  # noqa: E402
import face_layer  # noqa: E402

cfg = json.loads(Path(sys.argv[sys.argv.index("--") + 1]).read_text())
OUT = Path(cfg["outputDir"])
TILE = int(cfg["tile"])
FACES = {"+z": 0, "-z": 180, "+x": -90, "-x": 90}
GROUND = (0.16, 0.17, 0.2)
UP, RIGHT = mathutils.Vector((0, 0, 1)), mathutils.Vector((1, 0, 0))
# A cell differs from the one it is told from when this share of the pixels about its feature change,
# each by more than CHANGE in luminance.
SHOWS = 0.003
CHANGE = 0.02
# The layer holds while the median stretch of its pixels stays under this,
STRETCH = 1.5
# and while the mouth is seen at least this share of its size from the front.
SEEN = 0.5
notes = []


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    scene = bpy.context.scene
    bpy.ops.import_scene.gltf(filepath=cfg["path"])
    armatures = [o for o in scene.objects if o.type == "ARMATURE"]
    if not armatures:
        raise RuntimeError("the file has no skeleton: no head to draw a face on")
    arm = max(armatures, key=lambda o: len(o.data.bones))
    if arm.animation_data and arm.animation_data.action:
        notes.append(f"the file played '{arm.animation_data.action.name}' on import: taken off, the face is found at rest")
    arm.animation_data_clear()
    turn = FACES[cfg["faces"]]
    if turn:
        # Turned to face the front of the stage (-y), as a shot will stand it.
        about = mathutils.Matrix.Rotation(math.radians(turn), 4, "Z")
        for o in scene.objects:
            if o.parent is None:
                o.matrix_world = about @ o.matrix_world
    bpy.context.view_layer.update()
    skin = face_layer.skin_of(scene.objects, notes)
    corners = [skin.matrix_world @ mathutils.Vector(c) for c in skin.bound_box]
    low = mathutils.Vector([min(c[i] for c in corners) for i in range(3)])
    high = mathutils.Vector([max(c[i] for c in corners) for i in range(3)])
    roles = body.read_roles(arm, RIGHT, low, high)
    if body.is_biped(roles):
        body.stand(arm, roles, face_layer.FRONT, RIGHT, None, high.z - low.z)

    face = face_layer.make(scene, arm, skin, OUT / "face", landmarks=cfg.get("landmarks"), layer=cfg["layer"], notes=notes)
    face["rigSha256"], face["faces"] = cfg["rigSha256"], cfg["faces"]
    (OUT / "face" / "face.json").write_text(json.dumps(face, indent=1))

    # Every cell of the sheet is one frame of the face's sequences.
    face, drawing = face_layer.load(OUT / "face")
    cells = cfg["cells"]
    seq = OUT / "sequence"
    face_layer.write_frames(drawing, [c["frame"] for c in cells], seq / "layer", seq / "hole")
    applied, flattened = face_layer.apply(face, drawing, skin, seq / "layer", seq / "hole", len(cells), notes=notes)
    masks = np.dstack([drawing.allowed, drawing.skin_mask])

    _, _, ids = face_layer.head_of(arm, skin)
    me, mw = skin.data, skin.matrix_world
    hv = np.array([tuple(mw @ me.vertices[i].co) for i in ids])
    hmin, hmax = mathutils.Vector(hv.min(0)), mathutils.Vector(hv.max(0))
    centre, tall = (hmin + hmax) / 2, hmax.z - hmin.z

    def nearest(u, v):
        """The point of the head the layer's (u, v) falls on."""
        best = min((d for d in applied.coords.items() if d[1][0] >= 0), key=lambda d: (d[1][0] - u) ** 2 + (d[1][1] - v) ** 2)
        return mw @ me.vertices[best[0]].co

    mouth_at = nearest(face["mouth"]["u"], face["mouth"]["v"])
    eyes_at = [nearest(e["u"], e["v"]) for e in face["eyes"]]
    brows_at = [nearest(b["u"], b["v"]) for b in face["brows"] if b] or [nearest(e["u"], e["v"] + e["ry"] * 2.2) for e in face["eyes"]]

    # -- the stage: light, camera, a label in the corner ------------------------
    render = scene.render
    render.engine = "BLENDER_EEVEE" if bpy.app.version >= (5, 0, 0) else "BLENDER_EEVEE_NEXT"
    scene.eevee.taa_render_samples = 16
    render.resolution_x = render.resolution_y = TILE
    render.film_transparent = False
    render.image_settings.file_format = "PNG"
    scene.view_settings.view_transform = "AgX"
    world = bpy.data.worlds.new("ground")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs[0].default_value = (*GROUND, 1)
    scene.world = world
    for name, energy, where in (("key", 900, (-1.2, -1.6, 1.4)), ("fill", 260, (1.4, -1.2, 0.6)), ("rim", 500, (0.8, 1.4, 1.2))):
        light = bpy.data.objects.new(name, bpy.data.lights.new(name, "AREA"))
        light.data.energy, light.data.size = energy * (tall / 0.55) ** 2, tall * 1.2
        light.location = centre + mathutils.Vector(where) * tall * 2.5
        light.rotation_euler = (centre - light.location).to_track_quat("-Z", "Y").to_euler()
        scene.collection.objects.link(light)
    camera = bpy.data.objects.new("camera", bpy.data.cameras.new("camera"))
    scene.collection.objects.link(camera)
    scene.camera = camera
    camera.data.lens, camera.data.sensor_fit, camera.data.sensor_height = 85, "VERTICAL", 24
    camera.data.clip_start = 0.001
    distance = tall * 1.45 / (2 * 12 / 85)
    target = mathutils.Vector((centre.x, centre.y, hmin.z + tall * 0.45))
    label = bpy.data.objects.new("label", bpy.data.curves.new("label", "FONT"))
    label.data.align_x, label.data.align_y = "LEFT", "TOP"
    shine = bpy.data.materials.new("label")
    shine.use_nodes = True
    shine.node_tree.nodes["Principled BSDF"].inputs["Emission Color"].default_value = (1, 1, 1, 1)
    shine.node_tree.nodes["Principled BSDF"].inputs["Emission Strength"].default_value = 3.0
    label.data.materials.append(shine)
    scene.collection.objects.link(label)

    def aim(yaw):
        d = mathutils.Vector((math.sin(math.radians(yaw)), -math.cos(math.radians(yaw)), 0.07)).normalized()
        camera.location = target + d * distance
        camera.rotation_euler = (target - camera.location).to_track_quat("-Z", "Y").to_euler()
        bpy.context.view_layer.update()

    def shoot(index, cell):
        scene.frame_set(index + 1)
        aim(cell["yaw"])
        near = distance * 0.3
        half = near * 12 / 85
        label.data.size = half * 0.13
        label.data.body = cell["name"] if cell["row"] != "mouths" else f"{cell['name']} {cell['yaw']}°"
        label.matrix_world = camera.matrix_world @ mathutils.Matrix.Translation((-half * 0.94, half * 0.94, -near))
        path = OUT / "tiles" / f"{index:03d}.png"
        render.filepath = str(path)
        bpy.ops.render.render(write_still=True)
        return path

    (OUT / "tiles").mkdir(exist_ok=True)
    tiles = [shoot(i, c) for i, c in enumerate(cells)]
    pictures = [read(t) for t in tiles]

    # -- what shows: each cell against the face at rest from the same side, about its feature ---------
    from bpy_extras.object_utils import world_to_camera_view

    def box(yaw, points, grow):
        aim(yaw)
        xy = [world_to_camera_view(scene, camera, p) for p in points]
        xs, ys = [p.x * TILE for p in xy], [p.y * TILE for p in xy]
        pad = grow * TILE
        return slice(max(int(min(ys) - pad), 0), min(int(max(ys) + pad), TILE)), slice(max(int(min(xs) - pad), 0), min(int(max(xs) + pad), TILE))

    def lum(p):
        return p[..., :3] @ face_layer.LUM

    # A closed mouth (A, X) is told from the wide one (D): it shows the mouth shuts. Every other cell is told
    # from the face at rest from the same side: the mouth at rest, no feeling, looking at the camera.
    index = {(c["row"], c["name"], c["yaw"]): i for i, c in enumerate(cells)}
    coverage = {}
    for i, c in enumerate(cells):
        if c["row"] == "views" or c["name"].startswith("blink"):
            continue
        if c["row"] == "mouths":
            ref = index[("mouths", "D" if c["name"] in ("A", "X") else "X", c["yaw"])]
            where = box(c["yaw"], [mouth_at], 0.06)
        else:
            ref = index[(c["row"], "neutral" if c["row"] == "feelings" else "camera", c["yaw"])]
            where = box(c["yaw"], eyes_at + brows_at + [mouth_at], 0.04)
        changed = np.abs(lum(pictures[i])[where] - lum(pictures[ref])[where]) > CHANGE
        key = c["name"] if c["row"] != "mouths" or c["yaw"] == 0 else f"{c['name']}@{c['yaw']}"
        coverage[key] = round(float(changed.mean()), 5)
    mouths = [c["name"] for c in cells if c["row"] == "mouths" and c["yaw"] == 0 and coverage[c["name"]] >= SHOWS]
    feelings = [c["name"] for c in cells if c["row"] == "feelings" and not c["name"].startswith("blink") and (c["name"] == "neutral" or coverage[c["name"]] >= SHOWS)]

    # -- how far the head turns before the layer smears: each visible triangle's stretch --------------
    allowed = drawing.allowed
    N = drawing.N
    tris = []
    for poly in me.polygons:
        vs = list(poly.vertices)
        if len(vs) < 3 or any(applied.coords.get(v, (-1, -1))[0] < 0 for v in vs):
            continue
        uv = [applied.coords[v] for v in vs]
        cu, cv = sum(p[0] for p in uv) / len(uv), sum(p[1] for p in uv) / len(uv)
        if not (0.05 < cu < 0.95 and 0.05 < cv < 0.95) or allowed[int(cv * N), int(cu * N)] < 0.5:
            continue
        world = [mw @ me.vertices[v].co for v in vs[:3]]
        normal = (world[1] - world[0]).cross(world[2] - world[0])
        if normal.length < 1e-12:
            continue
        tris.append((world, uv[:3], normal.normalized(), (cu, cv)))
    # The planar layer stretches on a surface slanted from the front; at each turn of the head, what the
    # camera sees of each triangle weighs its stretch.
    stretch = []
    for world, uv, normal, _ in tris:
        e1 = (world[1] - world[0]).normalized()
        e2 = normal.cross(e1)
        s = np.array([[(w - world[0]).dot(e1), (w - world[0]).dot(e2)] for w in world[1:]]).T
        t = np.array([[uv[k][0] - uv[0][0], uv[k][1] - uv[0][1]] for k in (1, 2)]).T
        if abs(np.linalg.det(s)) < 1e-14:
            continue
        sv = np.linalg.svd(t @ np.linalg.inv(s), compute_uv=False)
        if sv[-1] > 1e-9:
            area = (world[1] - world[0]).cross(world[2] - world[0]).length / 2
            stretch.append((sv[0] / sv[-1], area, normal))
    # What speaks is the mouth: how large the camera sees its part of the head, against the front.
    mouth = face["mouth"]
    mouth_tris = [((w[1] - w[0]).cross(w[2] - w[0]).length / 2, n) for w, _, n, (cu, cv) in tris
                  if ((cu - mouth["u"]) / mouth["halfWidth"]) ** 2 + ((cv - mouth["v"]) / (mouth["halfWidth"] * 0.6)) ** 2 <= 1]
    anisotropy = []
    for yaw in range(0, 91, 10):
        towards = mathutils.Vector((math.sin(math.radians(yaw)), -math.cos(math.radians(yaw)), 0))
        seen = sorted((ratio, area * normal.dot(towards)) for ratio, area, normal in stretch if normal.dot(towards) > 0.05)
        if not seen:
            break
        weights = np.cumsum([w for _, w in seen])
        quantile = lambda q: float(seen[int(np.searchsorted(weights, q * weights[-1]))][0])  # noqa: E731
        shown = sum(area * max(0.0, n.dot(towards)) for area, n in mouth_tris)
        anisotropy.append({"yaw": yaw, "median": round(quantile(0.5), 3), "p90": round(quantile(0.9), 3), "mouthSeen": round(shown, 9)})
    front_mouth = anisotropy[0]["mouthSeen"] if anisotropy else 0
    for a in anisotropy:
        a["mouthSeen"] = round(a["mouthSeen"] / front_mouth, 3) if front_mouth > 0 else None
    # The face holds while the mouth is seen at least half as large as from the front, and the layer is not stretched by half.
    hold_to = 0
    for a in anisotropy:
        if a["median"] > STRETCH or (a["mouthSeen"] is not None and a["mouthSeen"] < SEEN):
            break
        hold_to = a["yaw"]

    # -- how far the painted eyes stand out of the head, as a share of their radius ----------------
    eye_radius = face["eyes"][0]["rx"]
    bumps = []
    for e in face["eyes"]:
        out = face_layer.standing_out(face, skin, applied.coords, applied.front, masks, {"u": e["u"], "v": e["v"], "a": e["rx"] * 1.3, "b": e["ry"] * 1.3})
        if out is not None:
            # In the mesh's units; the eye's radius in the same units, through the layer's scale.
            ru = mathutils.Vector(face["projection"]["ru"])
            bumps.append(out * ru.length / eye_radius)
    relief = round(max(bumps), 3) if bumps else None

    # -- the sheet: mouths front, mouths three quarters, feelings, looks, views and the front picture --
    landmark = marked(face, OUT / "face" / "landmark.png")
    rows = [[t for t, c in zip(pictures, cells) if c["row"] == "mouths" and c["yaw"] == 0],
            [t for t, c in zip(pictures, cells) if c["row"] == "mouths" and c["yaw"] == 40],
            [t for t, c in zip(pictures, cells) if c["row"] == "feelings"],
            [t for t, c in zip(pictures, cells) if c["row"] == "looks"],
            [t for t, c in zip(pictures, cells) if c["row"] == "views"] + [landmark]]
    sheet(OUT / "sheet.png", rows)
    (OUT / "sheet.json").write_text(json.dumps({
        "found": face["found"], "rigSha256": cfg["rigSha256"], "faces": cfg["faces"], "layer": face["layer"],
        "face": "face", "sheet": "sheet.png", "cells": len(cells),
        "mouths": mouths, "expressions": feelings, "coverage": coverage,
        "anisotropy": anisotropy, "holdsTo": hold_to, "reliefResidual": relief,
        "measured": face["measured"], "flattened": flattened, "notes": list(dict.fromkeys(notes + face.get("notes", []))),
    }, indent=1))


def read(path):
    return face_layer.read_png(path)[..., :4]


def marked(face, path):
    """The front picture the face was found in, with the eyes, the brows and the mouth marked, at tile size."""
    pic = face_layer.read_png(path)
    R = pic.shape[0]
    pic[..., :3] = pic[..., :3] * pic[..., 3:4] + np.array(GROUND) * (1 - pic[..., 3:4])
    pic[..., 3] = 1
    fp = face["frontPicture"]

    def at(u, v):
        x, z = fp["fc"][0] + (u - 0.5) * fp["span"], fp["fc"][1] + (v - 0.5) * fp["span"]
        return (z - fp["bottom"]) / fp["size"] * R, (x - fp["left"]) / fp["size"] * R

    yy, xx = np.mgrid[0:R, 0:R]
    marks = [(f["u"], f["v"], f["rx"], (0.2, 0.9, 0.4)) for f in face["eyes"]]
    marks += [(b["u"], b["v"], b["half"], (0.95, 0.75, 0.2)) for b in face["brows"] if b]
    marks.append((face["mouth"]["u"], face["mouth"]["v"], face["mouth"]["halfWidth"], (0.9, 0.3, 0.3)))
    for u, v, radius, colour in marks:
        row, col = at(u, v)
        r = radius * fp["span"] / fp["size"] * R
        ring = np.abs(np.hypot(yy - row, xx - col) - r) < 1.0
        pic[ring, :3] = colour
    image = bpy.data.images.new("marked", R, R, alpha=True)
    image.pixels.foreach_set(pic.ravel())
    image.scale(TILE, TILE)
    out = np.empty(TILE * TILE * 4, np.float32)
    image.pixels.foreach_get(out)
    bpy.data.images.remove(image)
    return out.reshape(TILE, TILE, 4)


def sheet(path, rows):
    """Join tiles into one picture: rows top to bottom, each a list of pictures left to right."""
    columns = max(len(row) for row in rows)
    canvas = np.zeros((len(rows) * TILE, columns * TILE, 4), dtype=np.float32)
    canvas[..., :3], canvas[..., 3] = GROUND, 1
    for r, row in enumerate(rows):
        for c, pic in enumerate(row):
            top = (len(rows) - 1 - r) * TILE  # Blender's rows run bottom to top
            canvas[top:top + TILE, c * TILE:(c + 1) * TILE] = pic[:TILE, :TILE]
    image = bpy.data.images.new("sheet.out", columns * TILE, len(rows) * TILE, alpha=False)
    image.pixels.foreach_set(canvas.ravel())
    image.filepath_raw = str(path)
    image.file_format = "PNG"
    image.save()


main()
