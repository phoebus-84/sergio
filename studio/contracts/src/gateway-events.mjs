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
import schema from "../schemas/v1alpha1/gateway-event.schema.json" with { type: "json" };
import agentSession from "../schemas/v1alpha1/agent-session.schema.json" with { type: "json" };
import libraryAnswers from "../schemas/v1alpha1/library-answers.schema.json" with { type: "json" };
import journalEvent from "../schemas/v1alpha1/journal-event.schema.json" with { type: "json" };

/** The envelope's `schema`. */
export const GATEWAY_EVENT_SCHEMA = "gateway-event/v1alpha1";

/** The channels an event is published on. */
export const GATEWAY_EVENT_CHANNELS = Object.freeze(["workspace", "pipeline", "review", "pi", "adapter", "provider"]);

/** Each kind the gateway publishes, `<channel> <type>`, by the definition of gateway-event.schema.json that describes it. */
export const GATEWAY_EVENTS = Object.freeze({
  "workspace connected": "Connected",
  "workspace file-changed": "FileChanged",
  "workspace artifact-written": "ArtifactWritten",
  "pipeline stage.started": "StageStarted",
  "pipeline stage.completed": "StageCompleted",
  "pipeline stage.failed": "StageFailed",
  "pipeline stage.changed": "StageChanged",
  "pipeline stage.claim-lapsed": "StageClaimLapsed",
  "pipeline stage.take-selected": "StageTakeSelected",
  "pipeline review.requested": "ReviewRequested",
  "pipeline review.answered": "ReviewAnswered",
  "pipeline cut.changed": "CutChanged",
  "pipeline journal.appended": "JournalAppended",
  "pipeline unit.manifest-changed": "UnitManifestChanged",
  "pipeline unit.control-changed": "UnitControlChanged",
  "pipeline render.started": "RenderStarted",
  "pipeline render.progress": "RenderProgress",
  "pipeline render.completed": "RenderCompleted",
  "pipeline render.failed": "RenderFailed",
  "pipeline style.renewed": "StyleRenewed",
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
  "pi ui-request": "UiRequest",
  "adapter pi-stderr": "PiStderr",
});

/**
 * The Claude backend's turn events, by type: published on the `pi` channel
 * with `backend: "claude"` in their data. Pi's own events of the same names
 * are forwarded as Pi sent them, and are a `PiEvent`.
 */
export const CLAUDE_EVENTS = Object.freeze({
  agent_start: "ClaudeTurnStarted",
  "session-ready": "ClaudeSessionReady",
  message_end: "ClaudeMessage",
  tool_execution_start: "ClaudeToolStarted",
  tool_execution_end: "ClaudeToolEnded",
  agent_cancelled: "ClaudeTurnCancelled",
  agent_end: "ClaudeTurnEnded",
  agent_error: "ClaudeError",
});

/** Every event definition: one per kind, and `PiEvent` for what Pi sends. */
export const GATEWAY_EVENT_DEFINITIONS = Object.freeze([
  ...new Set([...Object.values(GATEWAY_EVENTS), ...Object.values(CLAUDE_EVENTS), "PiEvent"]),
]);

const ajv = new Ajv2020({ allErrors: true, strict: true, ownProperties: true });
addFormats(ajv);
ajv.addSchema(agentSession);
ajv.addSchema(libraryAnswers);
ajv.addSchema(journalEvent);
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
 * `pi` channel, whether the Claude backend built it; null for a kind the
 * gateway does not publish.
 */
export function gatewayEventDefinition(event) {
  if (!event || typeof event !== "object") return null;
  const { channel, type, data } = event;
  if (typeof channel !== "string" || typeof type !== "string") return null;
  const known = GATEWAY_EVENTS[`${channel} ${type}`];
  if (known) return known;
  if (channel !== "pi") return null;
  if (data && typeof data === "object" && data.backend === "claude" && CLAUDE_EVENTS[type]) return CLAUDE_EVENTS[type];
  return "PiEvent";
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
