// A picture's size read from its own bytes (PNG, JPEG, GIF, WebP, TIFF), so a
// "large original" is checked on what arrived, not on what was announced.

import { closeSync, openSync, readSync } from "node:fs";
import { sizeOf } from "./picture-size.mjs";

export { sizeOf };

export function imageSize(file: string): { width: number; height: number; mime: string } | null {
  const fd = openSync(file, "r");
  try {
    // Metadata (ICC profiles, XMP, previews) can come before a JPEG's frame header.
    const head = Buffer.alloc(4 * 1024 * 1024);
    const n = readSync(fd, head, 0, head.length, 0);
    return sizeOf(head.subarray(0, n));
  } finally {
    closeSync(fd);
  }
}
