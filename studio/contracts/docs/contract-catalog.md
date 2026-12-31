# Contract catalog

This catalog assigns every durable wire or workspace concept to one contract family. JSON Schema will be canonical; generated TypeScript and Python bindings are projections of these schemas.

## Families

| Family | Durable kinds and records | Primary producer | Primary consumers | Planned Beads |
|---|---|---|---|---|
| `identity` | Stable IDs, revisions, content hashes, provenance, relative paths, timestamps, money | contracts library | every module | `vwc-5q0.2` |
| `workspace` | Channel, Series, Episode, settings layers, Source Snapshot, Voice Profile, Visual Bible, Current Deliverable pointer | runtime and editors | runtime, gateway, Pi, web | `vwc-5q0.3` |
| `pipeline` | Pipeline, Stage Definition, Pipeline Patch, Provider Binding, Pipeline Snapshot | pipeline authors and runtime | runtime, Pi, gateway, web | `vwc-5q0.4` |
| `editorial-artifact` | Editorial Artifact envelope, brief, adapted story, script, TTS script, Art Direction Pack, Tape file | Pi and editors | runtime, Pi, web, render tools | `vwc-5q0.5`, `vwc-5q0.16` |
| `production-plan` | Scene Plan, Narration Segment, prompt record, Edit Timeline source references | Pi | runtime, adapters, composer, web | `vwc-5q0.5`, `vwc-5q0.6` |
| `asset` | Asset Attempt, Asset Manifest, Selected Asset, VideoAttempt, media probe summary | provider adapters and renderers | runtime, Pi, composer, gateway, web | `vwc-5q0.5`, `vwc-5q0.15` |
| `provider-job` | Capability request, persisted provider job, progress, cancellation, normalized result | provider adapters and TTS worker | Pi, runtime, gateway, web | `vwc-5q0.7` |
| `narration` | Source-mapped Segment, immutable Synthesis Attempt, Signal Quality Report, ordered accepted-attempt Manifest, measured WAV/mastering metadata, caption cues, legacy read sidecar | Pi and TTS worker | runtime, composer, gateway, web | `qtw-48r.6.2` |
| `timeline` | v1alpha2: tracks of versioned kit instances and audio items, ducking, sections with spec provenance, integer frames, its output profile (size, safe zone, loudness) (ADR-0034) | Pi and editors | Remotion composer, runtime, web | `vwc-5q0.6`, `avg-tk7.4` |
| `output-profile` | Output profile catalog (`src/output-profiles.json`): size, safe zone in pixels, loudness target; `youtube-1920x1080`, `vertical-1080x1920` | contracts | series compilers, workspace settings, Remotion composer tests | `avg-tk7.4` |
| `word-timing` | Word Timing per take: words (written and spoken), lines as word ranges, speech spans, energy envelope, audio hash binding, aligner provenance | `speech.align` adapters | series compilers, cue resolver, kits, narration QA | `avg-7zp.1` |
| `cue` | Cue grammar for series specs (word, prefix, seconds, word/line/take/mark objects) and its resolution to frames against a take's Word Timing | series spec authors (Pi, editors) | series compilers | `avg-7zp.2` |
| `narration-takes` | Narration Takes: provider-neutral take registry (text, spoken text as sent, voice provenance, word timing ref, narration-manifest source) and unit sequences with pauses and scene pauses; unit layout; Qwen manifest mapping | TTS provider adapters, Qwen worker via mapping | series compilers, cue resolver, composer | `avg-7zp.4` |
| `source-pin` | Source Pin: shared material an episode reads without copying (channel source or episode), its file inventory and the stages that read it | `vpr pin add`, series compilers | runtime status, `vpr pin renew` | `avg-7zp.5` |
| `source-answers` | A channel's sources and a unit's pins over the gateway, and the bodies that make, renew and remove a pin | gateway (the runtime) | desktop application | ADR-0099 |
| `footage-answers` | The footage log of a film and of an episode over the gateway, and the bodies that bring a clip in and note it | gateway (the film package) | desktop application | ADR-0099 |
| `series-template` | Immutable SeriesTemplate release manifest (with optional layout-sheet instants and theme pin), hash-pinned editorial EpisodeSpec, SeriesReference golden snapshot/approval descriptor (ADR-0037) | series authors, the operator's `vpr reference` (approve, withdraw) | Pi/editors, series compiler and QA, the layout sheet, `verifySeriesReference` | `avg-jao.1`, `avg-jao.6`, `avg-3th.1`, `avg-dcf.4.1` |
| `channel-theme` | ChannelTheme release: look (colour, font roles, measures), characters, rooms, brand, optional layout (ADR-0040) | channel authors | the episode loader, series compilers (passed through to channel-neutral kits) | `avg-dcf.4.1` |
| `image-provenance` | What made a generated picture, beside it in `assets/images/`: tool, provider, model, the prompt as sent, settings, seed, references, cost and its basis, by hash (ADR-0086) | the image tools | Pi, `pva_check_provenance`, desktop application | ADR-0086 |
| `cost-estimate` | What a call of a tool would reserve, before it is made: priced, nothing, not known, or would be refused with the tool's sentence (ADR-0086) | `pva_estimate_cost` | desktop application, Pi | ADR-0086 |
| `event` | Journal Event envelope, correlation and causation, typed lifecycle payloads, cursor | runtime and services | gateway, projections, web, Pi | `vwc-5q0.7` |
| `review` | Review Thread, anchor, reply, resolution, stale anchor, approval decision | users, Pi, gateway | runtime, gateway, web, Pi | `vwc-5q0.7` |
| `policy` | Approval Policy, Budget Envelope, reservation/reconciliation, material downgrade, stale acceptance | channel/series owners and runtime | runtime, Pi, gateway, web, adapters | `vwc-5q0.3`, `vwc-5q0.7` |
| `report` | Stage Attempt, Render Report, delivery QA finding, capability health, structured error | runtime and services | Pi, gateway, web | `vwc-5q0.5`, `vwc-5q0.6`, `vwc-5q0.7` |
| `library-answers` | The gateway's answers when a client lists the library (channels and films, series or scenes, episodes or shots, one in detail) or draws a film's tree (ADR-0063), and its files' signed addresses (ADR-0071) | gateway | web studio, desktop application | #184 |
| `agent-session` | A unit's session with the agent: the record's entries (person, turn start, agent, tool, tool end, turn end) and the answers and body of the routes that read it, send a message and stop a turn (ADR-0064) | gateway | web studio, desktop application | #188 |
| `film-cut` | What a client sends to a film's unit's cut: the assemble's body, and the revision a writer names, 0 for no cut or one with none; and what the cut's routes answer (ADR-0063) | desktop application, web studio, gateway | gateway, desktop application, web studio | #250, #190 |
| `gateway-event` | The gateway's event stream: the envelope and each kind's data, by channel and type (workspace, pipeline, review, pi, adapter) | gateway | web studio, desktop application | #183 |
| `gateway-info` | What the gateway is (`GET /`: its API, the release and contracts it runs with, its libraries and agent) and how its parts are (`GET /health`) | gateway | web studio, desktop application | #185 |
| `film-units` | What the gateway answers when a client makes a film, a scene or a shot, or reads and changes a unit's manifest, and how the film routes refuse | gateway | web studio, desktop application | #196, #193 |
| `level-files` | What the gateway answers about a channel's, a series' and an episode's files: the listing, a file made, uploaded, moved, written, deleted, its earlier states and their restore, the `…/file/*` reads and writes, an episode's assets | gateway | web studio, desktop application | #191 |
| `media-meaning` | What the tools that find an episode's or a film's media by what they show answer: the index refreshed, the files found with their instants, the most different of a list, a refusal | agent tools | agent, desktop application | ADR-0087 |
| `model-profile` | What a model is, whoever runs it: its inputs and outputs with their limits, its parameters, its price, where it runs; the list of them (ADR-0091); which one was chosen for a kind of work and why (ADR-0096) | the providers' packages through `pva_list_models` and `GET /api/models` | agent, desktop application | ADR-0091 |
| `place` | The record of a place of a channel or of a series (ADR-0133) | agent, gateway | gateway, agent | ADR-0133 |
| `place-answers` | The places a channel or a series sees, made and changed by a person (ADR-0133) | gateway | desktop application | ADR-0133, ADR-0120, ADR-0063 |
| `character-answers` | The characters a level sees, a cast and a film's places, as they are read (ADR-0120), a role cast by a person (ADR-0129), and a character made and changed by one (ADR-0134) | gateway | desktop application | ADR-0052, ADR-0057, ADR-0063 |
| `research` | A source's record, a reference picture's, the citations of a text (ADR-0095) | the research tools (`studio/agent/src/research-tools.ts`), a person | agent, gateway, film, episode, desktop application | ADR-0095 |
| `production-answers` | What the gateway answers about where a unit's stages stand, a gate's decision, the takes and a selection, and how those routes refuse when the runtime does | gateway (runtime's execution service) | web studio, desktop application | #195 |
| `tool-runs` | The tools a person may run through the gateway, a run of one on a unit and a unit's runs, what starts one, and how those routes refuse (ADR-0085) | gateway (the agent's tools) | desktop application | ADR-0085 |
| `generations` | How a unit's assets were made, each time: the prompt and its version, who, what it cost, the results and where each is now, and how the route refuses (ADR-0105) | gateway (from the journal, the records and the kept versions) | desktop application | ADR-0105 |

## Ownership rules

1. This module owns shape, version, examples, and compatibility. It does not own runtime behavior.
2. A durable concept has one canonical family. Other schemas reference it with `$ref`; they do not copy its fields.
3. Provider names, model endpoint IDs, capability names, MIME types, languages, and user labels are open vocabularies represented as constrained strings, not central enums.
4. Control-flow states, approval modes, journal event types, and discriminators are closed vocabularies. Consumers must not invent values.
5. Human prose remains in Markdown bodies; only its envelope, frontmatter, references, and typed derivatives are contracts.
6. Binary media is not embedded. Contracts use portable workspace-relative paths plus content hashes and provenance.

## Boundary review

The catalog was checked against the root `ARCHITECTURE.md`, `WORKSPACE.md`, `PIPELINES.md`, all accepted ADRs through ADR-0022, and the ten module charters. Visual component state is excluded. Command-specific REST routes were too, until a client outside the repository had to read them: since ADR-0063 the answers a client of the gateway reads are schemas here (`library-answers` first), held to by the gateway's tests. They describe what the gateway serves and compose the domain contracts; they do not become production truth.
