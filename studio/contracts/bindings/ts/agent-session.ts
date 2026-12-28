/**
 * TypeScript bindings generated from agent-session.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/agent-session.schema.json
 * Auto-generated — do not edit directly.
 */

import type { ModelId, EffortLevel, RunChoice, DefaultModel, ChoiceTakesHold } from "./gateway-info.js";
import type { GatewayError, RequestKeyState } from "./gateway-error.js";

export type EntryId = string;

export type UnitKey = string;

export type UnitLevel = "episode" | "film" | "scene" | "shot";

export interface AgentUnit {
  /** The channel, or the film. */
  channel: string;
  /** The series, or the film's scene; `_` for the film itself. */
  series: string;
  /** The episode, or the scene's shot; `_` for the scene or the film itself. */
  episode: string;
  level: UnitLevel;
}

export type UnitPath = string;

export type AgentReference = {
    unit: UnitKey;
  } | {
    path: UnitPath;
  };

export type MessageText = string;

export interface PersonEntry {
  id: EntryId;
  /** When the gateway recorded it. */
  at: string;
  kind: "person";
  text: MessageText;
  /** What the message was sent about, in the order given; empty when it names nothing. */
  references: AgentReference[];
}

export type TurnOrigin = "message" | "review" | "request";

export interface TurnStartEntry {
  id: EntryId;
  at: string;
  kind: "turn-start";
  origin: TurnOrigin;
  /** The person's entry this turn answers. Present when, and only when, a person's message started it. */
  answers?: EntryId;
}

export interface AgentTextEntry {
  id: EntryId;
  at: string;
  kind: "agent";
  text: string;
  /** Said by a subagent the agent started, not by the agent itself. */
  subagent: boolean;
}

export interface ToolEntry {
  id: EntryId;
  at: string;
  kind: "tool";
  /** The tool as the agent named it (`mcp__pva__pva_journal`, `Read`). */
  name: string;
  /** The call's id, which its end names. */
  toolUseId: string;
}

export interface ToolEndEntry {
  id: EntryId;
  at: string;
  kind: "tool-end";
  /** The call it ends, as its `tool` entry names it. */
  toolUseId: string;
  /** The tool answered with an error. */
  failed: boolean;
}

export type TurnOutcome = "done" | "failed" | "stopped";

export interface TurnEndEntry {
  id: EntryId;
  at: string;
  kind: "turn-end";
  outcome: TurnOutcome;
  /** The person's entry that was not taken: present when, and only when, handing that message to the agent failed. Its outcome is then `failed`, and it carries no cost and no count of turns: no turn ran. */
  answers?: EntryId;
  /** The running total the agent's backend gives at the turn's end, in US dollars, when it gives one: what the live session the turn ran in has cost so far, this turn included. Not this turn's cost: that is `turnCostUsd`. With Claude, the result's total_cost_usd, which the SDK keeps over the session (its query() call): a session resumed after the gateway closed it may continue from the total its transcript saved, or start again; a /clear resets it; a crash may report zero. Never with Codex, which says no cost in money (ADR-0076). An estimate, not a bill. */
  costUsd?: number;
  /** What this turn cost, in US dollars, to the billionth of a dollar: `costUsd` less the running total the backend gave at the end of the turn before it in the same live session (0 before a new session's first turn). When the backend folded several sends into one turn, it is what that turn cost for all of them, not the first send's alone. Absent when it is not known: this turn's total is missing; this turn's result is a startup failure, or an error with a total of zero (the backend may zero such a result's total); the total went down from the turn before (reset or zeroed); the session was resumed and this is its first turn; or the turn before is one of these, its own total missing, zeroed or gone down. It is then never worked out from an older total, since the difference would span more than one turn. An estimate, not a bill. */
  turnCostUsd?: number;
  /** The model's round trips in the turn, when the backend says. */
  turns?: number;
  /** Why it failed. Present when, and only when, the outcome is `failed`. */
  error?: string;
}

export type AgentEntry = PersonEntry | TurnStartEntry | AgentTextEntry | ToolEntry | ToolEndEntry | TurnEndEntry;

export type SessionState = "none" | "idle" | "working";

export interface AgentBackendName {
  backend: "pi" | "claude" | "codex";
  /** Its name as people read it. */
  label: string;
  /** Why the agent cannot take a message or be stopped through the gateway, in sentences a person reads (what cannot be done, and what to do instead): the message its 503 AGENT_NOT_WIRED gives, word for word; null when it can, as it is for Claude, for a Pi the gateway can drive (ADR-0075), and for a Codex it can drive that is logged in and whose configuration leaves the pva server as the gateway gives it (ADR-0076). Known before anything is written: a client shows it in place of a field to write in. */
  unavailable: string | null;
  /** The model and effort the studio chose for the agent (ADR-0078), as GET / says them. */
  choice?: RunChoice;
  defaultModel?: DefaultModel;
  takesHold?: ChoiceTakesHold;
}

export interface SessionRuns {
  /** The model the session said it runs: the last its backend named (Claude's init and replies, Codex's thread and its settings, Pi's state at the session's start). null before it said one. */
  model: ModelId | null;
  /** The level the session said it runs, which may be lower than the one chosen when the backend lowered it; null when it has not said one (Claude says its level only where its host publishes it). */
  effort: EffortLevel | null;
  /** `held`: the session was given the studio's present choice. `next-turn`: the choice changed since, and the session takes it at its next turn. `next-session`: it does not take it; the unit's next session will. */
  choice: "held" | "next-turn" | "next-session";
}

export interface LiveSession {
  sessionId: string;
  createdAt: string;
  lastActiveAt: string;
  runs?: SessionRuns;
}

export interface AgentSessionQuery {
  /** How many entries at most. */
  limit?: number;
  /** The page that ends just before this entry: what `earlier` named. */
  before?: EntryId;
  /** The entries that came after this one, oldest first, up to `limit`: to catch up after a missed event. */
  after?: EntryId;
}

export interface AgentSessionPage {
  unit: AgentUnit;
  agent: AgentBackendName;
  state: SessionState;
  /** The live session; null when `state` is `none`. */
  session: LiveSession | null;
  /** Oldest first: the latest entries by default, else the page `before` or `after` asked for. A line of the record that cannot be read is left out. */
  entries: AgentEntry[];
  /** The id of this page's oldest entry, when the record holds entries older than it: ask `before` with it for the page before. Null when the page starts at the record's start, and for a page with no entry. */
  earlier: EntryId | null;
}

export interface AgentMessage {
  text: MessageText;
  /** What it is about; none when absent. */
  references?: AgentReference[];
}

export interface HandedOver {
  entry: PersonEntry;
  handedOver: true;
}

export interface NotHandedOver {
  entry: PersonEntry;
  handedOver: false;
  failure: TurnEndEntry & {
    outcome: "failed";
    answers: EntryId;
  };
  /** What became of the request's key, when it sent one (ADR-0124): `kept`, since the message is recorded. Sent again with the same key it gets this answer; a new key records the message a second time. */
  requestKey?: RequestKeyState;
}

export type AgentMessageAnswer = HandedOver | NotHandedOver;

export interface AgentStopAnswer {
  stopped: boolean;
}

export type AgentSessionErrorCode = "BAD_REQUEST" | "UNIT_NOT_FOUND" | "AGENT_NOT_WIRED" | "REQUEST_KEY_MALFORMED" | "REQUEST_KEY_REUSED" | "REQUEST_KEY_AT_WORK" | "REQUEST_KEY_UNANSWERED" | "REQUEST_KEY_ANSWER_NOT_KEPT" | "REQUEST_KEY_LET_GO";

export type AgentSessionError = GatewayError & {
  error?: AgentSessionErrorCode;
};
