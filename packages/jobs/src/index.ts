// @av/jobs: a tool declared once as a job (`<name>.job.yaml`: its install recipe, inputs, params,
// command, outputs and final step), checked, and run unit by unit on any executor @av/machines
// reaches: here, a fixed workstation or a rented machine. Knows nothing about episodes or the studio.
export {
  checkRented, COMMAND_PLACEHOLDERS, doubleQuoted, envName, FINAL_PLACEHOLDERS, fill, finalCommand, globBase, globToEre, globToRegExp, INSTALL_PLACEHOLDERS, installFingerprint, installScript, JOB_ROLES,
  lanesFor, PARAM_TYPES, paramShell, paramValueProblem, paramVariable, parseFacts, parseJob, placeholderContexts, placeholdersIn, placeholdersInQuotes, PROBE_COMMAND, pullScript, relativeFolder, remotePath,
  rentedProblems, runScript, safeGlob, selectedBy, STREAM_MODES, unitAmount, unitCommand, unitInputs, unitParams,
  type FinalPaths, type JobDeclaration, type JobDownload, type JobInstall, type JobOutput, type JobParallelism, type JobParam, type JobRole, type JobService, type Lanes,
  type MachineFacts, type ParamType, type PlaceholderContext, type RunPaths, type StreamMode, type UnitRequest,
} from "./jobs.js";
export {
  defaultJobShell, defaultKitBoundary, insideFolder, localShellExec, prepareBatch, runJobOn, selectFiles, splitStreams, uniquePath,
  type BatchBounds, type BatchUnit, type JobRunResult, type JobTarget, type LocalFile, type PreparedBatch, type PreparedUnit, type RunJobOptions, type UnitResult,
} from "./job-run.js";
export { fileSink, memorySink, safeEntryName, tarStream, TarReader, type TarEntry, type TarSink, type TarSource } from "./tar.js";
