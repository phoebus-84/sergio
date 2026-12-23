// ---------------------------------------------------------------------------
// A tool that holds its process while it works says so (ADR-0093)
// ---------------------------------------------------------------------------
// Some tools compute, or wait for a program, with nothing else of their
// process able to run: a sound synthesised, clips joined. Where one agent
// waits for the answer that is no harm. In the gateway it stops every route.
// Such a tool says so where it is registered, around its one definition, and
// a host that must go on answering runs it in a process of its own
// (../mcp/apart.ts). Pi and the MCP server do not read it.
//
// What a tool run apart cannot do is share this process's memory with other
// runs: it waits for no turn (./in-turn.ts), and it writes only by the one way
// into a unit (./unit-writes.ts), whose locks other processes see.
// ---------------------------------------------------------------------------

import type { ToolDefinition } from "@earendil-works/pi-coding-agent";
import type { TSchema } from "typebox";

export interface Apart {
  /** What holds the process, for whoever reads the declaration. */
  why: string;
  /** The providers' keys it reads, by name: it is given these and no other. */
  keys?: readonly string[];
  /** The settings it reads in its environment besides those every program is given (a program's place, a cache). Never a key. */
  env?: readonly string[];
  /** The most memory its own objects may take, in MiB; Node's own bound when omitted. */
  memoryMb?: number;
}

/** A tool's definition, said to hold its process while it works. */
export function runsApart<P extends TSchema, D, S>(apart: Apart, tool: ToolDefinition<P, D, S>): ToolDefinition<P, D, S> {
  return Object.assign(tool, { apart });
}
