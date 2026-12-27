import { describe, expect, it } from "vitest";
import { processGatewayEvent, reviewWords } from "../src/rpc-hardening.js";

interface Update {
  type: string;
  message: string;
  author?: string;
}

function run(event: {
  channel: string;
  type: string;
  data: Record<string, unknown>;
}): Update[] {
  const updates: Update[] = [];
  processGatewayEvent(event, (update) => updates.push(update));
  return updates;
}

describe("the words a review is told to the agent with", () => {
  it("a thread, whose opener the event does not say, is not called the operator's; an answer of theirs is", () => {
    const opened = reviewWords({ type: "review-new", message: "New review thread on \"scene-2\"" });
    expect(opened).toContain("scene-2");
    expect(opened).toMatch(/if you opened it yourself, there is nothing to answer/);
    expect(opened).not.toMatch(/operator's feedback/);
    expect(reviewWords({ type: "review-reply", message: "New operator comment in review thread", author: "operator" })).toMatch(/respond to the operator's feedback/);
    expect(reviewWords({ type: "review-reply", message: "New pi comment in review thread", author: "pi" })).toBeNull();
    expect(reviewWords({ type: "file-change", message: "x" })).toBeNull();
  });
});

describe("review event notification gating", () => {
  it("notifies on thread creation", () => {
    const updates = run({
      channel: "review",
      type: "thread-created",
      data: { anchor: "render/render-002.mp4" },
    });
    expect(updates).toHaveLength(1);
    expect(updates[0]!.type).toBe("review-new");
  });

  it("notifies on operator comments", () => {
    const updates = run({
      channel: "review",
      type: "message-added",
      data: { threadId: "t1", messageId: "m1", author: "operator" },
    });
    expect(updates).toHaveLength(1);
    expect(updates[0]!.type).toBe("review-reply");
    expect(updates[0]!.author).toBe("operator");
  });

  it("emits but flags non-operator (pi) comments so the notify layer can suppress the turn", () => {
    const updates = run({
      channel: "review",
      type: "message-added",
      data: { threadId: "t1", messageId: "m1", author: "pi" },
    });
    expect(updates).toHaveLength(1);
    expect(updates[0]!.type).toBe("review-reply");
    expect(updates[0]!.author).toBe("pi");
  });

  it("tolerates a missing author", () => {
    const updates = run({
      channel: "review",
      type: "message-added",
      data: { threadId: "t1", messageId: "m1" },
    });
    expect(updates[0]!.author).toBe("unknown");
  });
});
