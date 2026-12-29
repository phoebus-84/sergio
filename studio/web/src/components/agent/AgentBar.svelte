<script lang="ts">
  /**
   * Write to the agent about whatever is on screen.
   *
   * The anchor chip is the point: the message carries what it is about, so
   * "make it slower" does not have to be re-explained. Suggestions fill the
   * input rather than firing immediately — they are openings, not commands, and
   * an accidental click should not start work that costs money.
   */
  import { agent, sendsMessage, suggestionsFor, type Anchor, type Unanswered } from "$lib/agent-store.svelte.ts";
  import { studio, type AgentStatus } from "$lib/studio-store.svelte.ts";
  import { library } from "$lib/library-store.svelte.ts";
  import { episode } from "$lib/episode-store.svelte.ts";
  import { files } from "$lib/files-store.svelte.ts";

  /** What the message is about: the unit whose session takes it, what of it, and the words the chip shows. */
  const anchor = $derived.by((): Anchor => {
    /* In a film every level is a unit the agent can be written to about: the
       film and a scene are addressed like a shot, with `_` for the level itself. */
    const film = library.filmUnit;
    const unit = film ? `${film.film}/${film.scene}/${film.shot}` : library.selectedEpisode;
    if (studio.view === "files" && files.selectedPath) {
      return { unit, path: files.selectedPath, label: files.selectedPath };
    }
    if (film) {
      const name = film.level === "film" ? film.film : film.level === "scene" ? film.scene : film.shot;
      const stage = studio.view === "stages" ? episode.selectedStageId : null;
      const what = studio.view === "cut" ? "cut" : stage;
      return {
        unit,
        ...(what ? { about: studio.view === "cut" ? "the cut" : `the stage ${what}` } : {}),
        label: `${film.level} · ${name}${what ? ` · ${what}` : ""}`,
      };
    }
    if (unit) {
      const stage = episode.selectedStageId;
      const name = unit.split("/").pop() ?? unit;
      return { unit, ...(stage ? { about: `the stage ${stage}` } : {}), label: stage ? `${name} · ${stage}` : name };
    }
    if (library.selectedSeries) {
      const { channel, series } = library.selectedSeries;
      return { unit: null, label: `series · ${channel}/${series}` };
    }
    if (library.selectedChannel) {
      return { unit: null, label: `channel · ${library.selectedChannel}` };
    }
    return { unit: null, label: "nothing selected" };
  });

  const suggestions = $derived(
    suggestionsFor(studio.view, files.selectedPresentation?.viewer, library.filmUnit?.level),
  );

  /* The gateway says which agent is behind the bar; Pi until it answers. */
  $effect(() => {
    void agent.loadName().then((name) => {
      if (studio.agentStatus.kind === "idle" && studio.agentStatus.text === "Pi is idle") {
        studio.agentStatus = { kind: "idle", text: `${name} is idle` };
      }
    });
  });

  async function send() {
    if (agent.sending) return;
    const text = studio.agentDraft;
    studio.agentStatus = { kind: "working", text: "Sending…" };
    const result = await agent.steer(text, anchor);
    if (!result) return;
    studio.agentStatus = result;
    /* Only clear the draft when it actually went somewhere — otherwise the
       message the creator typed would vanish along with the failure. */
    if (result.kind === "working" && studio.agentDraft === text) studio.agentDraft = "";
  }

  function onKeydown(event: KeyboardEvent) {
    if (event.key === "Enter" && !event.shiftKey && !event.isComposing) event.preventDefault();
    if (sendsMessage(event)) void send();
  }

  const unanswered = $derived(agent.unanswered(anchor.unit));

  /** One of the buttons beside a message that had no answer. */
  async function settle(message: Unanswered, act: () => Promise<AgentStatus | null>) {
    if (agent.sending) return;
    studio.agentStatus = { kind: "working", text: "Sending…" };
    const result = await act();
    if (!result) return;
    studio.agentStatus = result;
    if (result.kind === "working" && studio.agentDraft.trim() === message.said) studio.agentDraft = "";
  }
</script>

<div class="agent-bar" class:collapsed={studio.agentBarCollapsed}>
  <div class="agent-context">
    <span class="agent-anchor" title={anchor.label}>about {anchor.label}</span>
    <span class="agent-status" data-kind={studio.agentStatus.kind} role="status">
      {studio.agentStatus.text}
    </span>

    {#if !studio.agentBarCollapsed}
      <div class="agent-suggestions">
        {#each suggestions as suggestion (suggestion)}
          <button class="agent-chip" onclick={() => (studio.agentDraft = suggestion)}>
            {suggestion}
          </button>
        {/each}
      </div>
    {/if}

    <!-- Folded, the bar is one line: what a message would be about and what
         the agent is doing. The room goes back to the work. -->
    <button
      class="agent-fold"
      aria-expanded={!studio.agentBarCollapsed}
      aria-label={studio.agentBarCollapsed ? `Open the message box to ${agent.name}` : "Fold the message box away"}
      title={studio.agentBarCollapsed ? `Write to ${agent.name}` : "Fold away"}
      onclick={() => studio.toggleAgentBar()}
    >{studio.agentBarCollapsed ? `Ask ${agent.name} ▴` : "▾"}</button>
  </div>

  {#if unanswered.length > 0}
    <ul class="agent-unanswered" aria-label="Messages without an answer" hidden={studio.agentBarCollapsed}>
      {#each unanswered as message (message.key)}
        <li>
          <span class="agent-unanswered-said" title={message.said}>“{message.said}” · about {message.label}</span>
          <span>{message.state === "lost" ? "no answer came" : message.state === "unknown" ? `not known whether ${agent.name} has it` : `${agent.name} never had it`}</span>
          {#if message.state === "lost"}
            <button class="agent-chip" disabled={agent.sending} onclick={() => settle(message, () => agent.sendAgain(message.key))}>Send again</button>
          {/if}
          <button class="agent-chip" disabled={agent.sending} onclick={() => settle(message, () => agent.sendAsNew(message.key))}>Send as a new message</button>
          <button class="agent-chip" onclick={() => agent.forget(message.key)}>Dismiss</button>
        </li>
      {/each}
    </ul>
  {/if}

  <div class="agent-input-row" hidden={studio.agentBarCollapsed}>
    <input
      type="text"
      class="agent-input"
      placeholder="Ask {agent.name} to change this, or describe what is wrong…"
      aria-label="Message to {agent.name} about {anchor.label}"
      bind:value={studio.agentDraft}
      onkeydown={onKeydown}
    />
    <button
      class="agent-send"
      onclick={send}
      disabled={agent.sending || studio.agentDraft.trim().length === 0}
    >
      {agent.sending ? "Sending…" : "Send"}
    </button>
  </div>
</div>

<style>
  .agent-bar {
    border-top: 1px solid var(--vs-border);
    background: var(--vs-bg-surface);
    padding: var(--vs-space-2) var(--vs-space-3);
    flex-shrink: 0;
  }

  .agent-context {
    display: flex;
    align-items: center;
    gap: var(--vs-space-2);
    padding-bottom: 7px;
    overflow: hidden;
  }

  .agent-anchor {
    display: flex;
    align-items: center;
    padding: 2px var(--vs-space-2);
    border: 1px solid var(--vs-accent-subtle);
    background: var(--vs-accent-subtle);
    border-radius: 999px;
    font-size: var(--vs-text-xs);
    color: var(--vs-accent-strong);
    white-space: nowrap;
    max-width: 40ch;
    overflow: hidden;
    text-overflow: ellipsis;
    flex-shrink: 0;
  }

  .agent-status {
    font-size: var(--vs-text-xs);
    color: var(--vs-text-tertiary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    /* What the agent is doing is read before a suggestion is: the chips
       scroll, the status keeps its words. */
    flex: 0 1 auto;
    min-width: min(18ch, 40%);
  }

  /* A failure to reach Pi is not a neutral status line. */
  .agent-status[data-kind="unavailable"],
  .agent-status[data-kind="error"] {
    color: var(--vs-state-blocked);
  }

  .agent-status[data-kind="working"] {
    color: var(--vs-state-running);
  }

  .agent-suggestions {
    display: flex;
    gap: var(--vs-space-1);
    margin-left: auto;
    min-width: 0;
    overflow-x: auto;
  }

  .agent-chip {
    padding: 2px 9px;
    background: none;
    border: 1px solid var(--vs-border);
    border-radius: 999px;
    color: var(--vs-text-secondary);
    font: inherit;
    font-size: var(--vs-text-xs);
    cursor: pointer;
    white-space: nowrap;
  }

  .agent-bar.collapsed {
    padding-top: 5px;
    padding-bottom: 5px;
  }

  .agent-bar.collapsed .agent-context {
    padding-bottom: 0;
  }

  .agent-unanswered {
    list-style: none;
    margin: 0;
    padding: 0 0 7px;
    font-size: var(--vs-text-xs);
    color: var(--vs-state-blocked);
  }

  .agent-unanswered[hidden] {
    display: none;
  }

  .agent-unanswered li {
    display: flex;
    align-items: center;
    gap: var(--vs-space-2);
    padding: 2px 0;
  }

  .agent-unanswered-said {
    color: var(--vs-text-secondary);
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    min-width: 0;
  }

  .agent-unanswered li > :not(.agent-unanswered-said) {
    flex-shrink: 0;
  }

  .agent-input-row[hidden] {
    display: none;
  }

  .agent-fold {
    flex-shrink: 0;
    padding: 2px var(--vs-space-2);
    background: none;
    border: 1px solid transparent;
    border-radius: var(--vs-radius-sm);
    color: var(--vs-text-tertiary);
    font: inherit;
    font-size: var(--vs-text-xs);
    cursor: pointer;
    white-space: nowrap;
  }

  .agent-bar.collapsed .agent-fold {
    margin-left: auto;
    border-color: var(--vs-border);
    color: var(--vs-text-secondary);
  }

  .agent-fold:hover {
    background: var(--vs-bg-hover);
    color: var(--vs-text-primary);
  }

  .agent-fold:focus-visible {
    outline: 2px solid var(--vs-border-focus);
    outline-offset: 1px;
  }

  .agent-chip:hover {
    border-color: var(--vs-text-disabled);
    color: var(--vs-text-primary);
  }

  .agent-input-row {
    display: flex;
    gap: var(--vs-space-2);
    align-items: center;
  }

  .agent-input {
    flex: 1;
    padding: var(--vs-space-2);
    background: var(--vs-bg-inset);
    border: 1px solid var(--vs-border);
    border-radius: var(--vs-radius-lg);
    color: var(--vs-text-primary);
    font: inherit;
    font-size: var(--vs-text-sm);
    outline: none;
  }

  .agent-input:focus {
    border-color: var(--vs-border-focus);
  }

  .agent-send {
    padding: var(--vs-space-2) var(--vs-space-4);
    background: var(--vs-accent);
    border: none;
    border-radius: var(--vs-radius-lg);
    color: var(--vs-accent-text);
    font: inherit;
    font-size: var(--vs-text-sm);
    font-weight: var(--vs-font-weight-semibold);
    cursor: pointer;
  }

  .agent-send:hover:not(:disabled) {
    background: var(--vs-accent-hover);
  }

  .agent-send:disabled {
    opacity: 0.5;
    cursor: default;
  }
</style>
