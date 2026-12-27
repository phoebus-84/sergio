import { createHash } from "node:crypto";
import { join } from "node:path";

/** Where the stand-in for the Pi of a unit's folder writes what it hears (events-pi.ts). */
export const heardFile = (folder: string, unitFolder: string): string => join(folder, `${createHash("sha256").update(unitFolder).digest("hex")}.jsonl`);
