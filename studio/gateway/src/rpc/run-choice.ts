// ---------------------------------------------------------------------------
// The model and effort the studio chose for the agent (ADR-0078, #269, #270)
// ---------------------------------------------------------------------------
// One choice per gateway and backend: a model and a level of effort, each
// optional, the person's and the machine's like the keys, never a film's.
// The gateway keeps it in a file beside its own (RunChoiceFile), so it
// survives a restart; each backend's manager holds it in a RunChoiceKeeper,
// which every session started after a change runs, and which a live session
// takes at its next turn where its backend can, never in the middle of one.
//
// What the agent can run is asked of the backend itself, never a list kept
// here, and without a turn: a live session when there is one, else a process
// started only for the question that needs no login. The answer is kept a
// while (MODELS_KEPT_MS), a failure a short while (MODELS_RETRY_MS).
// ---------------------------------------------------------------------------

import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AgentModel, AgentModels, ChoiceTakesHold, RunChoice } from "@studio/contracts/bindings/ts/gateway-info.ts";
import type { AgentBackend } from "./agent-sessions.js";
import { temporaryFor } from "../lib/write-temporary.js";

export type { AgentModel, AgentModels, ChoiceTakesHold, RunChoice };

/** Nothing chosen: the default model and its default effort. */
export const NO_CHOICE: RunChoice = Object.freeze({ model: null, effort: null }) as RunChoice;

/** What a backend said of the models it can run, or why it could not say. */
export type ModelsSaid = { models: AgentModel[] } | { reason: string };

/** How long a list the backend gave is answered again without asking. */
export const MODELS_KEPT_MS = 10 * 60_000;
/** How long a list that could not be asked is answered so before it is asked again. */
export const MODELS_RETRY_MS = 10_000;

/** Whether a session runs the present choice, or when it will. */
export type SessionChoice = "held" | ChoiceTakesHold;

/** What a live session runs, as its backend said it, and whether it runs the present choice. */
export interface SessionRuns {
  model: string | null;
  effort: string | null;
  choice: SessionChoice;
}

/**
 * A manager's choice and its list of models. `version` grows at each change:
 * a session remembers the version it was given, and runs the present choice
 * when the two are the same.
 */
export class RunChoiceKeeper {
  private current: RunChoice = { ...NO_CHOICE };
  private kept: { answer: AgentModels; until: number } | null = null;
  private asking: Promise<AgentModels> | null = null;
  version = 0;

  constructor(
    readonly backend: AgentBackend,
    /** When a change reaches a live session (ADR-0078). */
    readonly takesHold: ChoiceTakesHold,
    /** The model run when none is chosen, when the gateway names one. */
    readonly defaultModel: string | null,
    private readonly ask: () => Promise<ModelsSaid>,
    private readonly onChange: (choice: RunChoice) => void = () => {},
  ) {}

  get choice(): RunChoice {
    return { ...this.current };
  }

  /** The model a session started now runs: the chosen one, else the gateway's default (null: the backend's own). */
  get model(): string | null {
    return this.current.model ?? this.defaultModel;
  }

  /** Sets the choice (both parts; null clears one). Sessions started from now run it; live ones as `takesHold` says. */
  choose(choice: RunChoice): void {
    this.current = { model: choice.model ?? null, effort: choice.effort ?? null };
    this.version += 1;
    this.onChange(this.choice);
  }

  /** Whether a session given `version` runs the present choice, or when it will. */
  sessionChoice(version: number, takesHold: ChoiceTakesHold = this.takesHold): SessionChoice {
    return version === this.version ? "held" : takesHold;
  }

  /** The models the backend last said, while that answer is kept; null otherwise. */
  get known(): AgentModel[] | null {
    return this.kept && this.kept.answer.known && Date.now() < this.kept.until ? this.kept.answer.models : null;
  }

  /** What the agent can run, from the backend: kept a while, asked once at a time. */
  models(): Promise<AgentModels> {
    if (this.kept && Date.now() < this.kept.until) return Promise.resolve(this.kept.answer);
    if (this.asking) return this.asking;
    this.asking = (async () => {
      const askedAt = new Date().toISOString();
      let said: ModelsSaid;
      try {
        said = await this.ask();
      } catch (error) {
        said = { reason: error instanceof Error ? error.message : String(error) };
      }
      const answer: AgentModels = "models" in said
        ? { backend: this.backend, known: true, models: said.models, askedAt }
        : { backend: this.backend, known: false, models: [], reason: said.reason, askedAt };
      this.kept = { answer, until: Date.now() + (answer.known ? MODELS_KEPT_MS : MODELS_RETRY_MS) };
      return answer;
    })().finally(() => { this.asking = null; });
    return this.asking;
  }
}

// ── Checking a choice against the list ──────────────────────────────────────

/** Why a choice is refused: the code and a sentence a person reads. */
export interface ChoiceRefusal {
  error: "MODEL_NOT_OFFERED" | "EFFORT_NOT_OFFERED";
  message: string;
}

/** The model of the list a name stands for: by its id, or the model an alias resolves to. */
export function modelNamed(models: AgentModel[], name: string): AgentModel | null {
  return models.find((model) => model.id === name) ?? models.find((model) => model.resolvesTo === name) ?? null;
}

/**
 * Holds a choice to the backend's list: a model it does not offer, or a level
 * the model (the chosen one, else the default one) does not take, is
 * refused. Returns null when it holds, and `unchecked` with why when the
 * level cannot be held to a model the list names (the default is not in it).
 */
export function checkChoice(
  label: string,
  choice: RunChoice,
  models: AgentModel[],
  defaultModel: string | null,
): ChoiceRefusal | { unchecked: string } | null {
  const offered = () => models.map((model) => model.id).join(", ") || "none";
  if (choice.model !== null && !modelNamed(models, choice.model)) {
    return { error: "MODEL_NOT_OFFERED", message: `${label} cannot run the model "${choice.model}": it offers ${offered()}.` };
  }
  if (choice.effort === null) return null;
  const name = choice.model ?? defaultModel;
  const model = name !== null ? modelNamed(models, name) : models.find((candidate) => candidate.isDefault) ?? null;
  if (!model) {
    return { unchecked: `The level could not be held to a model: ${name !== null ? `the default model "${name}" is not among those ${label} offers` : `${label} names no default model`}.` };
  }
  if (!model.takesEffort || model.efforts.length === 0) {
    return { error: "EFFORT_NOT_OFFERED", message: `${label}'s model "${model.id}" takes no level of effort: choose none.` };
  }
  if (!model.efforts.includes(choice.effort)) {
    return { error: "EFFORT_NOT_OFFERED", message: `${label}'s model "${model.id}" does not take the level "${choice.effort}": it takes ${model.efforts.join(", ")}.` };
  }
  return null;
}

// ── Where the choice is kept ────────────────────────────────────────────────

/** The file's name, beside the gateway's own files when none is configured. */
export const RUN_CHOICE_FILE = "agent-choice.json";

/** The choice file of a gateway: the one configured, else agent-choice.json beside its operator key. */
export function runChoiceFilePath(configured: string | undefined, operatorKeyFile: string): string {
  return configured ?? join(dirname(operatorKeyFile), RUN_CHOICE_FILE);
}

/**
 * The studio's choices, one per backend, in a small JSON file of the
 * gateway's: `{ "choices": { "<backend>": { "model", "effort" } } }`. Read
 * when the gateway starts, written whole at each change (to a file beside
 * it, renamed over it). A file that cannot be read, or a choice in it that is
 * not one, is nothing chosen, and said once.
 */
export class RunChoiceFile {
  constructor(readonly path: string, private readonly warn: (message: string) => void = () => {}) {}

  private readAll(): Record<string, unknown> {
    let text: string;
    try {
      text = readFileSync(this.path, "utf-8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.warn(`The agent's choice in ${this.path} could not be read (${(error as Error).message}): nothing is chosen.`);
      return {};
    }
    try {
      const doc = JSON.parse(text) as { choices?: unknown };
      return doc && typeof doc.choices === "object" && doc.choices !== null && !Array.isArray(doc.choices) ? doc.choices as Record<string, unknown> : {};
    } catch (error) {
      this.warn(`The agent's choice in ${this.path} is not JSON (${(error as Error).message}): nothing is chosen.`);
      return {};
    }
  }

  /** The choice kept for `backend`, or nothing chosen. */
  read(backend: AgentBackend): RunChoice {
    const kept = this.readAll()[backend] as Record<string, unknown> | undefined;
    if (!kept || typeof kept !== "object") return { ...NO_CHOICE };
    const part = (value: unknown) => (typeof value === "string" && value.trim() !== "" ? value : null);
    return { model: part(kept.model), effort: part(kept.effort) };
  }

  /** Keeps `choice` for `backend`, the other backends' as they were. */
  write(backend: AgentBackend, choice: RunChoice): void {
    const choices = { ...this.readAll(), [backend]: { model: choice.model, effort: choice.effort } };
    mkdirSync(dirname(this.path), { recursive: true });
    const temporary = temporaryFor(this.path);
    try {
      writeFileSync(temporary, `${JSON.stringify({ choices }, null, 2)}\n`, { mode: 0o600 });
      renameSync(temporary, this.path);
    } catch (error) {
      rmSync(temporary, { force: true });
      throw error;
    }
  }
}
