// What ./operator-tools.ts gives the gateway (ADR-0085), typed by hand: see operator.mjs.

export type ToolKind = "image" | "video" | "voice" | "music" | "sound" | "model3d" | "edit" | "research" | "read";

export interface OperatorTool {
  name: string;
  label: string;
  description: string;
  /** The tool's parameters, as JSON Schema. */
  parameters: Record<string, unknown>;
  kind: ToolKind;
  readOnly: boolean;
  /** It works on a series' episode and never on a film's unit. */
  episodeOnly: boolean;
  /** It works on a film itself or for a series' episode, by the names of either. */
  filmOrEpisode: boolean;
  /** The places its schema leaves open (`$.batch[].inputs`) that it hands on as data: any name may be there. */
  opaque: readonly string[];
  /** The parameters that are an id alone: never another owner's. */
  idsAlone: readonly string[];
  /** Its `tool` and `params` are another tool's call, held as that call would be. */
  asksOfAnother: boolean;
}

/** A tool as far as its parameters are held by it. */
export type HeldTool = Pick<OperatorTool, "name" | "parameters"> & Partial<Pick<OperatorTool, "episodeOnly" | "filmOrEpisode" | "opaque" | "idsAlone" | "asksOfAnother">>;

/** The unit a run is for, by its three positions (`_` for a film's level itself), and whether it is a film's. */
export interface RunUnit {
  channel: string;
  series: string;
  episode: string;
  film: boolean;
}

export type PreparedParams =
  | { ok: true; params: Record<string, unknown> }
  | { ok: false; reason: "unit" | "params"; problems: { path: string; message: string }[] };

/** What the tool is called with, from what a person sent and the unit of the address, or why it is refused. `toolOf` finds the tool that one that asks of another's call is asked about. */
export declare function prepareParams(tool: HeldTool, unit: RunUnit, sent: Record<string, unknown>, toolOf?: (name: string) => HeldTool | null): PreparedParams;

export interface OperatorRunOptions {
  signal: AbortSignal;
  context: { origin: "human" | "agent"; actor: "pi" | "gateway" | "runtime" | "human" | "system"; correlationId: string;
    /** Told of each file the run changed, by its path in its unit, once it is. */
    placed?: ((path: string, unit: { channel: string; series: string; episode: string } | null) => void) | undefined;
    /** Told of each file the run made and could not put in its unit, by where it is kept in the library. */
    recovered?: ((path: string) => void) | undefined;
    /** Told of each thing made for the run that is nowhere, with what its maker gave to fetch it again. */
    lost?: ((file: { file: string; requestId?: string; address?: string }) => void) | undefined;
    /** Told of each asset the run is asked to make, with the version of its prompt before the tool works, and of one of several that was not made, with why. */
    asset?: ((asset: import("@studio/contracts/bindings/ts/journal-event.ts").RunAsset) => void) | undefined };
  /** `cut`: of a tool that runs apart, too large to come whole (answer-size.mjs). */
  onUpdate(update: { text: string | null; details?: unknown; cut?: true }): void;
}

export interface OperatorTools {
  list(): OperatorTool[];
  get(name: string): OperatorTool | null;
  /** Never rejects for the tool: one that threw answers `isError`, its words in `content`; `stopped` when it failed because its signal told it to stop. */
  run(name: string, params: Record<string, unknown>, options: OperatorRunOptions): Promise<{ content?: { type: string; [key: string]: unknown }[]; details?: unknown; isError: boolean; stopped: boolean; cut?: ("content" | "details")[] }>;
  /** End the tools that run in a process of their own, and what the others keep in this one. */
  close(): Promise<void>;
}

export declare function openOperatorTools(options: {
  /** Module whose default export is the extension's factory; the studio's when omitted. */
  extension?: string;
  /** The library served. */
  cwd: string;
  /** Set in this process's environment while the tools are open, and put back at `close`. */
  environment?: Record<string, string>;
  log?(message: string, level: "info" | "warning" | "error"): void;
}): Promise<OperatorTools>;
