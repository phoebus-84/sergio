// ---------------------------------------------------------------------------
// The gateway's event stream, as a client receives it (ADR-0063, #183)
// ---------------------------------------------------------------------------
// Every message of GET /events and GET /ws is an envelope whose `data` is
// defined by its channel and its type. This module names the definition of
// each kind the gateway publishes, and holds an event to it. The gateway's
// tests hold every event it publishes to these definitions; a client holds
// what it receives to them at its edge. Reads no file.
// ---------------------------------------------------------------------------

import Ajv2020 from "ajv/dist/2020.js";
import addFormats from "ajv-formats";
import peopleSchema from "../schemas/v1alpha1/people.schema.json" with { type: "json" };
import schema from "../schemas/v1alpha1/gateway-event.schema.json" with { type: "json" };
import agentSession from "../schemas/v1alpha1/agent-session.schema.json" with { type: "json" };
import libraryAnswers from "../schemas/v1alpha1/library-answers.schema.json" with { type: "json" };
import identity from "../schemas/v1alpha1/identity.schema.json" with { type: "json" };
import journalEvent from "../schemas/v1alpha1/journal-event.schema.json" with { type: "json" };
import gatewayError from "../schemas/v1alpha1/gateway-error.schema.json" with { type: "json" };
import episodeSections from "../schemas/v1alpha1/episode-sections.schema.json" with { type: "json" };
import toolRuns from "../schemas/v1alpha1/tool-runs.schema.json" with { type: "json" };

/** The envelope's `schema`. */
export const GATEWAY_EVENT_SCHEMA = "gateway-event/v1alpha1";

/** The channels an event is published on. */
export const GATEWAY_EVENT_CHANNELS = Object.freeze(["workspace", "pipeline", "review", "pi", "adapter", "provider"]);

/** Each kind the gateway publishes, `<channel> <type>`, by the definition of gateway-event.schema.json that describes it. */
export const GATEWAY_EVENTS = Object.freeze({
  "workspace connected": "Connected",
  "workspace file-changed": "FileChanged",
  "workspace artifact-written": "ArtifactWritten",
  "workspace unit-created": "UnitCreated",
  "workspace proxy-ready": "ProxyReady",
  "workspace proxy-failed": "ProxyFailed",
  "pipeline stage.started": "StageStarted",
  "pipeline stage.completed": "StageCompleted",
  "pipeline stage.failed": "StageFailed",
  "pipeline stage.changed": "StageChanged",
  "pipeline stage.claim-lapsed": "StageClaimLapsed",
  "pipeline stage.take-selected": "StageTakeSelected",
  "pipeline review.requested": "ReviewRequested",
  "pipeline review.answered": "ReviewAnswered",
  "pipeline review.invalidated": "ReviewInvalidated",
  "pipeline cut.changed": "CutChanged",
  "pipeline sections.changed": "SectionsChanged",
  "pipeline journal.appended": "JournalAppended",
  "pipeline unit.manifest-changed": "UnitManifestChanged",
  "pipeline unit.control-changed": "UnitControlChanged",
  "pipeline render.started": "RenderStarted",
  "pipeline render.progress": "RenderProgress",
  "pipeline render.completed": "RenderCompleted",
  "pipeline render.failed": "RenderFailed",
  "pipeline tool-run.started": "ToolRunStarted",
  "pipeline tool-run.progress": "ToolRunProgress",
  "pipeline tool-run.completed": "ToolRunCompleted",
  "pipeline tool-run.failed": "ToolRunFailed",
  "pipeline style.renewed": "StyleRenewed",
  "pipeline pin.changed": "PinChanged",
  "review thread-created": "ThreadCreated",
  "review message-added": "MessageAdded",
  "review message-updated": "MessageUpdated",
  "review thread-resolved": "ThreadResolved",
  "review intent-received": "IntentReceived",
  "review intent-failed": "IntentFailed",
  "pi session-entry": "SessionEntry",
  "pi session-created": "SessionCreated",
  "pi session-closed": "SessionClosed",
  "pi state-changed": "PiStateChanged",
  "pi turn-recording": "TurnRecording",
  "pi ui-request": "UiRequest",
  "adapter pi-stderr": "PiStderr",
});

/**
 * The events of a unit's session with the agent, by type: published on the
 * `pi` channel, built by the gateway for either backend, with the backend in
 * their data (`backend: "pi"`, `"claude"` or `"codex"`). Pi's and Codex's
 * own events are read by the gateway and never forwarded (ADR-0075,
 * ADR-0076).
 */
export const AGENT_EVENTS = Object.freeze({
  agent_start: "AgentTurnStarted",
  message_end: "AgentSaid",
  tool_execution_start: "AgentToolStarted",
  tool_execution_end: "AgentToolEnded",
  agent_cancelled: "AgentTurnCancelled",
  agent_end: "AgentTurnEnded",
  agent_error: "AgentError",
});

/** The events of the agent's channel only the Claude backend publishes. */
export const CLAUDE_EVENTS = Object.freeze({
  "session-ready": "ClaudeSessionReady",
});

/** The backends whose events the agent's channel carries. */
export const AGENT_BACKENDS = Object.freeze(["pi", "claude", "codex"]);

/** Every event definition: one per kind. */
export const GATEWAY_EVENT_DEFINITIONS = Object.freeze([
  ...new Set([...Object.values(GATEWAY_EVENTS), ...Object.values(AGENT_EVENTS), ...Object.values(CLAUDE_EVENTS)]),
]);

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
ajv.addSchema(peopleSchema);
ajv.addSchema(identity);
ajv.addSchema(agentSession);
ajv.addSchema(libraryAnswers);
ajv.addSchema(journalEvent);
ajv.addSchema(gatewayError);
ajv.addSchema(toolRuns);
ajv.addSchema(episodeSections);
ajv.addSchema(schema);

/** `/data/unit` as `$.data.unit`. */
function pathOf(pointer) {
  return `$${pointer
    .split("/")
    .slice(1)
    .map((key) => key.replace(/~1/g, "/").replace(/~0/g, "~"))
    .map((key) => (/^\d+$/.test(key) ? `[${key}]` : `.${key}`))
    .join("")}`;
}

/**
 * The definition an event is held to, from its channel, its type and, on the
 * `pi` channel, the backend it names; null for a kind the
 * gateway does not publish.
 */
export function gatewayEventDefinition(event) {
  if (!event || typeof event !== "object") return null;
  const { channel, type, data } = event;
  if (typeof channel !== "string" || typeof type !== "string") return null;
  const known = GATEWAY_EVENTS[`${channel} ${type}`];
  if (known) return known;
  if (channel !== "pi" || !data || typeof data !== "object") return null;
  if (data.backend === "claude" && CLAUDE_EVENTS[type]) return CLAUDE_EVENTS[type];
  if (AGENT_BACKENDS.includes(data.backend) && AGENT_EVENTS[type]) return AGENT_EVENTS[type];
  return null;
}

/**
 * Problems of an event, as `{code, path, message}`; none when it is the
 * kind its channel and type name, as the gateway publishes it. `code` is the
 * rule broken, `unknown-event` for a kind there is not.
 */
export function validateGatewayEvent(event) {
  const definition = gatewayEventDefinition(event);
  if (!definition) {
    const kind = event && typeof event === "object" ? `${String(event.channel)} ${String(event.type)}` : typeof event;
    return [{ code: "unknown-event", path: "$", message: `the gateway publishes no "${kind}" event` }];
  }
  const validate = ajv.getSchema(`${schema.$id}#/$defs/${definition}`);
  if (validate(event)) return [];
  return validate.errors.map((e) => {
    const field = e.keyword === "required" ? e.params.missingProperty : e.keyword === "additionalProperties" ? e.params.additionalProperty : null;
    return { code: e.keyword, path: `${pathOf(e.instancePath)}${field ? `.${field}` : ""}`, message: e.message ?? e.keyword };
  });
}
