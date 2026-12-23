// Type declarations for the kinds of work a model is asked for (ADR-0092).
import type { ModelProfile, ModelRole } from "../bindings/ts/model-profile.ts";

/** Every kind of work, as declared in model-roles.json. */
export declare const MODEL_ROLES: readonly ModelRole[];

/** The kind of work of that id, or null. */
export declare function modelRole(id: string): ModelRole | null;

export interface RoleFit {
  satisfied: boolean;
  /** Why not; none when it is. */
  reasons: string[];
  /** What the work may give and the model has no place for. */
  without: string[];
}

/** Whether a model's types fit a kind of work. A filter, and no leave to use the model for it. */
export declare function satisfies(profile: Pick<ModelProfile, "inputs" | "outputs">, role: Pick<ModelRole, "gives" | "makes">): RoleFit;

/** The ids of the kinds of work a model's types fit. */
export declare function rolesOf(profile: Pick<ModelProfile, "inputs" | "outputs">): string[];
