import { rmSync } from "node:fs";

/** Those said already: one is removed when its session fails to start, as its process goes, and when it is ended. */
const said = new Set<string>();

/**
 * Remove the folder a session of the agent's kept its state in, beside the
 * system's other temporary ones. One that cannot be removed stays there and is
 * said: the session has ended all the same, and who ends it is often nobody
 * who could be told. Once.
 */
export function removeOwnFolder(dir: string, say: (line: string) => void): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    if (said.has(dir)) return;
    said.add(dir);
    say(`the temporary folder of a session could not be removed, and stays: ${(error as NodeJS.ErrnoException).code ?? String(error)}`);
  }
}
