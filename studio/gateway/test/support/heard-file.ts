import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/** Where the stand-in for the Pi of a unit's folder writes what it hears (events-pi.ts). */
export const heardFile = (folder: string, unitFolder: string): string => join(folder, `${createHash("sha256").update(unitFolder).digest("hex")}.jsonl`);

/** Makes the command that starts that stand-in, in the folder it writes in, and gives its path. */
export function eventsPi(folder: string): string {
  const command = join(folder, "pi");
  const script = fileURLToPath(new URL("./events-pi.ts", import.meta.url));
  const tsx = pathToFileURL(createRequire(import.meta.url).resolve("tsx")).href;
  writeFileSync(command, `#!/bin/sh\n[ "$1" = --version ] && echo 0.84.2 && exit\nexec "${process.execPath}" --import "${tsx}" "${script}" "${folder}" "$@"\n`, { mode: 0o755 });
  return command;
}
