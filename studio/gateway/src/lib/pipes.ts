import type { ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import type { Readable } from "node:stream";

/**
 * Hears the errors of a child's pipes: one that breaks under a write, or a
 * read, is said by the end of the process, with its code and its last words.
 * Unheard, it would end this process.
 */
export function hearPipes<T extends Pick<ChildProcess, "stdin" | "stdout" | "stderr">>(child: T): T {
  for (const pipe of [child.stdin, child.stdout, child.stderr]) pipe?.on("error", () => { /* its end says it */ });
  return child;
}

/** Each line a child writes to one of its pipes. What reads the lines says the pipe's error once more, by itself: it is heard here too. */
export function eachLine(pipe: Readable, take: (line: string) => void): void {
  createInterface({ input: pipe }).on("line", take).on("error", () => { /* its end says it */ });
}
