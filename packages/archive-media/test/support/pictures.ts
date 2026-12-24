import { crc32, deflateSync } from "node:zlib";

const chunk = (type: string, data: Buffer) => {
  const body = Buffer.concat([Buffer.from(type), data]), length = Buffer.alloc(4), sum = Buffer.alloc(4);
  length.writeUInt32BE(data.length); sum.writeUInt32BE(crc32(body));
  return Buffer.concat([length, body, sum]);
};
/** A PNG of one colour, or of one bit a pixel and nothing in it. */
export function fakePng(side: number, rgb?: readonly [number, number, number]): Buffer {
  const head = Buffer.alloc(13);
  head.writeUInt32BE(side, 0); head.writeUInt32BE(side, 4); head[8] = rgb ? 8 : 1; head[9] = rgb ? 2 : 0;
  const row = rgb ? Buffer.concat([Buffer.alloc(1), ...Array.from({ length: side }, () => Buffer.from(rgb))]) : Buffer.alloc(1 + Math.ceil(side / 8));
  return Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), chunk("IHDR", head), chunk("IDAT", deflateSync(Buffer.concat(Array.from({ length: side }, () => row)))), chunk("IEND", Buffer.alloc(0))]);
}
