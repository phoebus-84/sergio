// ---------------------------------------------------------------------------
// Review thread routes
// ---------------------------------------------------------------------------
// Anchored review threads: operators and Pi exchange structured feedback
// on artifacts, scene plans, renders, etc. Each thread is keyed by an
// anchor (e.g., "script/scene-3") and stored as a JSONL file.
// ---------------------------------------------------------------------------

import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import * as fs from "node:fs/promises";
import { existsSync } from "node:fs";
import * as path from "node:path";
import { episodePath } from "@studio/contracts/src/layout.mjs";
import { EventBus, asAgents, createEvent, type GatewayEvent } from "../events/bus.js";
import { ErrorCode, refuse } from "../errors/index.js";
import { workStarts } from "../requests/keys.js";
import { missingIn } from "../workspace/filesystem-service.js";
import type { ReviewMessage, ReviewMessageAdded, ReviewThread, ReviewThreadList } from "@studio/contracts/bindings/ts/review-thread.ts";
import { validateReviewThread } from "@studio/contracts/src/review-thread.mjs";
import { inOneGo } from "@studio/contracts/src/doors.mjs";
import { putFile } from "@studio/contracts/src/guarded-write.mjs";
import { PathRefused, writePlaceSync } from "@studio/contracts/src/write-place.mjs";

// ── Types ───────────────────────────────────────────────────────────────────

interface ReviewRouteOptions {
  root: string;
  bus?: EventBus;
}

// A thread is the contracts' ReviewThread (review-thread.schema.json, ADR-0080):
// what is stored is what is served, so its types are the bindings generated
// from the schema, and test/review-thread-answers.test.ts holds every answer
// of these routes to it (#187).
export type { ReviewMessage, ReviewThread };

/** A thread as its file holds it: read and written whole, so a field the contract does not name is kept on disk. */
type StoredThread = ReviewThread & Record<string, unknown>;

/**
 * The thread a stored file holds, as the contract has it: the fields it names
 * and no other, or null when the file is not a thread (#187). A thread the
 * gateway wrote, now or before, is one; a file written by hand may not be.
 */
function served(stored: unknown): ReviewThread | null {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return null;
  const raw = stored as Record<string, unknown>;
  const thread = {
    id: raw.id,
    anchor: raw.anchor,
    episodeSlug: raw.episodeSlug,
    messages: Array.isArray(raw.messages) ? raw.messages.map(messageOf) : raw.messages,
    createdAt: raw.createdAt,
    updatedAt: raw.updatedAt,
  };
  return validateReviewThread("ReviewThread", thread).length === 0 ? (thread as ReviewThread) : null;
}

/** A message as the contract has it: the fields it names, those the file has. */
function messageOf(stored: unknown): unknown {
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) return stored;
  const raw = stored as Record<string, unknown>;
  const message: Record<string, unknown> = { id: raw.id, author: raw.author, body: raw.body, timestamp: raw.timestamp };
  if (raw.status !== undefined) message.status = raw.status;
  if (raw.agentStatus !== undefined) message.agentStatus = raw.agentStatus;
  return message;
}

/** A thread's file that is there and holds no thread: answered as one that cannot be read. */
class NotAThread extends Error {}

/** A thread's file, as it holds it and as the contract has it; NotAThread when it holds none. */
async function readThread(filePath: string): Promise<{ stored: StoredThread; thread: ReviewThread }> {
  const stored = JSON.parse(await fs.readFile(filePath, "utf-8")) as StoredThread;
  const thread = served(stored);
  if (!thread) throw new NotAThread(`${path.basename(filePath)} is not a review thread`);
  return { stored, thread };
}

// ── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Where an episode's review threads live: `reviews/` inside the episode.
 *
 * These paths used to be joined by hand as `<root>/<channel>/<series>/<episode>`
 * — layout 1 — so every thread written since the library moved to layout 2
 * landed in a directory beside the channel's own files, outside the episode it
 * was about, where nothing that reads an episode would find it. The layout
 * module is the one place that knows where an episode is; in a film the same
 * three positions name a shot, a scene or the film (ADR-0050).
 */
function threadsDir(root: string, channel: string, series: string, episode: string): string {
  return path.join(episodePath(root, channel, series, episode), "reviews");
}

/** Where threads were written before: read, so that none is lost, and never written again. */
function legacyThreadsDir(root: string, channel: string, series: string, episode: string): string {
  return path.join(root, channel, series, episode, "reviews");
}

/** A thread's file: in the episode, unless it exists only where threads used to be written. */
export function threadFilePath(root: string, channel: string, series: string, episode: string, threadId: string): string {
  const current = path.join(threadsDir(root, channel, series, episode), `${threadId}.json`);
  const legacy = path.join(legacyThreadsDir(root, channel, series, episode), `${threadId}.json`);
  return existsSync(current) || !existsSync(legacy) ? current : legacy;
}

/** Whether a thread's file, in the episode's folder or where threads used to be, is really elsewhere (ADR-0104). */
function leadsOut(filePath: string): boolean {
  try {
    writePlaceSync(path.dirname(path.dirname(filePath)), path.dirname(path.dirname(filePath)), filePath);
    return false;
  } catch (error) {
    if (error instanceof PathRefused) return true;
    throw error;
  }
}

const refuseLinked = (reply: FastifyReply) => refuse(reply, 409, "outside", "the episode's reviews lead out of it through a symbolic link: nothing is written there");

/**
 * Whose the words of a request are: a person's with the operator's key, the
 * agent's with the gateway's token. What the body says of it is not read.
 */
const authorOf = (request: Pick<FastifyRequest, "principal">): ReviewMessage["author"] => (request.principal === "operator" ? "operator" : "pi");

/** The event of what a request wrote, marked as the agent's when it is: a thread, which does not say it, and a reply alike. */
const eventOf = (request: Pick<FastifyRequest, "principal">, event: GatewayEvent): GatewayEvent => (authorOf(request) === "pi" ? asAgents(event) : event);

function makeId(): string {
  return `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

// ── Routes ───────────────────────────────────────────────────────────────────

export function registerReviewRoutes(
  app: FastifyInstance,
  options: ReviewRouteOptions,
): void {
  const { root, bus } = options;

  // ── GET /api/channels/:c/series/:s/episodes/:e/reviews ──────────────

  app.get("/api/channels/:channel/series/:series/episodes/:episode/reviews", {
    schema: {
      description: "List all review threads for an episode.",
      tags: ["reviews"],
      params: {
        type: "object",
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
        },
        required: ["channel", "series", "episode"],
      },
    },
  }, async (request: FastifyRequest<{
    Params: { channel: string; series: string; episode: string };
  }>, reply: FastifyReply) => {
    const { channel, series, episode } = request.params;
    const threads: ReviewThread[] = [];
    const seen = new Set<string>();
    // The episode's own threads, then any written where they used to go.
    for (const dir of [threadsDir(root, channel!, series!, episode!), legacyThreadsDir(root, channel!, series!, episode!)]) {
      let files: string[];
      try {
        files = await fs.readdir(dir);
      } catch (e: any) {
        if (e.code === "ENOENT" || e.code === "ENOTDIR") continue;
        request.log.error({ err: e }, "reviews could not be listed");
        return refuse(reply, 500, ErrorCode.INTERNAL, "The episode's reviews could not be listed.");
      }
      for (const file of files) {
        if (!file.endsWith(".json") || seen.has(file)) continue;
        try {
          // The episode's reviews/ also holds other records: a file that is
          // not a thread is not one of the list (#187).
          const thread = served(JSON.parse(await fs.readFile(path.join(dir, file), "utf-8")));
          if (!thread) continue;
          seen.add(file);
          threads.push(thread);
        } catch {
          // Skip corrupt files
        }
      }
    }
    const answer: ReviewThreadList = { threads };
    return reply.send(answer);
  });

  // ── GET /api/channels/:c/series/:s/episodes/:e/reviews/:id ──────────

  app.get("/api/channels/:channel/series/:series/episodes/:episode/reviews/:threadId", {
    schema: {
      description: "Get a single review thread.",
      tags: ["reviews"],
      params: {
        type: "object",
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
          threadId: { type: "string" },
        },
        required: ["channel", "series", "episode", "threadId"],
      },
    },
  }, async (request: FastifyRequest<{
    Params: { channel: string; series: string; episode: string; threadId: string };
  }>, reply: FastifyReply) => {
    const { channel, series, episode, threadId } = request.params;
    const filePath = threadFilePath(root, channel!, series!, episode!, threadId!);

    try {
      const { thread: answer } = await readThread(filePath);
      return reply.send(answer);
    } catch (e: any) {
      if (e.code === "ENOENT") {
        return refuse(reply, 404, ErrorCode.THREAD_NOT_FOUND, `No review thread ${threadId} in this episode.`, { threadId });
      }
      request.log.error({ err: e }, "review thread could not be read");
      return refuse(reply, 500, ErrorCode.INTERNAL, `The review thread ${threadId} could not be read.`, { threadId });
    }
  });

  // ── POST /api/channels/:c/series/:s/episodes/:e/reviews ─────────────

  app.post("/api/channels/:channel/series/:series/episodes/:episode/reviews", {
    schema: {
      description: "Create a new review thread.",
      tags: ["reviews"],
      params: {
        type: "object",
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
        },
        required: ["channel", "series", "episode"],
      },
      body: {
        type: "object",
        properties: {
          anchor: { type: "string" },
          body: { type: "string" },
        },
        required: ["anchor"],
      },
    },
  }, async (request: FastifyRequest<{
    Params: { channel: string; series: string; episode: string };
    Body: { anchor: string; body?: string };
  }>, reply: FastifyReply) => {
    const { channel, series, episode } = request.params;
    // A thread is opened on an episode that is there: it made the episode (#200).
    const missing = await missingIn([root], { channel, series, episode });
    if (missing) return refuse(reply, 404, missing.code, missing.message, missing.details);
    const { anchor, body } = request.body;
    const threadId = `review-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const now = new Date().toISOString();

    const messages: ReviewMessage[] = [];
    if (body && body.trim()) {
      messages.push({
        id: makeId(),
        author: authorOf(request),
        body,
        timestamp: now,
        status: "open",
      });
    }

    const thread: ReviewThread = {
      id: threadId,
      anchor,
      episodeSlug: `${channel}/${series}/${episode}`,
      messages,
      createdAt: now,
      updatedAt: now,
    };

    const filePath = threadFilePath(root, channel!, series!, episode!, threadId);
    await workStarts(request);
    if (leadsOut(filePath)) return refuseLinked(reply);
    await inOneGo(root, () => putFile(filePath, JSON.stringify(thread, null, 2), { own: "review-thread" }));

    if (bus) {
      bus.publish(eventOf(request, createEvent(
        "review",
        "thread-created",
        { threadId, anchor },
        `${channel}/${series}/${episode}`,
      )));
    }

    return reply.status(201).send(served(thread));
  });

  // ── POST /api/channels/:c/series/:s/episodes/:e/reviews/:id/messages ─

  app.post("/api/channels/:channel/series/:series/episodes/:episode/reviews/:threadId/messages", {
    schema: {
      description: "Add a message to a review thread.",
      tags: ["reviews"],
      params: {
        type: "object",
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
          threadId: { type: "string" },
        },
        required: ["channel", "series", "episode", "threadId"],
      },
      body: {
        type: "object",
        properties: {
          author: { description: "Ignored: a message is of whoever's credential sent it." },
          body: { type: "string" },
          status: { type: "string", enum: ["open", "resolved", "wont-fix", "acknowledged"] },
          agentStatus: { type: "string", enum: ["thinking", "executing", "waiting", "done"] },
        },
        required: ["body"],
      },
    },
  }, async (request: FastifyRequest<{
    Params: { channel: string; series: string; episode: string; threadId: string };
    Body: { body: string; status?: string; agentStatus?: string };
  }>, reply: FastifyReply) => {
    const { channel, series, episode, threadId } = request.params;
    const { body, status, agentStatus } = request.body;
    const author = authorOf(request);

    const filePath = threadFilePath(root, channel!, series!, episode!, threadId!);

    let thread: StoredThread;
    try {
      await readThread(filePath);
      await workStarts(request);
      // Read again, and written with nothing awaited between.
      thread = (await readThread(filePath)).stored;
    } catch (e: any) {
      if (e.code === "ENOENT") {
        return refuse(reply, 404, ErrorCode.THREAD_NOT_FOUND, `No review thread ${threadId} in this episode.`, { threadId });
      }
      request.log.error({ err: e }, "review thread could not be read");
      return refuse(reply, 500, ErrorCode.INTERNAL, `The review thread ${threadId} could not be read.`, { threadId });
    }

    const message: ReviewMessage = {
      id: makeId(),
      author,
      body,
      timestamp: new Date().toISOString(),
      status: status as ReviewMessage["status"],
      agentStatus: agentStatus as ReviewMessage["agentStatus"],
    };

    thread.messages.push(message);
    thread.updatedAt = new Date().toISOString();
    if (leadsOut(filePath)) return refuseLinked(reply);
    await inOneGo(root, () => putFile(filePath, JSON.stringify(thread, null, 2), { own: "review-thread" }));

    if (bus) {
      bus.publish(eventOf(request, createEvent(
        "review",
        "message-added",
        { threadId, messageId: message.id, author },
        `${channel}/${series}/${episode}`,
      )));
    }

    const answer: ReviewMessageAdded = { thread: served(thread)!, message: messageOf(message) as ReviewMessage };
    return reply.status(201).send(answer);
  });

  // ── PATCH /api/channels/:c/series/:s/episodes/:e/reviews/:id/messages/:mid ─

  app.patch("/api/channels/:channel/series/:series/episodes/:episode/reviews/:threadId/messages/:messageId", {
    schema: {
      description: "Update where a message stands, or its words, which only its author changes.",
      tags: ["reviews"],
      params: {
        type: "object",
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
          threadId: { type: "string" },
          messageId: { type: "string" },
        },
        required: ["channel", "series", "episode", "threadId", "messageId"],
      },
      body: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["open", "resolved", "wont-fix", "acknowledged"] },
          agentStatus: { type: "string", enum: ["thinking", "executing", "waiting", "done"] },
          body: { type: "string" },
        },
      },
    },
  }, async (request: FastifyRequest<{
    Params: { channel: string; series: string; episode: string; threadId: string; messageId: string };
    Body: { status?: string; agentStatus?: string; body?: string };
  }>, reply: FastifyReply) => {
    const { channel, series, episode, threadId, messageId } = request.params;

    const filePath = threadFilePath(root, channel!, series!, episode!, threadId!);

    let thread: StoredThread;
    try {
      thread = (await readThread(filePath)).stored;
    } catch (e: any) {
      if (e.code === "ENOENT") {
        return refuse(reply, 404, ErrorCode.THREAD_NOT_FOUND, `No review thread ${threadId} in this episode.`, { threadId });
      }
      request.log.error({ err: e }, "review thread could not be read");
      return refuse(reply, 500, ErrorCode.INTERNAL, `The review thread ${threadId} could not be read.`, { threadId });
    }

    const msgIdx = thread.messages.findIndex((m) => m.id === messageId);
    if (msgIdx === -1) {
      return refuse(reply, 404, ErrorCode.MESSAGE_NOT_FOUND, `No message ${messageId} in the review thread ${threadId}.`, { threadId, messageId });
    }

    // Refused whole, before anything is changed: a message's words stay its author's.
    const { author } = thread.messages[msgIdx]!;
    if (request.body.body && author !== authorOf(request)) {
      return refuse(reply, 403, ErrorCode.NOT_THE_AUTHOR,
        `The message ${messageId} is ${author === "operator" ? "a person's" : "the agent's"}, and only its author changes its words: answer it with a message of your own. Nothing was changed.`,
        { threadId, messageId });
    }

    if (request.body.status) thread.messages[msgIdx]!.status = request.body.status as ReviewMessage["status"];
    if (request.body.agentStatus) thread.messages[msgIdx]!.agentStatus = request.body.agentStatus as ReviewMessage["agentStatus"];
    if (request.body.body) thread.messages[msgIdx]!.body = request.body.body;
    thread.updatedAt = new Date().toISOString();

    if (leadsOut(filePath)) return refuseLinked(reply);
    await inOneGo(root, () => putFile(filePath, JSON.stringify(thread, null, 2), { own: "review-thread" }));

    if (bus) {
      bus.publish(createEvent(
        "review",
        "message-updated",
        { threadId, messageId },
        `${channel}/${series}/${episode}`,
      ));
    }

    return reply.send(served(thread));
  });

  // ── PATCH thread-level resolve ─────────────────────────────────────

  app.patch("/api/channels/:channel/series/:series/episodes/:episode/reviews/:threadId/resolve", {
    schema: {
      description: "Resolve an entire review thread.",
      tags: ["reviews"],
      params: {
        type: "object",
        properties: {
          channel: { type: "string" },
          series: { type: "string" },
          episode: { type: "string" },
          threadId: { type: "string" },
        },
        required: ["channel", "series", "episode", "threadId"],
      },
    },
  }, async (request: FastifyRequest<{
    Params: { channel: string; series: string; episode: string; threadId: string };
  }>, reply: FastifyReply) => {
    const { channel, series, episode, threadId } = request.params;
    const filePath = threadFilePath(root, channel!, series!, episode!, threadId!);

    let thread: StoredThread;
    try {
      thread = (await readThread(filePath)).stored;
    } catch (e: any) {
      if (e.code === "ENOENT") return refuse(reply, 404, ErrorCode.THREAD_NOT_FOUND, `No review thread ${threadId} in this episode.`, { threadId });
      request.log.error({ err: e }, "review thread could not be read");
      return refuse(reply, 500, ErrorCode.INTERNAL, `The review thread ${threadId} could not be read.`, { threadId });
    }

    // Mark all messages as resolved
    for (const msg of thread.messages) {
      msg.status = "resolved";
    }
    thread.updatedAt = new Date().toISOString();
    if (leadsOut(filePath)) return refuseLinked(reply);
    await inOneGo(root, () => putFile(filePath, JSON.stringify(thread, null, 2), { own: "review-thread" }));

    if (bus) {
      bus.publish(createEvent("review", "thread-resolved", { threadId }, `${channel}/${series}/${episode}`));
    }

    return reply.send(served(thread));
  });
}
