import type { ChildProcess } from "node:child_process";

/**
 * Hears the errors of a child's pipes: one that breaks under a write, or a
 * read, is said by the end of the process, with its code and its last words.
 * Unheard, it would end this process.
 */
export function hearPipes<T extends Pick<ChildProcess, "stdin" | "stdout" | "stderr">>(child: T): T {
  for (const pipe of [child.stdin, child.stdout, child.stderr]) pipe?.on("error", () => { /* its end says it */ });
  return child;
}
