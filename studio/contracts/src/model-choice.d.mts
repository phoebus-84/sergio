// Type declarations for how a model is chosen (ADR-0096).
import type { ModelBinding, ModelProfile, ModelRefusal, ModelRule, UnusableModel } from "../bindings/ts/model-profile.ts";

export type { ModelBinding, ModelChoice, ModelRefusal, ModelRule } from "../bindings/ts/model-profile.ts";

/** Why a model is taken, first to last. */
export declare const MODEL_RULES: readonly ModelRule[];

/** Who does work here with a model that they alone know. */
export interface ModelWorker {
  readonly id: string;
  readonly provider: "local";
  readonly roles: readonly string[];
  readonly where: readonly string[];
  readonly note: string;
}
export declare const WORKERS: readonly ModelWorker[];

/** What was said somewhere of the model for a kind of work: one, or why it cannot be told. */
export type SaidModel = { rule: ModelRule; /** Where it is said, as a person would look for it. */ from?: string } & (ChosenId | { /** What could not be read there. */ problem: string; model?: undefined });

export interface ChosenId {
  problem?: undefined;
  /** Its id in the list, `<provider>:<name>`. */
  model: string;
  /** Why one nobody declares may be asked all the same. */
  undeclared?: string;
  /** The line of its file, for a name that cannot be said back. */
  line?: number | undefined;
  /** It may be asked though its types do not fit the work. */
  asItIs?: boolean;
}

type Why = (model: ModelProfile | ModelWorker) => string | null;

export interface ModelQuestion {
  role: string;
  /** The nearest first, within a rule. */
  choices: readonly SaidModel[];
  models: readonly ModelProfile[];
  unusable?: readonly UnusableModel[];
  /** What of the unit was passed over and stops nothing: said beside what is taken, or that nothing is. */
  note?: string | undefined;
  /** Why the tool that asks cannot use a model, or null. */
  runs?: Why;
  /** Why a model cannot be used on this machine, or null. */
  here?: Why;
}

/** The model for a kind of work, or why none: what was chosen is never replaced by another. Throws only on a kind of work there is not. */
export declare function chooseModel(question: ModelQuestion): { binding: ModelBinding; profile: ModelProfile | null; refused?: undefined } | { refused: ModelRefusal; binding?: undefined; profile?: undefined };

/** The ids of what would do a kind of work, but for one. */
export declare function wouldDo(question: Omit<ModelQuestion, "choices" | "unusable"> & { but?: string | undefined }): string[];

/** The `models` of a unit's pipeline.yaml, or of a pipeline, as parsed: by role, with what in it is not a choice. */
export declare function modelsIn(doc: unknown, lineOf?: (keys: string[]) => number | undefined): { models: Record<string, string>; problems: { role: string | null; message: string; /** Of a name that is no kind of work: those it may be misspelt; empty when it is like none. */ mayBe?: string[] }[] };

/** Who runs a model, by its id. */
export declare function providerOf(id: string): ModelBinding["provider"];
/** Where a provider's models run, by a model's id: `cloud` is where they are charged for. */
export declare function placeOf(id: string): "cloud" | "own-server" | "this-machine";
