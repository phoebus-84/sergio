// Types of ./made-assets.mjs: the assets a call of a tool is asked for (ADR-0105).

export interface AssetAsked {
  /** Its place in the unit with no extension; null when the call does not say it yet (a workflow's folder). */
  asset: string | null;
  /** What tells it from another asset of the tool. */
  key: string;
  /** The text it is made from. */
  text?: string;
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
/** Whether two calls of a tool are asked for one asset; null when either's assets are not known. */
export declare function sameAsset(tool: string, one: Record<string, unknown>, other: Record<string, unknown>): boolean | null;
/** The words among a workflow's inputs, by the names the studio's own give them. */
export declare function wordsOfInputs(inputs: unknown): string | undefined;
/** The name held while the agent's run works (contracts `withNameHeld`). */
export declare function runName(id: string): string;
