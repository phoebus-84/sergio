// A process that measures a file, for media-proxy.test.ts to kill half-way.
//   <file> <store> <ffmpeg>

import { MediaMeasures } from "../src/workspace/media-measures.js";

const [file, store, ffmpegPath] = process.argv.slice(2) as [string, string, string];
await new MediaMeasures({ ffmpegPath }).measure(file, store);
