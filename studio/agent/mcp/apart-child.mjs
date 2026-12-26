// ---------------------------------------------------------------------------
// The process a tool runs apart in (ADR-0093)
// ---------------------------------------------------------------------------
// Started by ./apart.ts for one run, with its number as the only argument. It
// loads the same extension in the same host the gateway does, calls the tool
// (./apart-run.ts), and says over the channel between the two what the tool
// says. It ends when it is told to, or when the gateway is gone.
// ---------------------------------------------------------------------------

import { Worker } from "node:worker_threads";

const waiting = [];
let hear = (message) => { waiting.push(message); };
process.on("message", (message) => hear(message));

// An error nobody caught ends a process, and Node prints its own lines after it. It is told instead, and the gateway,
// told, ends this process with all it started; by itself, should nobody be there.
process.on("uncaughtException", (error) => {
  console.error(error);
  setTimeout(() => process.exit(1), 1_000);
  if (process.connected) process.send({ broke: error instanceof Error ? error.message : String(error) });
});

new Worker(new URL("./apart-watch.mjs", import.meta.url), { workerData: { parent: Number(process.argv[2]) } }).unref();

try {
  // bun reads TypeScript by itself, and finds each module from where it is
  if (!process.versions.bun) {
    const { register } = await import("tsx/esm/api");
    // no tsconfig.json of the library: that one could say where our own imports are found (ADR-0114)
    register({ tsconfig: false });
  }
  const { openRun } = await import("./apart-run.ts");
  hear = openRun((message) => process.send(message));
  for (const message of waiting) hear(message);
} catch (error) {
  process.send({ failed: error instanceof Error ? error.message : String(error) });
}
