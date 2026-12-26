// A process that loads one of the ways in to the tools and nothing else, then
// writes settings files as a tool of the agent's does, by every writer there
// is. What each did is its one line of output: `put`, `refused`, or an error.

import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { askedThrough, atTheDoors } from "@studio/contracts/src/doors.mjs";
import { writeFiles } from "@studio/contracts/src/file-history.mjs";
import { putCopy, putFile, putFiles, putMade } from "@studio/contracts/src/guarded-write.mjs";

const [way, scratch] = process.argv.slice(2) as [string, string];
const root = process.env.AVG_LIBRARY_ROOT!;

const WAYS: Record<string, () => Promise<unknown>> = {
  "the MCP server": async () => (await import("../../mcp/server.js")).createPvaServer({ log: () => {} }),
  "the Pi extension": async () => {
    // Pi's own API, as far as registering goes.
    const api: unknown = new Proxy(() => undefined, { get: () => () => undefined });
    return (await import("../../extensions/index.js")).default(api as never);
  },
  "the gateway's tools": async () => (await import("../../mcp/operator-tools.js")).openOperatorTools({ cwd: root, log: () => {} }),
  nothing: async () => undefined,
};

const PERSONS = "budget: { currency: USD, limitMicros: 5000000 }\n";
const MORE = "budget: { currency: USD, limitMicros: 1000000000000 }\n";
/** What is there, and what is to be put. */
const CASES: Record<string, [string | null, string]> = {
  raised: [PERSONS, MORE], "not readable": [null, "a: [\n"], "not readable over the same": ["a: [\n", "a: [\n"], "sets one": [null, MORE], "sets none": [null, "notes: mine\n"],
};

await WAYS[way]!();
const folder = join(root, "chan/_a/series/q");
const file = join(folder, "settings.yaml");
mkdirSync(folder, { recursive: true });
const said: Record<string, Record<string, string>> = {};
for (const [name, [was, now]] of Object.entries(CASES)) {
  said[name] = {};
  const made = join(scratch, "made.yaml");
  const WRITERS: Record<string, () => unknown> = {
    putFile: () => putFile(file, now),
    putFiles: () => putFiles([{ file, content: now }]),
    putCopy: () => putCopy(made, file),
    putMade: () => putMade(made, file),
    writeFiles: () => writeFiles({ root, levelDir: folder, unit: null, origin: "agent", writer: "pi" } as never, [{ path: "settings.yaml", content: Buffer.from(now) }]),
    "putFile, of bytes": () => putFile(file, new Uint8Array(Buffer.from(now))),
  };
  for (const [writer, write] of Object.entries(WRITERS)) {
    // A person's, or none.
    rmSync(file, { force: true });
    if (was !== null) writeFileSync(file, was);
    writeFileSync(made, now);
    said[name][writer] = await askedThrough({ by: "agent", entry: "a test" }, () => atTheDoors(root, async () => { await write(); })).then(
      () => (readFileSync(file, "utf-8") === now ? "put" : "said to be put, and was not"),
      (error: Error & { code?: string }) => (error.code === "operator" && /ADR-0115/.test(error.message) ? "refused" : String(error)),
    );
  }
}
process.stdout.write(`\n${JSON.stringify(said)}\n`, () => process.exit(0));
