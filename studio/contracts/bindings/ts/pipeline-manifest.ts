/**
 * TypeScript bindings generated from pipeline-manifest.schema.json
 * Schema: https://video.studio/schemas/v1alpha1/pipeline-manifest.schema.json
 * Auto-generated — do not edit directly.
 */

export type PipelineId = string;

export type StageId = string;

export type SemVer = string;

export interface ContractRef {
  contract: string;
  version: string;
}

export interface SkillRef {
  skill: string;
  version: string;
}

export interface StageGates {
  autopilot?: boolean;
  review?: "none" | "human" | "auto" | "skill" | "human-or-skill";
  retry_on_failure?: number;
}

export interface PipelineStage {
  id: StageId;
  name: string;
  description?: string;
  "type": "editorial" | "capability";
  capability?: string;
  /** The kinds of work the stage has a model do, by their roles' ids (ADR-0092). It names no model: which one does each is chosen by role (ADR-0096). */
  asks?: string[];
  inputs?: ContractRef[];
  outputs?: ContractRef[];
  gates?: StageGates;
  skills?: SkillRef[];
  depends_on?: string[];
}

export interface CapabilityDecl {
  id: string;
  version: string;
}

export interface PipelineExtends {
  pipeline: string;
  version?: string;
}

export interface PipelineManifest {
  pipeline: {
    id: PipelineId;
    version: SemVer;
    description?: string;
    "extends"?: PipelineExtends;
    capabilities?: CapabilityDecl[];
    /** The model this pipeline has do a kind of work, by role, in place of the studio's default. A unit's own pipeline.yaml goes before it (ADR-0096). */
    models?: Record<string, string>;
    stages: PipelineStage[];
  };
}
