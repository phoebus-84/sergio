/**
 * Writing to the agent from the agent bar.
 *
 * The bar is not a chat window. It sends one message about one anchored
 * subject — the open file, the selected stage, or the level you are looking
 * at — and reports what came back. Conversation is not the primary
 * representation of production here; the workbench is, and this is a way to
 * act on it in words.
 *
 * Every send is one `POST …/agent/messages` of the unit's session with the
 * agent (ADR-0064): the gateway records it and hands it over, and says so, or
 * says why the agent did not take it. The bar shows what it said.
 */

import type { AgentMessage, HandedOver, NotHandedOver } from "@studio/contracts/bindings/ts/agent-session.ts";
import { REQUEST_KEY_HEADER, newRequestKey } from "@studio/contracts/src/request-key.mjs";
import { GatewayClientError } from "$contracts/client";
import { getGatewayClient } from "./gateway.svelte.ts";
import type { AgentStatus } from "./studio-store.svelte.ts";

/** What the message is about, so the agent is not guessing which artifact you mean. */
export interface Anchor {
  /** The unit's key, `channel/series/episode`, `_` for a film's level itself; null where there is no unit. */
  unit: string | null;
  /** The open file, relative to the unit's folder. */
  path?: string;
  /** What of the unit, when it is no file: "the cut", "the stage script". */
  about?: string;
  /** Human label shown on the bar's anchor chip. */
  label: string;
}

class AgentStore {
  sending = $state(false);
  /** The agent's name as the gateway reports it: Pi, or Claude (AVG_AGENT_BACKEND). */
  name = $state("Pi");
  #named = false;
  /** The last message sent that had no answer, and the key it was sent with. */
  #unanswered: { path: string; body: string; key: string } | null = null;

  /** Ask the gateway which agent it runs. Once; Pi until it answers. */
  async loadName(): Promise<string> {
    if (!this.#named) {
      this.#named = true;
      try {
        const root = await getGatewayClient().fetchJSON<{ agent?: { label?: string } | null }>("/");
        if (root.agent?.label) this.name = root.agent.label;
      } catch {
        /* An unreachable gateway is reported when a message is sent; asked again next time. */
        this.#named = false;
      }
    }
    return this.name;
  }

  /**
   * Send a message about the current anchor: one request, however often it is
   * pressed while that one is out (null, then: nothing was sent).
   *
   * Returns the status the bar should display, so the caller does not have to
   * duplicate the success and failure wording.
   */
  async steer(text: string, anchor: Anchor): Promise<AgentStatus | null> {
    if (this.sending) return null;
    const guidance = text.trim();
    if (!guidance) return { kind: "idle", text: "Nothing to send" };

    /* The agent has a session per unit. A channel and a series have none, and
       saying so beats dropping the message silently. */
    if (!anchor.unit) {
      return {
        kind: "unavailable",
        text: `${this.name} is written to about a unit: open an episode, a film, a scene or a shot`,
      };
    }

    const message: AgentMessage = {
      text: anchor.about ? `${guidance}\n\n(About ${anchor.about}.)` : guidance,
      ...(anchor.path ? { references: [{ path: anchor.path }] } : {}),
    };
    const [channel, series, episode] = anchor.unit.split("/").map(encodeURIComponent);
    const path = `/api/channels/${channel}/series/${series}/episodes/${episode}/agent/messages`;
    const body = JSON.stringify(message);
    /* The same message sent again after an answer that never came keeps its
       key: the gateway then gives the first one's answer, and the agent does
       not have the work twice (ADR-0103). */
    const key = this.#unanswered?.path === path && this.#unanswered.body === body ? this.#unanswered.key : newRequestKey();
    this.#unanswered = null;

    this.sending = true;
    try {
      await getGatewayClient().fetchJSON<HandedOver>(path, {
        method: "POST",
        headers: { "content-type": "application/json", [REQUEST_KEY_HEADER]: key },
        body,
      });
      return { kind: "working", text: `Handed to ${this.name} · about ${anchor.label}` };
    } catch (err) {
      if (err instanceof GatewayClientError) {
        /* Recorded, and not taken by the agent: the answer says why. */
        const failure = (err.answer as Partial<NotHandedOver> | undefined)?.failure;
        if (failure) return { kind: "error", text: failure.error ?? `${this.name} did not take the message` };
        return { kind: err.status === 503 ? "unavailable" : "error", text: err.message };
      }
      this.#unanswered = { path, body, key };
      return {
        kind: "unavailable",
        text: `The gateway did not answer (${err instanceof Error ? err.message : String(err)}). Send it again: ${this.name} will not have it twice`,
      };
    } finally {
      this.sending = false;
    }
  }
}

export const agent = new AgentStore();

/**
 * Suggestions offered next to the bar.
 *
 * These are starting points for the message, not commands — clicking one fills
 * the input so it can be edited before it is sent. They are keyed by what is
 * actually on screen, because "Trim segment 3" is noise when you are looking at
 * a manifest.
 */
export function suggestionsFor(
  view: string,
  viewer: string | undefined,
  filmLevel?: "film" | "scene" | "shot",
): string[] {
  /* A film's views ask different things of the agent than an episode's: the
     work is shots, cuts and renders at three levels. */
  if (filmLevel && view !== "files") {
    switch (view) {
      case "cut":
        return filmLevel === "shot"
          ? ["Grade this to match the scene", "Trim the head and tail", "Try another take"]
          : filmLevel === "scene"
            ? ["Tighten the cutting", "Lay room tone under the dialogue", "Smooth the cuts with J and L edits"]
            : ["Score this and duck it under dialogue", "Even out the grade across scenes", "Mix to the delivery loudness"];
      case "footage":
        return ["Log these takes and pick the best", "Match the footage to the shot list", "Find archive footage for a missing shot"];
      case "stages":
        return ["Why did this stop?", "Run this level on its own", "Summarise where this stands"];
      default:
        return filmLevel === "shot"
          ? ["Make this shot", "Write its prompt from the plan", "Cut it from the footage"]
          : filmLevel === "scene"
            ? ["Break this scene into shots", "Make every shot that is missing", "Render the scene"]
            : ["Break the screenplay into scenes", "What stands between the film and its render?", "Render everything that is out of date"];
    }
  }
  if (view === "files") {
    switch (viewer) {
      case "image":
        return ["Regenerate without lettering", "Use this style for the next scene"];
      case "audio":
        return ["Try a slower read", "Resynthesise from the current script"];
      case "video":
        return ["Fix the caption overflow", "Rerender only the changed scene"];
      case "text":
      case "markdown":
        return ["Tighten this", "Show what this makes stale"];
      default:
        return ["Explain this file", "Show what depends on it"];
    }
  }
  switch (view) {
    case "stages":
      return ["Why did this stop?", "Rerun what is stale", "Summarise this episode"];
    case "pipeline":
      return ["Generate a pipeline", "Change the visual style"];
    case "storyboard":
      return ["Replace this scene's image", "Restyle the storyboard"];
    case "narration":
      return ["Try a slower read", "Resynthesise the drifted segment"];
    case "audio":
      return ["Lengthen the pauses to the reference", "Join the best parts of two takes", "Put a bed under the voice"];
    case "render":
      return ["Fix the caption overflow", "Rerender only the changed scene"];
    default:
      return ["Start a new series", "Audit brand consistency"];
  }
}
