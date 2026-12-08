// A second process writing the same small JSON file, for the concurrency tests:
// `node --import tsx test/concurrent-writer.ts <measurements|images> <file> <prefix> <count>`.

import { recordMeasurement, retireImage } from "../src/index.js";

const [kind, file, prefix, count] = process.argv.slice(2) as [string, string, string, string];
for (let i = 0; i < Number(count); i++) {
  if (kind === "measurements") {
    recordMeasurement(file, { executor: `${prefix}-${i}`, job: "song", kind: "fixed", units: 1, workSeconds: 1, startSeconds: 0 });
  } else {
    retireImage(file, { provider: "aws", place: "eu-north-1", recipe: "remotion", image: `ami-0${prefix}${String(i).padStart(6, "0")}`, fingerprint: "sha256:x", built: "2026-12-01T00:00:00Z" }, "replaced");
  }
}
