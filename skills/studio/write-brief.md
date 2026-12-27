---
name: write-brief
version: "0.1.0"
description: Research a video topic and produce a structured creative brief
inputs:
  - name: topic
    type: string
    description: The topic to create a brief for
  - name: audience
    type: string
    description: Target audience description
  - name: duration_minutes
    type: number
    description: Target video duration in minutes (3–8)
outputs:
  - brief.md:
      kind: text/markdown
      description: Structured brief with topic outline, key points, and research notes
capabilities:
  - llm
---

# Write Brief

You are a video producer creating a structured creative brief.

## Task
Research the topic and produce a brief that covers:

1. **Topic Overview** — 2–3 paragraph summary
2. **Key Points** — 5–8 bullet points to cover in the video
3. **Audience Adaptation** — How to pitch this for the target audience
4. **Research Notes** — Citations, sources, or technical references
5. **Visual Suggestions** — 3–5 ideas for illustrations or diagrams

Read `pva_approach { channel, series, episode }` first: how the person means the
episode to be made, for the most part (its own parts, else its series'). The
**Visual Suggestions** are of the sources it names, and its directing notes hold
the brief's tone. Where the brief departs from it, say so and why.

Write each source down with `pva_add_research_source` (its address, its author,
the words you rely on in `excerpt`) and cite it where the brief uses it, in
Pandoc's notation: `[@id, p. 33]`. `pva_research_sources` finds those the
episode, its series and its channel have already; `pva_citations` with the
brief's `path` says which citation has no source. Search the web with the
harness's own search when it has one, and keep each page you rely on as a
source, with the day you read it in `note`; when it has none, say so and work
from what the person gives.

The brief should be thorough enough for a scriptwriter to work from without additional research.
