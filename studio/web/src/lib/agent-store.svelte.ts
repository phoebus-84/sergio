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

/**
 * A message whose answer is not known, as it was first sent. It is sent again
 * only as it is, under its own key, whatever the page shows by then: the
 * gateway then tells the two for one, and the agent does not have the work
 * twice (ADR-0103).
 */
export interface Unanswered {
  key: string;
  unit: string;
  /** What the person wrote. */
  said: string;
  /** What it was about, as the chip said it. */
  label: string;
  /** The request's body, to the letter. */
  body: string;
  /** `lost`: no answer came. `unknown`: the gateway cannot say either. `not-begun`: it says the agent never had it. */
  state: "lost" | "unknown" | "not-begun";
}

/** Where this tab keeps them, so that a reload does not lose their keys. */
export const UNANSWERED_STORAGE = "vs-agent-unanswered";

function readUnanswered(): Unanswered[] {
  try {
    const kept = JSON.parse(sessionStorage.getItem(UNANSWERED_STORAGE) ?? "[]") as unknown;
    return Array.isArray(kept) ? kept.filter((one): one is Unanswered => ["key", "unit", "said", "label", "body", "state"].every((field) => typeof (one as Record<string, unknown> | null)?.[field] === "string")) : [];
  } catch {
    return [];
  }
}

/** Whether a key pressed in the message box sends it. Held down it is one press: a message is paid work. */
export const sendsMessage = (event: Pick<KeyboardEvent, "key" | "shiftKey" | "isComposing" | "repeat">): boolean =>
  event.key === "Enter" && !event.shiftKey && !event.isComposing && !event.repeat;

class AgentStore {
  sending = $state(false);
  /** The agent's name as the gateway reports it: Pi, or Claude (AVG_AGENT_BACKEND). */
  name = $state("Pi");
  #named = false;
  #kept = $state<Unanswered[]>(readUnanswered());
  /** The key of the message being sent: kept from before it goes, and not yet without an answer. */
  #out = $state<string | null>(null);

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

  /** The unit's messages whose answer is not known, oldest first. */
  unanswered(unit: string | null): Unanswered[] {
    return this.#kept.filter((one) => one.unit === unit && one.key !== this.#out);
  }

  #keep(kept: Unanswered[]): void {
    this.#kept = kept;
    try {
      sessionStorage.setItem(UNANSWERED_STORAGE, JSON.stringify(kept));
    } catch {
      /* Kept for as long as the page is there. */
    }
  }

  /** The person has looked, and wants no more of it. */
  forget(key: string): void {
    this.#keep(this.#kept.filter((one) => one.key !== key));
  }

  /**
   * Send a message about the current anchor: one request, however often it is
   * pressed while that one is out (null, then: nothing was sent). The words
   * of a message of the unit that had no answer are that message.
   *
   * Returns the status the bar should display, so the caller does not have to
   * duplicate the success and failure wording.
   */
  async steer(text: string, anchor: Anchor): Promise<AgentStatus | null> {
    if (this.sending) return null;
    const said = text.trim();
    if (!said) return { kind: "idle", text: "Nothing to send" };

    /* The agent has a session per unit. A channel and a series have none, and
       saying so beats dropping the message silently. */
    if (!anchor.unit) {
      return {
        kind: "unavailable",
        text: `${this.name} is written to about a unit: open an episode, a film, a scene or a shot`,
      };
    }

    const message: AgentMessage = {
      text: anchor.about ? `${said}\n\n(About ${anchor.about}.)` : said,
      ...(anchor.path ? { references: [{ path: anchor.path }] } : {}),
    };
    const body = JSON.stringify(message);
    const first = this.#kept.find((one) => one.unit === anchor.unit && one.said === said);
    if (!first) return this.#send({ key: newRequestKey(), unit: anchor.unit, said, label: anchor.label, body, state: "lost" });
    const status = await this.#send(first);
    /* Meant for what is open now, perhaps: that these words went as they first were is said, never passed over. */
    return status.kind === "working" && first.body !== body
      ? { kind: "working", text: `${this.name} has the message that had no answer, about ${first.label}, as it was first sent. For the same words about ${anchor.label}, write them again` }
      : status;
  }

  /** Send a message that had no answer again, as it was first sent. */
  async sendAgain(key: string): Promise<AgentStatus | null> {
    const first = this.#kept.find((one) => one.key === key);
    return this.sending || !first ? null : this.#send(first);
  }

  /** Send its words as another message: the agent can then have them twice, and only a person who asks for this has it done. */
  async sendAsNew(key: string): Promise<AgentStatus | null> {
    const first = this.#kept.find((one) => one.key === key);
    if (this.sending || !first) return null;
    this.forget(key);
    return this.#send({ ...first, key: newRequestKey(), state: "lost" });
  }

  async #send(message: Unanswered): Promise<AgentStatus> {
    const { key, unit, body, label } = message;
    const known = (state: Unanswered["state"]) => this.#keep(this.#kept.map((one) => (one.key === key ? { ...one, state } : one)));
    const [channel, series, episode] = unit.split("/").map(encodeURIComponent);
    this.sending = true;
    this.#out = key;
    /* Kept before it goes: a page reloaded meanwhile still has its key. */
    const sentBefore = this.#kept.some((one) => one.key === key);
    if (!sentBefore) this.#keep([...this.#kept, message]);
    try {
      await getGatewayClient().fetchJSON<HandedOver>(`/api/channels/${channel}/series/${series}/episodes/${episode}/agent/messages`, {
        method: "POST",
        headers: { "content-type": "application/json", [REQUEST_KEY_HEADER]: key },
        body,
      });
      this.forget(key);
      return { kind: "working", text: `Handed to ${this.name} · about ${label}` };
    } catch (err) {
      const refusal = err instanceof GatewayClientError ? err : null;
      /* Recorded, and not taken by the agent: the answer says why. */
      const failure = (refusal?.answer as Partial<NotHandedOver> | undefined)?.failure;
      if (failure) {
        this.forget(key);
        return { kind: "error", text: failure.error ?? `${this.name} did not take the message` };
      }
      /* What became of the key (ADR-0124); a gateway that does not say it holds it. */
      const held = refusal?.details?.requestKey;
      if (refusal?.code === "REQUEST_KEY_LET_GO" || (refusal?.code === "REQUEST_KEY_UNANSWERED" && (held === "freed" || refusal.details?.work === "not-begun"))) {
        known("not-begun");
        return { kind: "error", text: `${this.name} never had this message: the gateway let it go before handing it over. Send it as a new message` };
      }
      if (refusal?.code === "REQUEST_KEY_ANSWER_NOT_KEPT") {
        this.forget(key);
        return { kind: "working", text: `${this.name} already has this message · about ${label}` };
      }
      if (refusal?.code === "REQUEST_KEY_UNANSWERED" || (held === "kept" && refusal?.code !== "REQUEST_KEY_AT_WORK")) {
        known("unknown");
        return {
          kind: "error",
          text: `It is not known whether ${this.name} has this message: the gateway failed before it could say. Look at the conversation, and at what changed here, before you send it as a new message: ${this.name} may then have it twice`,
        };
      }
      /* Refused with nothing started: the next press is a new message. One the gateway did not look at (a
         credential) says nothing of a first sending whose answer was lost: that keeps its key. */
      if (refusal && (held === "freed" || held === "not-taken")) {
        if (held === "freed" || !sentBefore) this.forget(key);
        return { kind: refusal.status === 503 ? "unavailable" : "error", text: refusal.message };
      }
      known("lost");
      return {
        kind: "unavailable",
        text: `The gateway did not say whether it has this message (${err instanceof Error ? err.message : String(err)}). Send it again: ${this.name} will not have it twice`,
      };
    } finally {
      this.sending = false;
      this.#out = null;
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
