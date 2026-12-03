import { describe, expect, it } from "vitest";
import { writeGlb } from "../src/glb.js";
import { describePlace, measurePlace } from "../src/location-tools.js";

/** A room as a splat's mesh holds one: a floor at y 0, a ceiling at 2.5, and a few stray pieces far beyond the walls. */
function room(translation: [number, number, number] = [0, 0, 0]): Buffer {
  const points: number[] = [];
  for (let i = 0; i < 20; i++) {
    for (let j = 0; j < 20; j++) {
      points.push(i * 0.2 - 2, 0, j * 0.15 - 1.5);
      points.push(i * 0.2 - 2, 2.5, j * 0.15 - 1.5);
    }
  }
  // Stray pieces seen through a door: far away, very high and very low, under 1% of the points.
  points.push(9, 7, 0, -8, -4, 3, 6, 9, -7);
  const bin = Buffer.from(new Float32Array(points).buffer);
  return writeGlb({
    asset: { version: "2.0" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: "world", translation, children: [1] }, { name: "geometry_0", mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, mode: 0 }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: bin.length }],
    accessors: [{ bufferView: 0, componentType: 5126, count: points.length / 3, type: "VEC3" }],
  } as never, bin);
}

describe("a place's measure", () => {
  it("finds the floor and the ceiling past stray pieces, and the floor the cameras stood on, on the stage", () => {
    const place = measurePlace(room(), [[1, 0.1, -0.5], [-0.4, 0, 0.8], [0.3, -0.1, 0.2]]);
    expect(place).toEqual({ floor: 0, top: 2.5, stood: { x: [-0.4, 1], y: [-0.8, 0.5] } });
    const said = describePlace(place!);
    expect(said[0]).toContain("its floor is at y 0 and most of it stays under y 2.5 (2.5 m)");
    expect(said[0]).toContain("not the room's size");
    expect(said[1]).toContain("x -0.4 to 1, y -0.8 to 0.5 on the stage");
  });

  it("follows the file's own transforms", () => {
    expect(measurePlace(room([0, -1.6, 0]), [])).toEqual({ floor: -1.6, top: 0.9, stood: null });
  });

  it("is nothing for bytes that are not a glTF", () => {
    expect(measurePlace(new Uint8Array([1, 2, 3]), [])).toBeNull();
  });
});
