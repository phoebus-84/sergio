// Types of ./made-assets.mjs: the assets a call of a tool is asked for (ADR-0105).

import type { RunAsset, WaitsFor } from "@studio/contracts/bindings/ts/journal-event.ts";
import type { AssetKind } from "@studio/contracts/src/generation-assets.mjs";

export interface AssetAsked {
  /** Its place in the unit with no extension; null when the call does not say it yet (a workflow's folder). */
  asset: string | null;
  /** What the tool makes; `unknown` for a workflow, until it is read. */
  kind: AssetKind;
  /** What tells it from another asset of the tool. */
  key: string;
  /** Where its own parameters are in the call's: `$`, or an item of a list, `$.images[1]`. */
  at: string;
  /** The text it is made from, and where that is. */
  text?: string;
  textAt?: string;
  /** The file of the unit that is its code: a piece of music's. */
  code?: string;
  /** The call's parameters for this asset alone. */
  params: Record<string, unknown>;
}

/** The tools that generate an asset they are given the name of. */
export declare const GENERATING_TOOLS: readonly string[];
/** Every tool that makes or transforms a file and that a person may run. */
export declare const MAKING_TOOLS: readonly string[];
export declare function generates(tool: string): boolean;
/** What a call is asked for; empty for a tool that generates no asset, and for a call that names none well. */
export declare function assetsAsked(tool: string, params: Record<string, unknown>): AssetAsked[];
/** Whether two calls are asked for one asset, whatever their tools; null when either's assets are not known. */
export declare function sameAsset(one: { tool: string; params: Record<string, unknown> }, other: { tool: string; params: Record<string, unknown> }): boolean | null;
/** How a tool is asked for several results of one asset in a run (ADR-0106); null for one that makes one. */
export declare function severalOf(tool: string): { param: string; most: number } | null;
/** Whether a run, by its `tool-run-started` line, is asked for an asset. */
export declare function makesAsset(started: { tool: string; params: Record<string, unknown>; assets?: readonly RunAsset[] }, asset: string): boolean;
/** What a run waits for, and its tool's words, when it answered only that a cost is to be approved first; null for any other answer. */
export declare function waitsForApproval(details: unknown): { waitsFor: WaitsFor; words: string } | null;
/** The words among a workflow's inputs, by the names the studio's own give them. */
export declare function wordsOfInputs(inputs: unknown): string | undefined;
/** The name held while the agent's run works (contracts `withNameHeld`). */
export declare function runName(id: string): string;
/** Note what a run's tool says of one of its assets now, beside what is known of it. */
export declare function noted(assets: Map<string, RunAsset>, said: RunAsset): void;
