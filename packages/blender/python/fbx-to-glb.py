"""An FBX written again as a binary glTF. Runs inside Blender.

The importer turns the FBX's axes into Blender's, and the exporter Blender's
into glTF's: the body faces where it faced, and is not turned. Its textures go
inside the file. Nothing else is changed.
"""
import json
import sys
from pathlib import Path

import bpy

cfg = json.loads(Path(sys.argv[sys.argv.index("--") + 1]).read_text())


def main():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.fbx(filepath=cfg["fbxPath"])
    if not any(o.type == "MESH" for o in bpy.data.objects):
        raise RuntimeError("the FBX holds no mesh: there is no body to write")
    bpy.ops.export_scene.gltf(filepath=cfg["glbPath"], export_format="GLB")
    print("FBX-TO-GLB", json.dumps({"meshes": sum(o.type == "MESH" for o in bpy.data.objects), "images": len(bpy.data.images)}))


main()
