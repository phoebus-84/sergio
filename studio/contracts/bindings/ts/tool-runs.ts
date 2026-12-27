/**
 * TypeScript bindings generated from tool-runs.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/tool-runs.schema.json
 * Auto-generated — do not edit directly.
 */

import type { UnitKey } from "./agent-session.js";
import type { Origin, WaitsFor } from "./journal-event.js";
import type { Money } from "./identity.js";
import type { GatewayError } from "./gateway-error.js";

export type ToolKind = "image" | "video" | "voice" | "music" | "sound" | "model3d" | "edit" | "research" | "read";

export type ToolName = string;

export interface RunnableTool {
  name: ToolName;
  /** Its name for a person. */
  label: string;
  /** What it does, in the words the agent reads. */
  description: string;
  /** Its parameters, as JSON Schema: the tool's own, copied whole. The ones that name the unit (`channel`, `series`, `episode`; `film`, `scene`, `shot`; `project`) are filled from the route's address, `source` is refused: a form leaves them all out. */
  parameters: Record<string, unknown>;
  kind: ToolKind;
  /** It writes no file and spends nothing: the route that runs it answers when it has ended (200), not before. */
  readOnly: boolean;
  /** The units it works on: a series' episode, a film's (the film itself, its scenes, its shots), or both (ADR-0105). On another it is refused `UNIT_MISMATCH`. Absent from an engine that does not say it. */
  units?: ("episode" | "film")[];
  /** Whether one run can make several results of an asset, to choose among (ADR-0106). Null for a tool that makes one, which takes the place of the one before. Absent from an engine that does not say it. */
  several?: {
    /** The parameter that says how many. */
    param: string;
    most: number;
  } | null;
}

export interface RunnableTools {
  tools: RunnableTool[];
}

export interface ToolRunRequest {
  tool: ToolName;
  /** The tool's parameters, held to its schema before anything starts. Those that name the unit are left out, or name the address's: another unit is refused `UNIT_MISMATCH`. Absent: none. */
  params?: Record<string, unknown>;
}

export type ToolRunId = string;

export type ToolRunState = "running" | "completed" | "failed" | "cancelled";

export interface ToolRunUpdate {
  at: string;
  /** Its words; null when it sent none. */
  text: string | null;
  /** What it sent beside them, as it sent it (open). */
  details?: unknown;
}

export interface ToolRunResult {
  /** Its parts, as the agent reads them (open): `{ type: "text", text }`, `{ type: "image", data, mimeType }`. */
  content: {
    "type": string;
  }[];
  /** The tool's own record of what it did, as it gave it (open); null when it gave none. */
  details: unknown;
}

export interface ToolRun {
  id: ToolRunId;
  unit: UnitKey;
  tool: ToolName;
  kind: ToolKind;
  readOnly: boolean;
  /** Whose credential asked. */
  origin: Origin;
  /** The parameters as they were sent. */
  params: Record<string, unknown>;
  state: ToolRunState;
  startedAt: string;
  /** Null while it runs. */
  endedAt: string | null;
  /** When it was first asked to stop, whatever came of it; null when it was not. */
  cancelRequestedAt: string | null;
  /** What it said so far, oldest first: the latest 500, and no more than half a mebibyte of them. */
  updates: ToolRunUpdate[];
  /** How many older ones are no longer kept. */
  updatesDropped: number;
  /** What was too large to keep whole: `updates` (an update shortened, or older ones let go for their size), `content` (the result's text cut short, or a part of it left out), `details` (the result's details left out, null). Empty when nothing was. What the tool wrote is whole on disk. */
  cut: ("updates" | "content" | "details")[];
  /** What it answered, once it ended, a failure's words included; null while it runs. */
  result: ToolRunResult | null;
  /** Why it did not complete; null while it runs and when it did. */
  error: string | null;
  /** What it put aside on the ledger, all its calls together (ADR-0105), once it ended: null while it runs, when it put nothing aside, and when a price was not known. Absent from an engine that does not say it. */
  reserved?: Money | null;
  /** What it cost, as the ledger closed it, once it ended: null while it runs, when it has nothing on the ledger, and when something put aside is still open. Absent from an engine that does not say it. */
  settled?: Money | null;
  waitsFor?: WaitsFor;
}

export type ToolRunAnswer = ToolRun;

export interface ToolRuns {
  runs: ToolRun[];
}

export type ToolRunErrorCode = "BAD_REQUEST" | "OPERATOR_REQUIRED" | "UNIT_NOT_FOUND" | "TOOL_NOT_RUNNABLE" | "UNIT_MISMATCH" | "BAD_PARAMS" | "TOOL_RUNNING" | "TOO_MANY_RUNS" | "RUN_NOT_FOUND" | "RUN_ENDED" | "TOOLS_UNAVAILABLE" | "GATEWAY_NOT_READY" | "REQUEST_KEY_MALFORMED" | "REQUEST_KEY_REUSED" | "REQUEST_KEY_AT_WORK" | "REQUEST_KEY_UNANSWERED" | "REQUEST_KEY_ANSWER_NOT_KEPT" | "REQUEST_KEY_LET_GO";

export type ToolRunRefusal = GatewayError & {
  error?: ToolRunErrorCode;
};
