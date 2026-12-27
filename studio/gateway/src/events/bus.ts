// ---------------------------------------------------------------------------
// Unified event bus
// ---------------------------------------------------------------------------
// Pub/sub style event bus that fans out to SSE and WebSocket clients.
// Events are typed and versioned. Subscribers can filter by channel.
// ---------------------------------------------------------------------------

import type { ServerResponse } from "node:http";
import type { FastifyInstance } from "fastify";
import type { WebSocket } from "ws";
import { ErrorCode, GatewayError, refuse } from "../errors/index.js";

// ── Event types ─────────────────────────────────────────────────────────────

export type EventChannel =
  | "workspace"
  | "pipeline"
  | "review"
  | "pi"
  | "adapter"
  | "provider";

/** Event category for filtering/subscribing. */
export type EventCategory = EventChannel | "file" | "connection";

export interface GatewayEvent {
  /** Event schema version. */
  schema: "gateway-event/v1alpha1";
  /** Unique event ID (UUID). */
  id: string;
  /** Channel this event belongs to. */
  channel: EventChannel;
  /** Event type within the channel. */
  type: string;
  /** ISO-8601 timestamp. */
  timestamp: string;
  /** Event payload. */
  data: Record<string, unknown>;
  /** Episode slug if applicable. */
  episodeSlug?: string;
}

// ── Subscriber ──────────────────────────────────────────────────────────────

export interface EventSubscriber {
  /** Send an event to this subscriber. */
  send(event: GatewayEvent): void;
  /** Close this subscriber's connection. */
  close(): void;
  /** Whether the subscriber is still connected. */
  isAlive(): boolean;
  /** Optional channel filter. */
  channels?: EventChannel[];
  /**
   * The one unit whose events it is sent, whole (`channel/series/episode`,
   * `film/scene/shot`), with those that name none; every unit's when omitted.
   */
  unit?: string;
  /** Whether what the agent wrote itself (`asAgents`) is kept from it: an agent woken by its own words has no end. */
  notByAgent?: boolean;
}

/**
 * The unit an event is of, whole, or undefined when it names none. The
 * envelope's `episodeSlug` can be the unit's last part alone (a stage's, where
 * every film's is `_`): `data.unit` says it whole when it is there (#208).
 */
export function unitOfEvent(event: GatewayEvent): string | undefined {
  return typeof event.data.unit === "string" ? event.data.unit : event.episodeSlug;
}

// ── Event bus ───────────────────────────────────────────────────────────────

export class EventBus {
  private subscribers: EventSubscriber[] = [];

  /** Subscribe a client. */
  subscribe(subscriber: EventSubscriber): void {
    this.subscribers.push(subscriber);
  }

  /** Unsubscribe a client. */
  unsubscribe(subscriber: EventSubscriber): void {
    this.subscribers = this.subscribers.filter((s) => s !== subscriber);
  }

  /** Publish an event to all matching subscribers. */
  publish(event: GatewayEvent): void {
    const dead: EventSubscriber[] = [];

    for (const sub of this.subscribers) {
      if (!sub.isAlive()) {
        dead.push(sub);
        continue;
      }

      // Channel filter
      if (sub.channels && !sub.channels.includes(event.channel)) continue;

      // Unit filter
      const unit = unitOfEvent(event);
      if (sub.unit && unit && sub.unit !== unit) continue;

      if (sub.notByAgent && isAgents(event)) continue;

      try {
        sub.send(event);
      } catch {
        dead.push(sub);
      }
    }

    for (const d of dead) this.unsubscribe(d);
  }

  /** Number of active subscribers. */
  get subscriberCount(): number {
    this.subscribers = this.subscribers.filter((s) => s.isAlive());
    return this.subscribers.length;
  }
}

// ── Helper: generate event ID ───────────────────────────────────────────────

let eventCounter = 0;

export function makeEventId(): string {
  eventCounter += 1;
  return `evt-${Date.now()}-${eventCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

// ── Helper: create an event ─────────────────────────────────────────────────

export function createEvent(
  channel: EventChannel,
  type: string,
  data: Record<string, unknown>,
  episodeSlug?: string,
): GatewayEvent {
  return {
    schema: "gateway-event/v1alpha1",
    id: makeEventId(),
    channel,
    type,
    timestamp: new Date().toISOString(),
    data,
    episodeSlug,
  };
}

/** Events of what the agent did itself: told to whoever hears one in the gateway, and no part of what is sent. */
const agentsOwn = new WeakSet<GatewayEvent>();
export function asAgents(event: GatewayEvent): GatewayEvent {
  agentsOwn.add(event);
  return event;
}
export const isAgents = (event: GatewayEvent): boolean => agentsOwn.has(event);

// ── SSE subscriber ──────────────────────────────────────────────────────────

export function createSSESubscriber(reply: {
  write(chunk: string): void;
}): EventSubscriber {
  let alive = true;

  return {
    send(event: GatewayEvent) {
      if (!alive) return;
      reply.write(`data: ${JSON.stringify(event)}\n\n`);
    },
    close() {
      alive = false;
    },
    isAlive() {
      return alive;
    },
  };
}

// ── WS subscriber ───────────────────────────────────────────────────────────

export function createWSSubscriber(socket: WebSocket): EventSubscriber {
  let alive = true;

  return {
    send(event: GatewayEvent) {
      if (!alive) return;
      if (socket.readyState !== 1 /* OPEN */) {
        alive = false;
        return;
      }
      socket.send(JSON.stringify(event) + "\n");
    },
    close() {
      alive = false;
      try { socket.close(); } catch { /* ignore */ }
    },
    isAlive() {
      if (socket.readyState !== 1) alive = false;
      return alive;
    },
  };
}

// ── EventStream manager ─────────────────────────────────────────────────────

/**
 * Manages SSE and WebSocket endpoints backed by an EventBus.
 */
export class EventStreamManager {
  readonly bus = new EventBus();
  /** The `/events` streams that are open: written past Fastify, so ended here. */
  private readonly streams = new Set<ServerResponse>();
  /** Set by `end()`: a stream asked for after it is refused, not opened and left. */
  private ended = false;

  /**
   * End every open `/events` stream. A gateway that stops calls it before it
   * closes its server, which waits for every connection: nothing else ends
   * these, so a stop waited for the last listener to leave, and so did a
   * SIGTERM. Each client reads the end of its stream; the WebSockets are
   * closed by their own plugin when the server closes.
   */
  async end(): Promise<void> {
    this.ended = true;
    const open = [...this.streams];
    this.streams.clear();
    await Promise.all(open.map((raw) => new Promise<void>((resolve) => {
      if (raw.destroyed || raw.writableEnded) return resolve();
      raw.once("close", () => resolve());
      // The stream's end is written, then its connection goes: it was kept
      // alive, and a client that holds it would hold the server open.
      raw.end(() => raw.socket?.destroy());
    })));
  }

  /**
   * Register SSE and WebSocket endpoints on the Fastify app.
   *
   * `accepted` is every credential the `/ws` query-string token may equal
   * (avg-qr4.3): the gateway token and the operator key. A WebSocket
   * connection carries the token in the URL, not a header, so this is the
   * one place authentication is a membership check rather than the
   * constant-time comparison `createAuthMiddleware` does — but it accepts
   * the same set that middleware does, so a WS client authenticates with
   * either credential exactly like an HTTP one.
   */
  register(fastify: FastifyInstance, accepted: string[]): void {
    // ── SSE ──────────────────────────────────────────────────────────────

    fastify.get("/events", {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      schema: { description: "Server-Sent Events stream", tags: ["events"] } as any,
    }, async (request, reply) => {
      if (this.ended) {
        const stopping = new GatewayError({ code: ErrorCode.GATEWAY_NOT_READY, message: "The gateway is stopping." });
        return reply.status(stopping.statusCode).send(stopping.toJSON());
      }
      // Written past Fastify, so the headers its hooks set on the reply are
      // carried here: @fastify/cors's answer to this request's origin
      // (Access-Control-Allow-Origin when it is allowed, Vary: Origin) is the
      // one every other route gives (#182).
      for (const [name, value] of Object.entries(reply.getHeaders())) {
        if (value !== undefined) reply.raw.setHeader(name, value);
      }
      reply.raw.writeHead(200, {
        "Content-Type": "text/event-stream",
        "Cache-Control": "no-cache",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });

      const sub = createSSESubscriber(reply.raw);
      this.bus.subscribe(sub);

      // Send initial connection event
      sub.send({
        schema: "gateway-event/v1alpha1",
        id: makeEventId(),
        channel: "workspace",
        type: "connected",
        timestamp: new Date().toISOString(),
        data: { protocol: "sse" },
      });

      // Keep-alive heartbeat
      const heartbeat = setInterval(() => {
        if (!sub.isAlive()) {
          clearInterval(heartbeat);
          return;
        }
        reply.raw.write(`: heartbeat\n\n`);
      }, 30_000);

      this.streams.add(reply.raw);
      request.raw.on("close", () => {
        clearInterval(heartbeat);
        this.bus.unsubscribe(sub);
        this.streams.delete(reply.raw);
      });

      return reply.hijack();
    });

    // ── WebSocket ────────────────────────────────────────────────────────

    fastify.route({
      method: "GET",
      url: "/ws",
      // Asked without an upgrade, /ws answers in the one error shape (ADR-0079);
      // the plugin's own answer was a 404 with an empty body.
      handler: (_request, reply) => refuse(reply, 404, ErrorCode.NOT_FOUND, "/ws answers a WebSocket upgrade only."),
      wsHandler: (socket: WebSocket, req) => {
        const url = new URL(req.url ?? "/", "http://localhost");
        const queryToken = url.searchParams.get("token");

        if (!queryToken || !accepted.includes(queryToken)) {
          socket.send(
            JSON.stringify({
              type: "error",
              error: "UNAUTHORIZED",
              message: "Invalid or missing WebSocket token.",
            }) + "\n",
          );
          socket.close(4001, "Unauthorized");
          return;
        }

        const sub = createWSSubscriber(socket);
        // In the address, not in a message: known before the first event is sent.
        sub.unit = url.searchParams.get("unit") ?? undefined;
        sub.notByAgent = url.searchParams.get("notByAgent") === "true";
        this.bus.subscribe(sub);

        sub.send({
          schema: "gateway-event/v1alpha1",
          id: makeEventId(),
          channel: "workspace",
          type: "connected",
          timestamp: new Date().toISOString(),
          data: { protocol: "websocket" },
        });

        // Ping/pong
        socket.on("message", (raw: Buffer | ArrayBuffer | Buffer[]) => {
          try {
            const data = Buffer.isBuffer(raw) ? raw : Array.isArray(raw) ? Buffer.concat(raw) : Buffer.from(raw);
            const msg = JSON.parse(data.toString());
            if (msg.type === "ping") {
              socket.send(JSON.stringify({ type: "pong" }) + "\n");
            }
            // What is no list of names is passed over: held to, it would fail
            // whoever next says something, a person's comment among them.
            if (msg.type === "subscribe" && Array.isArray(msg.channels) && msg.channels.every((name: unknown) => typeof name === "string")) {
              sub.channels = msg.channels as EventChannel[];
            }
          } catch { /* ignore */ }
        });

        socket.on("close", () => this.bus.unsubscribe(sub));
        socket.on("error", () => this.bus.unsubscribe(sub));
      },
    });
  }
}

// ── Standard event type constants ──────────────────────────────────────────

export const EVENTS = {
  // Pipeline
  STAGE_STARTED:    "stage.started",
  STAGE_COMPLETED:  "stage.completed",
  STAGE_FAILED:     "stage.failed",
  STALE_DETECTED:   "staleness.detected",

  // Pi session
  PI_CONNECTED:     "pi.connected",
  PI_DISCONNECTED:  "pi.disconnected",
  PI_RESPONSE:      "pi.response",

  // Providers
  PROVIDER_JOB_STARTED:   "provider.job.started",
  PROVIDER_JOB_COMPLETED: "provider.job.completed",
  PROVIDER_JOB_FAILED:    "provider.job.failed",

  // Files
  FILE_CHANGED:     "file.changed",
  FILE_DELETED:     "file.deleted",

  // Reviews
  REVIEW_CREATED:   "review.created",
  REVIEW_UPDATED:   "review.updated",
  REVIEW_RESOLVED:  "review.resolved",

  // Connection
  WS_CONNECTED:     "connection.ws.connected",
  WS_DISCONNECTED:  "connection.ws.disconnected",
} as const;

/** Map event type to its category. */
export function eventCategory(type: string): EventCategory {
  if (type.startsWith("stage.") || type.startsWith("staleness.")) return "pipeline";
  if (type.startsWith("pi.")) return "pi";
  if (type.startsWith("provider.")) return "provider";
  if (type.startsWith("file.")) return "file";
  if (type.startsWith("review.")) return "review";
  if (type.startsWith("connection.")) return "connection";
  return "workspace";
}
