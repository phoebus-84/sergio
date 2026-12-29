/**
 * TypeScript bindings generated from gateway-event.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/gateway-event.schema.json
 * Auto-generated — do not edit directly.
 */

import type { EntryId, UnitKey, AgentEntry } from "./agent-session.js";
import type { StageState, RenderQuality } from "./library-answers.js";
import type { Decider } from "./people.js";
import type { Origin, JournalEvent } from "./journal-event.js";
import type { SectionState } from "./episode-sections.js";
import type { ToolKind, ToolName, ToolRunId } from "./tool-runs.js";

export type GatewayEvent = Connected | FileChanged | ArtifactWritten | UnitCreated | ProxyReady | ProxyFailed | StageStarted | StageCompleted | StageFailed | StageChanged | StageClaimLapsed | StageTakeSelected | ReviewRequested | ReviewAnswered | ReviewInvalidated | CutChanged | SectionsChanged | JournalAppended | UnitManifestChanged | UnitControlChanged | RenderStarted | RenderProgress | RenderCompleted | RenderFailed | ToolRunStarted | ToolRunProgress | ToolRunCompleted | ToolRunFailed | StyleRenewed | PinChanged | ThreadCreated | MessageAdded | MessageUpdated | ThreadResolved | IntentReceived | IntentFailed | SessionEntry | SessionCreated | SessionClosed | PiStateChanged | AgentTurnStarted | ClaudeSessionReady | AgentSaid | AgentToolStarted | AgentToolEnded | AgentTurnCancelled | AgentTurnEnded | AgentError | UiRequest | PiStderr | TurnRecording;

export type EventId = string;

export type Timestamp = string;

export type ClaudeBackend = "claude";

export type AgentBackend = "pi" | "claude" | "codex";

export interface ConnectedData {
  /** `sse` on GET /events, `websocket` on GET /ws. */
  protocol: "sse" | "websocket";
}

export interface FileChangedData {
  /** Relative to the library root, with the separator of the gateway's system. */
  path: string;
  /** The same path on the gateway's machine. */
  absolute: string;
  /** What is at the path when the event is said (#231): `written`, something is there (made, written or renamed to it); `removed`, nothing is. Optional for a client of a gateway before it; this gateway always sends it. */
  change?: "written" | "removed";
  /** What was written: a file or a folder. Absent when removed. */
  entry?: "file" | "folder";
  /** The key of the unit the path is in, its deepest (#231); absent outside every unit. */
  unit?: UnitKey;
}

export interface UnitCreatedData {
  kind: "channel" | "series" | "episode";
  /** The channel made, or the channel of the series or the episode made. */
  channel: string;
  /** The series made, or the episode's; null for a channel. */
  series: string | null;
  /** The episode made; absent for a channel and a series. */
  episode?: string;
  /** What was made, as the library names it: `channel`, `channel/series`, or an episode's key, `channel/series/episode`. */
  unit: string;
}

export interface ProxyReadyData {
  /** The channel, or the film, the file is in: the first name of its path in the library. */
  project: string;
  /** The SHA-256 of the file's bytes, as its measure's `hash` (level-files.schema.json's MediaMeasure). */
  hash: string;
  /** Where the proxy is: a path under `/library/`, to be signed as any library path is. The measure's `proxy.url`. */
  url: string;
}

export interface ProxyFailedData {
  /** As ProxyReadyData's. */
  project: string;
  /** As ProxyReadyData's. */
  hash: string;
  /** Why: what FFmpeg said, by the file's name, or that it took too long, or that the file changed meanwhile. */
  reason: string;
}

export interface ArtifactWrittenData {
  /** Inside the unit, as the revision store keys it: resolved, forward-slashed. */
  path: string;
  episodeSlug: UnitKey;
  /** The written text's revision: the first 16 hex digits of its SHA-256. */
  revision: string;
  /** Bytes. */
  size: number;
}

export interface StageTransitionData {
  /** The stage, as the unit's pipeline names it. */
  stageId: string;
  /** The state last read; `unknown` for a stage the last reading did not have, or at a unit's first reading. */
  previousState: StageState | "unknown";
  newState: StageState;
  /** The unit's last position alone: the episode's slug, or a shot's, or `_` for a film or a scene. Not enough to tell two units apart: `unit` does. */
  episode: string;
  timestamp: Timestamp;
  /** The unit whose stage it is, by its key (#208). Optional for a client of a gateway before it; this gateway always sends it. */
  unit?: UnitKey;
}

export interface ClaimLapsedData {
  unit: UnitKey;
  /** The stage, as the unit's pipeline names it. */
  stageId: string;
  /** Who held the claim. */
  holder?: string;
  /** When the claim ran out. */
  expiresAt?: Timestamp;
  /** The stage's state now: `failed` while the lapse is the last word on it. */
  newState: StageState;
  /** The unit's last position alone, as a stage's event carries it. */
  episode: string;
}

export interface TakeSelectedData {
  unit: UnitKey;
  /** The stage, as the unit's pipeline names it. */
  stageId: string;
  /** The attempt whose outputs the stage now stands on. */
  attempt: number;
  /** The one it stood on, null for none. */
  previousAttempt: number | null;
  /** Who chose it: `policy` for a completion that selected itself. */
  origin: "human" | "agent" | "policy";
  /** The operator chose it: a later attempt is kept as a candidate and does not replace it. */
  locked: boolean;
  /** The unit's last position alone, as a stage's event carries it. */
  episode: string;
}

export interface ReviewRequestedData {
  unit: UnitKey;
  /** The stage, as the unit's pipeline names it. */
  stageId: string;
  /** When it was asked, as the record says (ISO-8601). */
  at: string;
  /** Who asked. */
  origin: "human" | "agent" | "policy";
  /** What the request says; absent when it says nothing. */
  note?: string;
  /** The unit's last position alone, as a stage's event carries it. */
  episode: string;
}

export interface ReviewAnsweredData {
  /** Whose the answer is: only a person's, in a channel that several people decide in (ADR-0127). */
  who?: Decider;
  unit: UnitKey;
  /** The stage, as the unit's pipeline names it. */
  stageId: string;
  decision: "approved" | "rejected";
  /** When it was answered, as the record says (ISO-8601). */
  at: string;
  /** Who answered. */
  origin: "human" | "agent" | "policy";
  /** What the answer says; a rejection's reason. Absent when it says nothing. */
  note?: string;
  /** The unit's last position alone, as a stage's event carries it. */
  episode: string;
}

export interface ReviewInvalidatedData {
  unit: UnitKey;
  stageId: string;
  /** `changed`: the files are no longer the ones the decision was made on; `invalid`: it does not hold for another reason. As the status's `review.state`. */
  code: "changed" | "invalid";
  decision?: "approved" | "rejected";
  /** When it was made. */
  at?: Timestamp;
  reason: string;
  /** The unit's last position alone, as a stage's event carries it. */
  episode: string;
}

export interface JournalAppendedData {
  unit: UnitKey;
  entry: JournalEvent;
}

export interface CutChangedData {
  unit: UnitKey;
  /** The cut's revision now. */
  revision: number;
  /** The revision it was written on (through the gateway), or the one this gateway last said (`file`); absent when not known. */
  previousRevision?: number;
  /** Whose credential wrote it through the gateway (#229, ADR-0070): `human` the operator's key, `agent` the gateway's token; `file` when another process wrote it (the agent's tools, the CLI). It was `person` for every edit through the gateway and `assemble` for every assembly, whoever asked. */
  by: "human" | "agent" | "file";
  /** How the gateway wrote it: an edit of the cut, an assembly from what is under the unit, or a step of its history taken back or done again (ADR-0112). Absent with `by: "file"`. */
  change?: "edit" | "assemble" | "undo" | "redo";
}

export interface SectionsChangedData {
  unit: UnitKey;
  sections: ({
    id: string;
    /** Null for a section the episode no longer has. */
    state: SectionState | null;
    rendering: boolean;
  })[];
}

export interface UnitChangedData {
  unit: UnitKey;
}

export interface RenderStartedData {
  unit: UnitKey;
  quality: RenderQuality;
}

export interface RenderProgressData {
  /** The unit being rendered now, as a person names it (`film`, `film/scene`, `film/scene/shot`): the one asked for, or a unit under it rendered on the way. Not a key: the envelope's episodeSlug is the key of the unit asked for. */
  unit: string;
  /** What it is doing. */
  phase: string;
  done: number;
  total: number;
  quality: RenderQuality;
}

export interface RenderedUnit {
  unit: UnitKey;
  renderId: string;
  /** It had a fresh render and nothing was rendered. */
  reused: boolean;
}

export interface RenderWork {
  pictureChunks: number;
  pictureReused: number;
  soundChunks: number;
  soundReused: number;
}

export interface RenderCompletedData {
  unit: UnitKey;
  quality: RenderQuality;
  renderId: string;
  /** The video, relative to the library root. */
  path: string;
  /** The unit's pointer for this quality now points at it. */
  current: boolean;
  /** The unit had a fresh render and nothing was rendered. */
  reused: boolean;
  frames: number;
  durationSeconds: number;
  /** Frames a second (#245). Absent for a render kept from before the unit's pointer recorded it, and from a gateway before it. */
  fps?: number;
  /** The picture's width in pixels; absent as fps is. */
  width?: number;
  /** The picture's height in pixels; absent as fps is. */
  height?: number;
  units: RenderedUnit[];
  warnings: string[];
  /** Where the gateway serves the video: `/library/` and the path. */
  url: string;
  /** Null when it rendered nothing. */
  work: RenderWork | null;
}

export interface RenderProblem {
  code: string;
  path?: string;
  message: string;
}

export interface RenderFailedData {
  unit: UnitKey;
  quality: RenderQuality;
  /** `render-failed` when the error named none. */
  code: string;
  message: string;
  problems: RenderProblem[];
}

export interface ToolRunStartedData {
  unit: UnitKey;
  run: ToolRunId;
  tool: ToolName;
  kind: ToolKind;
  readOnly: boolean;
  origin: Origin;
  startedAt: string;
}

export interface ToolRunProgressData {
  unit: UnitKey;
  run: ToolRunId;
  tool: ToolName;
  /** Its words; null when it sent none. */
  text: string | null;
  /** What it sent beside them, as it sent it (open). */
  details?: unknown;
}

export interface ToolRunCompletedData {
  unit: UnitKey;
  run: ToolRunId;
  tool: ToolName;
  origin: Origin;
  startedAt: string;
  endedAt: string;
}

export interface ToolRunFailedData {
  unit: UnitKey;
  run: ToolRunId;
  tool: ToolName;
  origin: Origin;
  startedAt: string;
  endedAt: string;
  /** `cancelled` when it was asked to stop and ended because of that; `failed` for any other reason, a stop asked or not. */
  state: "failed" | "cancelled";
  /** Why. */
  error: string;
  /** When it was asked to stop; null when it was not. */
  cancelRequestedAt: string | null;
}

export interface StyleRenewedData {
  /** The unit as a person names it: `film`, `film/scene`, `film/scene/shot`, or an episode's `channel/series/episode`. */
  unit: string;
  /** The style's target, as a person names it. */
  style: string;
}

export interface PinChangedData {
  unit: UnitKey;
  /** The pin's id. */
  pin: string;
  change: "made" | "renewed" | "removed";
  /** The stages marked stale for it, until they run again; none for a pin just made. */
  affected: string[];
  /** Who asked, by the credential of the request. */
  by: "human" | "agent";
  /** The unit's last position alone, as a stage's event carries it. */
  episode: string;
}

export interface ThreadCreatedData {
  threadId: string;
  /** Where in the episode it is anchored. */
  anchor: string;
}

export interface MessageAddedData {
  threadId: string;
  messageId: string;
  author: "operator" | "pi";
}

export interface MessageUpdatedData {
  threadId: string;
  messageId: string;
}

export interface ThreadResolvedData {
  threadId: string;
}

export interface SessionEntryData {
  entry: AgentEntry;
}

export interface SessionCreatedData {
  backend?: AgentBackend;
  /** The unit's key the session is kept under. */
  episodeSlug: string;
  sessionId: string;
  /** Pi's process; null for Claude, which runs in the gateway's. */
  pid: number | null;
}

export interface SessionClosedData {
  backend?: AgentBackend;
  episodeSlug: string;
  sessionId: string;
}

export interface PiStateChangedData {
  episodeSlug: string;
  sessionId: string;
  state: "disconnected" | "starting" | "connected" | "degraded" | "reconnecting" | "shutdown";
}

export interface IntentReceivedData {
  intent: string;
  episodeSlug: string;
  stageId?: string;
  correlationId?: string;
}

export interface IntentFailedData {
  intent: string;
  episodeSlug: string;
  error: string;
}

export interface UiRequestData {
  requestId: string;
  action: "ask-approval" | "ask-options" | "show-preview" | "show-error" | "request-input" | "display-choice";
  episodeSlug: string;
  stageId?: string;
  title: string;
  description: string;
  /** The action's own fields (open). */
  payload: Record<string, unknown>;
  timeoutMs?: number;
  createdAt: Timestamp;
}

export interface PiStderrData {
  episodeSlug: string;
  sessionId: string;
  line: string;
}

export interface AgentTurnStartedData {
  backend: AgentBackend;
  /** The unit's key the session is kept under. */
  episodeSlug: string;
  /** What handed it over: `message` (a person's message), `review` (review activity), or the request's method. */
  origin: string;
  /** The person's entry it answers, when a message started it. */
  answers?: EntryId;
}

export interface ClaudeSessionReadyData {
  backend: ClaudeBackend;
  /** The unit's key the session is kept under. */
  episodeSlug: string;
  claudeSessionId: string;
  model: string;
  /** How many tools it has. */
  tools: number;
  /** The status of the `pva` server's connection, `missing` when there is none. */
  pva: string;
}

export interface AgentSaidData {
  backend: AgentBackend;
  /** The unit's key the session is kept under. */
  episodeSlug: string;
  text: string;
  subagent: boolean;
}

export interface AgentToolStartedData {
  backend: AgentBackend;
  /** The unit's key the session is kept under. */
  episodeSlug: string;
  toolName: string;
  toolUseId: string;
}

export interface AgentToolEndedData {
  backend: AgentBackend;
  /** The unit's key the session is kept under. */
  episodeSlug: string;
  toolUseId: string;
  isError: boolean;
}

export interface AgentTurnCancelledData {
  backend: AgentBackend;
  /** The unit's key the session is kept under. */
  episodeSlug: string;
  /** The running total of the session, not the turn's cost: under Claude the SDK's total_cost_usd (over its query() call); under Pi the sum of what its messages' usage says they cost, since its process started; under Codex 0, which says nothing: Codex says no cost in money, only tokens, and `costKnown` is false (ADR-0076). An estimate, not a bill. */
  costUsd: number;
  /** The turn's own cost, to the billionth of a dollar; for a turn the agent folded several sends into, all of them together. Under Claude, costUsd less the total at the session's turn before it, absent when it is not known: a resumed session's first turn; a result that is a startup failure or an error with a zero total; a total that went down; and the turn after any of these or after a missing total. Under Pi, the sum of what the turn's messages cost by their usage. Never under Codex, which says no cost in money. */
  turnCostUsd?: number;
  /** Whether the backend says what its turns cost in money. false under Codex, which reports tokens only: `costUsd` is then 0 and says nothing, `turnCostUsd` is absent, and `tokens` says what the turn used. Absent when the cost is known (Claude, Pi): a client reads an absent `costKnown` as true. */
  costKnown?: boolean;
  tokens?: AgentTokens;
  /** The model's round trips in the turn: num_turns under Claude, Pi's turn_end events under Pi; under Codex, which counts none, the reports of token usage during the turn whose total grew, one per model response as Codex's source sends them (not verified on a billed turn). */
  turns: number;
  /** Sends still waiting, when the backend counts them: the SDK's count under Claude; 0 under Pi, which ends a turn only once it has settled with nothing left to do; 0 under Codex too: a follow-up (a production prompt, a rerun) is held by the gateway until the turn ends and then starts a turn of its own, so none waits in this one. */
  queued?: number;
}

export interface AgentTurnEndedData {
  backend: AgentBackend;
  /** The unit's key the session is kept under. */
  episodeSlug: string;
  isError: boolean;
  subtype: string;
  /** What the agent answered, when it succeeded. */
  result?: string;
  /** Why the turn failed, when the backend says it in words (Pi: the model's error, or that a line Pi wrote during the turn was over the gateway's bound and not read). */
  error?: string;
  /** The running total of the session, not the turn's cost: under Claude the SDK's total_cost_usd (over its query() call); under Pi the sum of what its messages' usage says they cost, since its process started; under Codex 0, which says nothing: Codex says no cost in money, only tokens, and `costKnown` is false (ADR-0076). An estimate, not a bill. */
  costUsd: number;
  /** The turn's own cost, to the billionth of a dollar; for a turn the agent folded several sends into, all of them together. Under Claude, costUsd less the total at the session's turn before it, absent when it is not known: a resumed session's first turn; a result that is a startup failure or an error with a zero total; a total that went down; and the turn after any of these or after a missing total. Under Pi, the sum of what the turn's messages cost by their usage. Never under Codex, which says no cost in money. */
  turnCostUsd?: number;
  /** Whether the backend says what its turns cost in money. false under Codex, which reports tokens only: `costUsd` is then 0 and says nothing, `turnCostUsd` is absent, and `tokens` says what the turn used. Absent when the cost is known (Claude, Pi): a client reads an absent `costKnown` as true. */
  costKnown?: boolean;
  tokens?: AgentTokens;
  /** The model's round trips in the turn: num_turns under Claude, Pi's turn_end events under Pi; under Codex, which counts none, the reports of token usage during the turn whose total grew, one per model response as Codex's source sends them (not verified on a billed turn). */
  turns: number;
  /** Sends still waiting, when the backend counts them: the SDK's count under Claude; 0 under Pi, which ends a turn only once it has settled with nothing left to do; 0 under Codex too: a follow-up (a production prompt, a rerun) is held by the gateway until the turn ends and then starts a turn of its own, so none waits in this one. */
  queued?: number;
}

export interface AgentTokens {
  /** This turn's: the session's total at its end less the total at its start. */
  turn: AgentTokenCounts;
  /** The session's so far: under Codex, its thread's total, which a thread resumed after the gateway closed its session carries on from. */
  session: AgentTokenCounts;
}

export interface AgentTokenCounts {
  /** Tokens read, cached ones included. */
  input: number;
  /** Of those read, the ones read from the provider's cache. */
  cachedInput: number;
  /** Tokens written, reasoning included. */
  output: number;
  /** Of those written, the model's reasoning. */
  reasoningOutput: number;
  /** All of them, as the backend totals them. */
  total: number;
}

export interface AgentErrorData {
  backend: AgentBackend;
  /** The unit's key the session is kept under. */
  episodeSlug: string;
  error: string;
}

export interface Connected {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "workspace";
  "type": "connected";
  timestamp: Timestamp;
  data: ConnectedData;
}

export interface FileChanged {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "workspace";
  "type": "file-changed";
  timestamp: Timestamp;
  data: FileChangedData;
  /** The path's first three parts, when it has three, kept so for the clients that read it: not a unit's key. data.unit is (#231). */
  episodeSlug?: string;
}

export interface ProxyReady {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "workspace";
  "type": "proxy-ready";
  timestamp: Timestamp;
  data: ProxyReadyData;
}

export interface ProxyFailed {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "workspace";
  "type": "proxy-failed";
  timestamp: Timestamp;
  data: ProxyFailedData;
}

export interface UnitCreated {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "workspace";
  "type": "unit-created";
  timestamp: Timestamp;
  data: UnitCreatedData;
}

export interface ArtifactWritten {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "workspace";
  "type": "artifact-written";
  timestamp: Timestamp;
  data: ArtifactWrittenData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface StageStarted {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "stage.started";
  timestamp: Timestamp;
  data: StageTransitionData;
  /** The unit's last position alone, as data.episode, kept so for the clients that read it; data.unit is the key. */
  episodeSlug: string;
}

export interface StageCompleted {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "stage.completed";
  timestamp: Timestamp;
  data: StageTransitionData;
  /** The unit's last position alone, as data.episode, kept so for the clients that read it; data.unit is the key. */
  episodeSlug: string;
}

export interface StageFailed {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "stage.failed";
  timestamp: Timestamp;
  data: StageTransitionData;
  /** The unit's last position alone, as data.episode, kept so for the clients that read it; data.unit is the key. */
  episodeSlug: string;
}

export interface StageChanged {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "stage.changed";
  timestamp: Timestamp;
  data: StageTransitionData;
  /** The unit's last position alone, as data.episode, kept so for the clients that read it; data.unit is the key. */
  episodeSlug: string;
}

export interface StageClaimLapsed {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "stage.claim-lapsed";
  timestamp: Timestamp;
  data: ClaimLapsedData;
  /** The unit's last position alone, as a stage's event carries it; data.unit is the key. */
  episodeSlug: string;
}

export interface StageTakeSelected {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "stage.take-selected";
  timestamp: Timestamp;
  data: TakeSelectedData;
  /** The unit's last position alone, as a stage's event carries it; data.unit is the key. */
  episodeSlug: string;
}

export interface ReviewRequested {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "review.requested";
  timestamp: Timestamp;
  data: ReviewRequestedData;
  /** The unit's last position alone, as a stage's event carries it; data.unit is the key. */
  episodeSlug: string;
}

export interface ReviewAnswered {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "review.answered";
  timestamp: Timestamp;
  data: ReviewAnsweredData;
  /** The unit's last position alone, as a stage's event carries it; data.unit is the key. */
  episodeSlug: string;
}

export interface ReviewInvalidated {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "review.invalidated";
  timestamp: Timestamp;
  data: ReviewInvalidatedData;
  /** The unit's last position alone, as a stage's event carries it; data.unit is the key. */
  episodeSlug: string;
}

export interface JournalAppended {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "journal.appended";
  timestamp: Timestamp;
  data: JournalAppendedData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface CutChanged {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "cut.changed";
  timestamp: Timestamp;
  data: CutChangedData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface SectionsChanged {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "sections.changed";
  timestamp: Timestamp;
  data: SectionsChangedData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface UnitManifestChanged {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "unit.manifest-changed";
  timestamp: Timestamp;
  data: UnitChangedData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface UnitControlChanged {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "unit.control-changed";
  timestamp: Timestamp;
  data: UnitChangedData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface RenderStarted {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "render.started";
  timestamp: Timestamp;
  data: RenderStartedData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface RenderProgress {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "render.progress";
  timestamp: Timestamp;
  data: RenderProgressData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface RenderCompleted {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "render.completed";
  timestamp: Timestamp;
  data: RenderCompletedData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface RenderFailed {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "render.failed";
  timestamp: Timestamp;
  data: RenderFailedData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface ToolRunStarted {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "tool-run.started";
  timestamp: Timestamp;
  data: ToolRunStartedData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface ToolRunProgress {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "tool-run.progress";
  timestamp: Timestamp;
  data: ToolRunProgressData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface ToolRunCompleted {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "tool-run.completed";
  timestamp: Timestamp;
  data: ToolRunCompletedData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface ToolRunFailed {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "tool-run.failed";
  timestamp: Timestamp;
  data: ToolRunFailedData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface StyleRenewed {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "style.renewed";
  timestamp: Timestamp;
  data: StyleRenewedData;
  /** As data.unit. */
  episodeSlug: string;
}

export interface PinChanged {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pipeline";
  "type": "pin.changed";
  timestamp: Timestamp;
  data: PinChangedData;
  /** The unit's last position alone, as a stage's event carries it; data.unit is the key. */
  episodeSlug: string;
}

export interface ThreadCreated {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "review";
  "type": "thread-created";
  timestamp: Timestamp;
  data: ThreadCreatedData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface MessageAdded {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "review";
  "type": "message-added";
  timestamp: Timestamp;
  data: MessageAddedData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface MessageUpdated {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "review";
  "type": "message-updated";
  timestamp: Timestamp;
  data: MessageUpdatedData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface ThreadResolved {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "review";
  "type": "thread-resolved";
  timestamp: Timestamp;
  data: ThreadResolvedData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface IntentReceived {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "review";
  "type": "intent-received";
  timestamp: Timestamp;
  data: IntentReceivedData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface IntentFailed {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "review";
  "type": "intent-failed";
  timestamp: Timestamp;
  data: IntentFailedData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface SessionEntry {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pi";
  "type": "session-entry";
  timestamp: Timestamp;
  data: SessionEntryData;
  /** The unit's key, `channel/series/episode` (`film/scene/shot`, `_` for a level itself). */
  episodeSlug: string;
}

export interface SessionCreated {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pi";
  "type": "session-created";
  timestamp: Timestamp;
  data: SessionCreatedData;
  /** The key the unit's session with the agent is kept under. */
  episodeSlug: string;
}

export interface SessionClosed {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pi";
  "type": "session-closed";
  timestamp: Timestamp;
  data: SessionClosedData;
  /** The key the unit's session with the agent is kept under. */
  episodeSlug: string;
}

export interface PiStateChanged {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pi";
  "type": "state-changed";
  timestamp: Timestamp;
  data: PiStateChangedData;
  /** The key the unit's session with the agent is kept under. */
  episodeSlug: string;
}

export interface AgentTurnStarted {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pi";
  "type": "agent_start";
  timestamp: Timestamp;
  data: AgentTurnStartedData;
  /** The key the unit's session with the agent is kept under. */
  episodeSlug: string;
}

export interface ClaudeSessionReady {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pi";
  "type": "session-ready";
  timestamp: Timestamp;
  data: ClaudeSessionReadyData;
  /** The key the unit's session with the agent is kept under. */
  episodeSlug: string;
}

export interface AgentSaid {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pi";
  "type": "message_end";
  timestamp: Timestamp;
  data: AgentSaidData;
  /** The key the unit's session with the agent is kept under. */
  episodeSlug: string;
}

export interface AgentToolStarted {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pi";
  "type": "tool_execution_start";
  timestamp: Timestamp;
  data: AgentToolStartedData;
  /** The key the unit's session with the agent is kept under. */
  episodeSlug: string;
}

export interface AgentToolEnded {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pi";
  "type": "tool_execution_end";
  timestamp: Timestamp;
  data: AgentToolEndedData;
  /** The key the unit's session with the agent is kept under. */
  episodeSlug: string;
}

export interface AgentTurnCancelled {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pi";
  "type": "agent_cancelled";
  timestamp: Timestamp;
  data: AgentTurnCancelledData;
  /** The key the unit's session with the agent is kept under. */
  episodeSlug: string;
}

export interface AgentTurnEnded {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pi";
  "type": "agent_end";
  timestamp: Timestamp;
  data: AgentTurnEndedData;
  /** The key the unit's session with the agent is kept under. */
  episodeSlug: string;
}

export interface AgentError {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pi";
  "type": "agent_error";
  timestamp: Timestamp;
  data: AgentErrorData;
  /** The key the unit's session with the agent is kept under. */
  episodeSlug: string;
}

export interface UiRequest {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pi";
  "type": "ui-request";
  timestamp: Timestamp;
  data: UiRequestData;
  /** The key the unit's session with the agent is kept under. */
  episodeSlug: string;
}

export interface PiStderr {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "adapter";
  "type": "pi-stderr";
  timestamp: Timestamp;
  data: PiStderrData;
  /** The key the unit's session with the agent is kept under. */
  episodeSlug: string;
}

export interface TurnRecordingData {
  /** The unit's key. */
  unit: string;
  /** The turn being recorded, or prepared: the `correlationId` of its lines in the unit's journal. */
  turn: string;
  /** `recording`: what the agent changed in its last turn is being recorded; `preparing`: the unit's files are being noted, before the agent has the message. */
  phase: "recording" | "preparing";
  state: "started" | "ended";
}

export interface TurnRecording {
  schema: "gateway-event/v1alpha1";
  id: EventId;
  channel: "pi";
  "type": "turn-recording";
  timestamp: Timestamp;
  data: TurnRecordingData;
  /** The key the unit's session with the agent is kept under. */
  episodeSlug: string;
}
