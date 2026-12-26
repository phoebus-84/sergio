// An extension that writes down, as it is loaded, whether a name of the folder's .env is in its environment.
import { writeFileSync } from "node:fs";
import { join } from "node:path";

export default function (): void {
  writeFileSync(join(process.cwd(), "environment"), process.env.SERGIO_PLANTED ?? "none");
}
