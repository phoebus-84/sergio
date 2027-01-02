// A process that releases a rig, or a face on one, and is killed on the way, for
// release-tools.test.ts: it ends itself, as a kill does, at the point named.
//   <library> <making | placing | placed> <the call's parameters, as JSON>

import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { registerReleaseTools } from "../src/release-tools.js";

const [root, when, params] = process.argv.slice(2) as [string, string, string];
const die = () => process.kill(process.pid, "SIGKILL");
const { writeFileSync, renameSync } = fs;
fs.writeFileSync = (...args: Parameters<typeof writeFileSync>) => {
  writeFileSync(...args);
  // The first file of the release, in the folder it is made in.
  if (when === "making" && /\.making[/\\]/.test(String(args[0]))) die();
};
fs.renameSync = (from, to) => {
  const isPlace = /forms[/\\]rig[/\\]v\d+$/.test(String(to));
  if (isPlace && when === "placing") die();
  renameSync(from, to);
  if (isPlace && when === "placed") die();
};
syncBuiltinESMExports();
process.env.AVG_LIBRARY_ROOT = root;
const tools: { execute: (...args: unknown[]) => Promise<unknown> }[] = [];
registerReleaseTools({ registerTool: (tool: never) => tools.push(tool) } as never);
await tools[0]!.execute("call", JSON.parse(params), undefined);
