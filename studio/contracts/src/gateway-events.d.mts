// Type declarations for the gateway's event stream (ADR-0063, #183).
// The events' types are generated from the schema into bindings/ts/gateway-event.ts.

export type GatewayEventDefinition =
  | "Connected" | "FileChanged" | "ArtifactWritten" | "ProxyReady" | "ProxyFailed"
  | "StageStarted" | "StageCompleted" | "StageFailed" | "StageChanged" | "StageClaimLapsed" | "StageTakeSelected" | "ReviewRequested" | "ReviewAnswered" | "ReviewInvalidated"
  | "CutChanged" | "UnitManifestChanged" | "UnitControlChanged"
  | "RenderStarted" | "RenderProgress" | "RenderCompleted" | "RenderFailed" | "StyleRenewed" | "PinChanged"
  | "ThreadCreated" | "MessageAdded" | "MessageUpdated" | "ThreadResolved" | "IntentReceived" | "IntentFailed"
  | "SessionEntry" | "SessionCreated" | "SessionClosed" | "PiStateChanged" | "UiRequest" | "PiStderr"
  | "ClaudeTurnStarted" | "ClaudeSessionReady" | "ClaudeMessage" | "ClaudeToolStarted"
  | "ClaudeToolEnded" | "ClaudeTurnCancelled" | "ClaudeTurnEnded" | "ClaudeError"
  | "PiEvent";

/** The envelope's `schema`. */
export declare const GATEWAY_EVENT_SCHEMA: "gateway-event/v1alpha1";

/** The channels an event is published on. */
export declare const GATEWAY_EVENT_CHANNELS: readonly ("workspace" | "pipeline" | "review" | "pi" | "adapter" | "provider")[];

/** Each kind the gateway publishes, `<channel> <type>`, by its definition. */
export declare const GATEWAY_EVENTS: Readonly<Record<string, GatewayEventDefinition>>;

/** The Claude backend's turn events on the `pi` channel, by type. */
export declare const CLAUDE_EVENTS: Readonly<Record<string, GatewayEventDefinition>>;

/** Every event definition. */
export declare const GATEWAY_EVENT_DEFINITIONS: readonly GatewayEventDefinition[];

/** The definition an event is held to; null for a kind the gateway does not publish. */
export declare function gatewayEventDefinition(event: unknown): GatewayEventDefinition | null;

/** Problems of an event, as `{code, path, message}`; none when it is the kind it names. */
export declare function validateGatewayEvent(event: unknown): { code: string; path: string; message: string }[];
