// ---------------------------------------------------------------------------
// Pipeline module — public API
// ---------------------------------------------------------------------------

export {
  resolvePipeline,
  PipelineResolutionError,
} from "./resolver.js";
export type { ResolveOptions } from "./resolver.js";

export { InMemoryPipelineLoader } from "./fixture-loader.js";
export { FileSystemPipelineLoader, createDefaultLoader, misplacedPipelines, misplacedPipelineWarnings, type MisplacedPipeline } from "./fs-loader.js";
export { declaredPipeline, defaultPipeline, pipelineDeclaredIn, pipelineOf, PipelineDeclarationError, DEFAULT_EPISODE_PIPELINE, DEFAULT_FILM_PIPELINES } from "./declared.js";
export type { DeclaredPipeline } from "./declared.js";
export { pipelineTold, type FoldersSeen, type PipelineTold } from "./untold.js";
export { CONTROL_KEYS, controlOf, isUnderWay, agentMayReadSheet, sheetApprovalIn, SHEET_IS_A_PERSONS, whoIsAskedLess, whyNotNamed, whyNotOfLevel } from "./who-decides.js";
export type { ControlKey, ControlReading, ControlValue, FilmLevel } from "./who-decides.js";
export { askingStages, modelsDeclaredIn, modelsPassedOver, modelsSaidFor, unitFolders } from "./models.js";
export type { AskingStage, ModelUnit } from "./models.js";

export { InMemorySnapshotStore } from "./fixture-store.js";

export {
  createSnapshot,
  computeSnapshotHash,
  validateSnapshot,
  isSnapshotMutable,
  SnapshotError,
} from "./snapshot.js";
export type {
  SourceSnapshotRef,
  ProviderBinding,
  PipelineSnapshot,
  SnapshotInput,
  SnapshotStore,
} from "./snapshot.js";

export type {
  CapabilityRequest,
  ArtifactRef,
  StageDefinition,
  StageGates,
  SkillRef,
  PipelineExtends,
  PipelineDefinition,
  ResolvedStage,
  ResolutionDiagSeverity,
  ResolutionDiag,
  ResolvedPipeline,
  PipelineLoader,
} from "./types.js";
