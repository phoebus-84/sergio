// A process that measures a file, for media-proxy.test.ts to kill half-way.
//   <root> <file> <store> <ffmpeg>

import { MediaMeasures } from "../src/workspace/media-measures.js";

const [root, file, store, ffmpegPath] = process.argv.slice(2) as [string, string, string, string];
// The library is looked at in a thread that keeps no process alive; a gateway's server does.
setInterval(() => undefined, 1_000);
await new MediaMeasures({ root, ffmpegPath }).measure(file, store);
