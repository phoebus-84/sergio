// A process that makes a proxy, for media-proxy.test.ts to kill: what makes
// it must end with it.
//   <root> <file> <store> <ffmpeg>

import { MediaProxies } from "../src/workspace/media-proxies.js";

const [root, file, store, ffmpegPath] = process.argv.slice(2) as [string, string, string, string];
const measure = { hash: "sha256:x", kind: "film" as const, bytes: 1, durationSeconds: 1, width: 320, height: 180, fps: 25, hasSound: false, poster: false, peaks: false, measuredAt: new Date().toISOString() };
// The library is looked at in a thread that keeps no process alive; a gateway's server does.
setInterval(() => undefined, 1_000);
const proxies = new MediaProxies({ ffmpegPath });
await proxies.ask({ root, file, store, hex: "ab".repeat(32), measure, name: "take.mp4", project: "acme" });
await proxies.idle();
