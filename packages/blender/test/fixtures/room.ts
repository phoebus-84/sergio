// A place as a reconstruction gives one: a closed room, `width` across x and
// `depth` along z, `height` high, its floor at y 0, with a table top `table`
// high in its middle. A binary glTF is y up; Blender stands it z up, its -z as +y.
export function roomGlb(width = 4, depth = 3, height = 2.7, table = 0.75): Buffer {
  const x = width / 2, z = depth / 2, t = 0.5;
  const quads: number[][][] = [
    [[-x, 0, -z], [x, 0, -z], [x, 0, z], [-x, 0, z]],
    [[-x, height, -z], [x, height, -z], [x, height, z], [-x, height, z]],
    [[-x, 0, -z], [x, 0, -z], [x, height, -z], [-x, height, -z]],
    [[-x, 0, z], [x, 0, z], [x, height, z], [-x, height, z]],
    [[-x, 0, -z], [-x, 0, z], [-x, height, z], [-x, height, -z]],
    [[x, 0, -z], [x, 0, z], [x, height, z], [x, height, -z]],
    [[-t, table, -t], [t, table, -t], [t, table, t], [-t, table, t]],
  ];
  const positions = new Float32Array(quads.flat(2));
  const indices = new Uint16Array(quads.flatMap((_, q) => [0, 1, 2, 0, 2, 3].map((i) => q * 4 + i)));
  const bin = Buffer.concat([Buffer.from(positions.buffer), Buffer.from(indices.buffer)]);
  const all = quads.flat();
  let json = JSON.stringify({
    asset: { version: "2.0" },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0, name: "room" }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: all.length, type: "VEC3", min: [0, 1, 2].map((a) => Math.min(...all.map((p) => p[a]!))), max: [0, 1, 2].map((a) => Math.max(...all.map((p) => p[a]!))) },
      { bufferView: 1, componentType: 5123, count: indices.length, type: "SCALAR" },
    ],
    bufferViews: [{ buffer: 0, byteOffset: 0, byteLength: positions.byteLength }, { buffer: 0, byteOffset: positions.byteLength, byteLength: indices.byteLength }],
    buffers: [{ byteLength: bin.length }],
  });
  while (json.length % 4 !== 0) json += " ";
  const head = Buffer.alloc(12), jsonHead = Buffer.alloc(8), binHead = Buffer.alloc(8);
  head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(12 + 8 + json.length + 8 + bin.length, 8);
  jsonHead.writeUInt32LE(json.length, 0); jsonHead.writeUInt32LE(0x4e4f534a, 4);
  binHead.writeUInt32LE(bin.length, 0); binHead.writeUInt32LE(0x004e4942, 4);
  return Buffer.concat([head, jsonHead, Buffer.from(json), binHead, bin]);
}
