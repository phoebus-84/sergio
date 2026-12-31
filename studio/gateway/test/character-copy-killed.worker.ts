// A process that copies a character into a series and is killed on the way, for
// characters-by-person.test.ts: it ends itself, as a kill does, at the point named.
//   <root> <channel> <series> <id> <revision> <copying | placing | placed>

import fs from "node:fs";
import fsp from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { join } from "node:path";
import { askedThrough } from "@studio/contracts/src/doors.mjs";
import { copyAsked } from "../src/workspace/character-changes.js";

const [root, channel, series, id, revision, when] = process.argv.slice(2) as [string, string, string, string, string, string];
const die = () => process.kill(process.pid, "SIGKILL");
const { copyFile } = fsp;
let copied = 0;
fsp.copyFile = async (...args: Parameters<typeof copyFile>) => {
  await copyFile(...args);
  if (when === "copying" && (copied += 1) === 6) die();
};
const { renameSync } = fs;
fs.renameSync = (from, to) => {
  const isPlace = String(to).endsWith(join("characters", id));
  if (isPlace && when === "placing") die();
  renameSync(from, to);
  if (isPlace && when === "placed") die();
};
syncBuiltinESMExports();
await askedThrough({ by: "human", entry: "a test" }, () => copyAsked(root, { channel, series }, id, revision, {}, { person: true }));
