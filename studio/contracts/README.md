# video-workspace-contracts

Language-neutral contracts shared by every Sergio module.

## Owns

- JSON Schemas for pipelines, workspaces, journal events, edit timelines, review threads, provider jobs, capability bindings, error envelopes, editorial artifacts, and assets.
- Stable IDs, revision references, content hashes, and identity primitives.
- Canonical capability vocabulary and artifact-kind registry.
- Golden valid/invalid fixtures per schema family.
- TypeScript bindings generated from schemas with drift check.

## Does not own

Pipeline execution, creative skills, provider calls, rendering, or UI behavior.
Nor filesystem mutation, but for the records that several processes write and
must write alike, which this package is where both the gateway and the agent
can reach: the journal (`src/journal.mjs`), the spend ledger
(`src/budget.mjs`), and a unit's files with their earlier contents
(`src/file-history.mjs`, one call that keeps, writes and journals, on
`src/file-place.mjs`, `src/file-locks.mjs` and `src/file-revisions.mjs`,
ADR-0084; and `src/turn-files.mjs`, what the agent wrote by itself in a turn,
ADR-0090).

## Schema families

| Schema file | Purpose |
|---|---|
| `identity.schema.json` | Stable IDs, revision refs, content hashes, provenance primitives |
| `workspace.schema.json` | Channel, series, episode profiles; settings, policy, snapshots |
| `pipeline-manifest.schema.json` | Pipeline definition with editorial/capability stage types |
| `vocabulary.schema.json` | Canonical capability names and artifact kinds |
| `journal-event.schema.json` | Append-only execution journal events; the data of `cut-changed`, `file-changed` and `manifest-changed`, what is edited through the gateway and whose credential asked, is closed by its own definition (ADR-0070), and so is that of `tool-run`, a tool a person ran through the gateway (ADR-0085), and `unit-created`, the episode made (ADR-0098); `JOURNAL_EVENTS` and the writer in `src/journal.mjs` |
| `edit-timeline.schema.json` | Edit timeline. `v1alpha2/`: NLE tracks of kit instances and audio, sections with spec provenance, integer frames, and a copy of its output profile (size, safe zone, loudness; catalog in `src/output-profiles.json`) (ADR-0034), checked by `src/edit-timeline.mjs`. `v1alpha1/`: deprecated segment list |
| `word-timing.schema.json` | When each word of one audio take is spoken, in seconds of that audio: written words with their spoken form where it differs, lines as word ranges, speech spans, lip-sync energy; provider-neutral; checked by `src/word-timing.mjs` |
| `face-timeline.schema.json` | How one role's face moves while it says its takes, in seconds of the timeline: studio-9 mouths, how open, feelings, gaze, blinks; one file for every form that draws a face, bound to its takes' audio by hash; checked by `src/face-timeline.mjs` |
| `cue.schema.json` | When something happens in terms of the voice: a whole word (or `*` prefix), seconds, or a word / line / take / mark object with `at` and `offset`; resolved to an absolute frame, never by fallback, by `src/cues.mjs` |
| `narration-takes.schema.json` | Every accepted voice take of an episode, from any tool (text as written, `spokenText` exactly as the tool received it, voice provenance, its word timing), and what each unit plays: takes in order with pauses and declared scene pauses; laid out and mapped from the Qwen narration manifest by `src/narration-takes.mjs` |
| `source-pin.schema.json` | An episode's pin on shared material — a channel source (`<channel>/sources/<name>`) or another episode of the channel — with an inventory (hash, size, mtime per file); verified cheaply by `src/source-pins.mjs` (ADR-0035) |
| `episode-sections.schema.json` | The sections of an episode and the file each was rendered to, as the gateway and the agent's tool answer them (`GET {unit}/sections`, ADR-0117); `validateEpisodeSections` and `EPISODE_SECTIONS_ROUTES` in `src/episode-sections.mjs` |
| `source-answers.schema.json` | A channel's sources and a unit's pins as the gateway answers them, and what makes, renews and removes a pin (ADR-0099); `validateSourceAnswer`, `SOURCE_ROUTES` and `SOURCE_BODIES` in `src/source-answers.mjs` |
| `footage-answers.schema.json` | The footage log of a film and of an episode as the gateway answers it, and what brings a clip in and notes it (ADR-0099); `validateFootage`, `FOOTAGE_ROUTES` and `FOOTAGE_BODIES` in `src/footage-answers.mjs` |
| `series-template.schema.json` | Immutable series-template releases (optionally pinning a channel theme), pinned editable episode specs, and hash-backed golden reference descriptors with human approval evidence (ADR-0037); pure helpers in `src/series-templates.mjs` |
| `channel-theme.schema.json` | A channel's look as data — colour and font roles, characters, rooms, brand — released as `<channel>/themes/<id>/<version>/theme.json` and pinned by series template releases (ADR-0040); `validateChannelTheme`, `BUNDLED_FONTS`, `ROLE_FACES` and `themeReleasePath` in `src/channel-themes.mjs` |
| `review-thread.schema.json` | Review threads as the gateway stores and serves them: an anchor, messages each with a status (ADR-0080) |
| `provider-job.schema.json` | Tracked provider invocations with cost and idempotency |
| `error-envelope.schema.json` | Error envelope for a cross-process boundary that is not the gateway's HTTP (the runtime CLI, an adapter job); nothing emits it yet |
| `gateway-error.schema.json` | How the gateway answers every error it serves over HTTP, one shape for every route: `{ error, message, correlationId, details?, retryable? }`, `error` a code a client switches on (ADR-0079, #186); each family's refusal (`FilmRefusal`, `JournalRefusal`, `FileRefusal`, `EngineRecordRefusal`, `AgentSessionError`, `LibraryRefusal`) narrows it; `validateGatewayError` and `GATEWAY_ERROR_CODE` in `src/gateway-error.mjs`. Also what the key of a request that starts paid or long work is, and how it is refused (`RequestKey`, `RequestKeyRefusal`, `RequestStarted`, ADR-0103): the headers and the routes that take one, `REQUEST_KEY_ROUTES`, in `src/request-key.mjs`, which a page can import |
| `capability-binding.schema.json` | Concrete provider binding records (frozen in pipeline snapshots) |
| `editorial-artifact.schema.json` | Editorial artifacts (brief, script, tape, etc.) |
| `asset.schema.json` | Media asset metadata |
| `library-answers.schema.json` | What the gateway answers when a client lists the library (channels and films, series or scenes, episodes or shots, one in detail) or draws a film's tree, one definition per route (ADR-0063), the addresses of its files signed for a media element (`LibrarySignatures`, #221), and a channel or a series made (`ChannelCreated`, `SeriesCreated`, refused as `UnitCreationRefusal`, #299); `validateLibraryAnswer` and `LIBRARY_ROUTES` in `src/library-answers.mjs` |
| `agent-session.schema.json` | A unit's session with the agent: each entry of the record the gateway keeps in the unit's `journal/agent-session.jsonl` (a person's message, a turn's start and end, what the agent said, a tool called and ended), and the answers and the body of the routes that read it, send a message and stop a turn (ADR-0064); `validateAgentSession`, `AGENT_SESSION_ROUTES` and `PAGE_LIMIT` in `src/agent-session.mjs` |
| `film-cut.schema.json` | What a client sends to the routes of a unit's cut, a film's or an episode's, through the gateway: the assemble's body, and the revision a writer names, 0 for no cut or one with none (#250); and what the routes answer: the cut with its hash and status, an assemble's notes, a check's problems, a render started or stopped (#190); `validateFilmCut`, `FILM_CUT_BODIES` and `FILM_CUT_ROUTES`, `EPISODE_CUT_BODIES` and `EPISODE_CUT_ROUTES` in `src/film-cut.mjs` |
| `gateway-event.schema.json` | Each kind of message of the gateway's event stream (`GET /events`, `GET /ws`) as a client receives it: the envelope, and the data of each channel and type, one definition per kind (#183); `validateGatewayEvent`, `gatewayEventDefinition` and `GATEWAY_EVENTS` in `src/gateway-events.mjs` |
| `gateway-info.schema.json` | What the gateway is (`GET /`: its API's version, the release of Sergio and the contracts it runs with, the libraries it serves, its agent) and how its parts are (`GET /health`) (#185); which providers' keys the engine reads and whether each is set (`GET /api/keys`), and whether a provider accepts its key (`POST /api/keys/:provider/check`) (#238); `validateGatewayInfo` and `GATEWAY_INFO_ROUTES` in `src/gateway-info.mjs`. The keys' names, providers and purposes are one list, `PROVIDER_KEYS` in `src/provider-keys.mjs`, which the agent's readers use too |
| `film-units.schema.json` | What the gateway answers when a client makes a film, a scene or a shot (#196) or reads and changes a unit's manifest (#193), and how the film routes refuse; `validateFilmUnits` and `FILM_UNIT_ROUTES` in `src/film-units.mjs` |
| `level-files.schema.json` | What the gateway answers about the files of a channel, a series and an episode: their listing, a file made, uploaded, moved, written, deleted, its earlier states and their restore, the older `…/file/*` reads and writes, and an episode's assets (#191); `validateLevelFiles` and `LEVEL_FILES_ROUTES` in `src/level-files.mjs` |
| `media-meaning.schema.json` | What the tools that search, by meaning, the media an episode or a film can use answer in `details`, and how they refuse (ADR-0087); `validateMeaningAnswer` and `MEANING_TOOLS` in `src/media-meaning.mjs` |
| `model-profile.schema.json` | What a model is, whoever runs it: what it takes and makes, its parameters, its price, where it runs; a kind of work one is asked for (ADR-0092); and the list of both, with the question it is asked (ADR-0091); `validateModelProfile` in `src/model-profile.mjs` |
| `people.schema.json` | Whose decisions count in a channel that several people decide in (ADR-0127): its list, what each vouches for, what is kept of who left, the lists accepted; this copy's person, as `GET` and `PUT /api/person` answer; `Decider`, whose a decision is, in other answers. `peopleOf`, the one judge of a person's decision, `validatePeople` and `PERSON_ROUTES` in `src/people.mjs` |
| `archives.schema.json` | The archives of media and of stills a person can search, as `GET /api/archives` lists them; the `details` of the two tools that search them, each result with its preview's address at the gateway, and how a preview is refused (ADR-0109); `validateArchives`, `ARCHIVE_ROUTES`, `ARCHIVE_TOOLS` and `PREVIEW_PREFIX` in `src/archives.mjs` |
| `character-answers.schema.json` | The characters a level sees with their forms and releases, a production's cast with whether what it pins still stands, and a film's places with their sets, as the gateway answers them (ADR-0120); and what `PUT` and `DELETE {level}/cast/:role` (ADR-0129), `POST {level}/characters`, `PATCH {level}/characters/:id` and `POST {level}/characters/:id/copy` (ADR-0134) take, answer and refuse; `validateCharacterAnswer` and `CHARACTER_ROUTES` in `src/character-answers.mjs` |
| `place.schema.json` | The record of a place of a channel or of a series, `locations/<id>/location.yaml` (ADR-0133); `validatePlace`, `isPlaceId` and `placesNamed`, the places an episode names, in `src/place.mjs` |
| `place-answers.schema.json` | The places a channel or a series sees, which hides which and which episodes name each, and what makes and changes one, as the gateway answers and refuses them (ADR-0133); `validatePlaceAnswer` and `PLACE_ROUTES` in `src/place-answers.mjs` |
| `research.schema.json` | What informs a production and does not end up in it (ADR-0095): `ResearchSource`, `ReferencePicture`, the citations of a text, and the answers of `GET …/research/sources` and `…/research/references`; `validateResearch` in `src/research.mjs` |
| `production-answers.schema.json` | What the gateway answers about where a unit's stages stand (`GET …/status`), with who may do each and who accepts it (`acceptance`, ADR-0126), a claim and its completion (`…/claim`, `…/complete`), a gate's decision (`…/approve`, `…/reject`), the takes (`GET …/takes`) and a selection (`…/select`), and how they refuse when the runtime does (#195); `validateProductionAnswer` and `PRODUCTION_ROUTES` in `src/production-answers.mjs` |
| `tool-runs.schema.json` | The tools a person may run (`GET /api/tools`), a run of one on a unit, a unit's runs and what starts one, and how those routes refuse (ADR-0085); `validateToolRuns`, `TOOL_RUN_ROUTES` and `TOOL_RUN_BODIES` in `src/tool-runs.mjs` |
| `generations.schema.json` | How a unit's assets were made, each time, by a person and by the agent (`GET {unit}/generations`): the prompt and its version, what was spent, the results and where each is now, and how the route refuses (ADR-0105); `validateGenerations`, `GENERATIONS_ROUTES` and `GENERATIONS_PAGE_LIMIT` in `src/generations.mjs`; how an asset is named and where its prompt is, in `src/generation-assets.mjs` |
| `unit-space.schema.json` | What a unit takes on disk beside its files, a film with its scenes and shots (`GET {unit}/space`), what frees some of it (`POST {unit}/space/free`), what went or would go, and how both refuse (ADR-0094); `validateUnitSpace`, `UNIT_SPACE_ROUTES`, `UNIT_SPACE_BODIES` and `UNIT_SPACE_TOOLS` in `src/unit-space-answers.mjs` |
| `journal-answers.schema.json` | What the gateway answers when a client reads a journal: a page of a unit's journal (`GET …/journal`) and a film's, its scenes' and its shots' journals as one list, newest first, each entry with what puts it back where the engine can (`GET /api/films/:film/journal`), and how both refuse (#228, #189); `validateJournalAnswer`, `JOURNAL_ROUTES`, `JOURNAL_PAGE_LIMIT` and `isJournalEvent` in `src/journal-answers.mjs` |
| `series-answers.schema.json` | What a client sends and reads to make an episode, change its record or its series', with how they are meant to be made (ADR-0119), and ask a series what waits for a person and what happened (ADR-0098); `src/series-answers.mjs` |

## How the gateway refuses

`src/gateway-error.mjs` (ADR-0079, #186) holds what the gateway answers for
every error it serves over HTTP, whatever refused: the route, the gateway
before the route ran, or a fault. One shape, `GatewayError`: `error`, a code
a client switches on (the gateway's SCREAMING_SNAKE_CASE, or the kebab-case of
the package a route carries a refusal over from), `message`, a sentence to
show, `correlationId`, and, when there is more to say, `details` (a
document's `problems`, the `path` as it was asked, a conflict's revisions, the
unit being rendered) and `retryable`, said only when the same request may
succeed later unchanged. A path in it is the one asked, relative to the level,
never where the library is on the machine. The status says the kind; two
errors with one status are told apart by `error`. What is not in the library
is 404 with a code of its level (`CHANNEL_NOT_FOUND`, `SERIES_NOT_FOUND`,
`SCENE_NOT_FOUND`, `EPISODE_NOT_FOUND`, `SHOT_NOT_FOUND`; a film's unit
through its own routes `no-unit`); what is there and empty is answered empty.

## The gateway's answers about the library

`src/library-answers.mjs` (ADR-0063) names, for each route that lists the
library or draws a film, the definition of `library-answers.schema.json` its
answer is (`LIBRARY_ROUTES`), and `validateLibraryAnswer(answer, doc)` holds
an answer to it. The gateway's tests hold its answers to these definitions; a
client holds what it receives to them at its edge. They are answers, not
records a library keeps: no `apiVersion` or `kind`, versioned by the
contracts version the gateway reports at `GET /` (ADR-0062). What the gateway
builds is closed; what it copies whole from a library file without reading it
(a QA report, a manifest in the tree, the curated fields of an episode's
scenes) is open.

A unit's `title` in every one of these answers is taken by one rule,
`unitTitle` in `src/unit-title.mjs` (#207): the title its manifest holds
(`film.yaml`, `scene.yaml`, `shot.yaml`; `channel.json`, `series.json`,
`episode.json`) when it is a string with something in it, else `null`. A
client shows `unitName`: the title, or the slug when there is none.

A channel or a series made through the gateway (#299, `POST /api/channels`,
`POST /api/channels/:channel/series`, contracts 0.13.0, which adds
`ChannelCreated`, `SeriesCreated`, `UnitCreationRefusal` and the
`workspace` `unit-created` event) is answered `ChannelCreated` or
`SeriesCreated`: its name (a series' beside its channel's), its title as
written, the files written by their place in the library, and the style
applied or `null`. A route makes a unit once (ADR-0083). Its refusal,
`UnitCreationRefusal`, says the field refused (400 `bad-slug`, `bad-input`),
what the listing shows at a name taken (409 `name-taken`, `details.takenBy`),
the channel that is not there (404 `CHANNEL_NOT_FOUND`), a link that leads
out of the library (403 `outside-library`), or a write the system refused
(500 `write-failed`). Whenever a unit taken back could not be removed whole
because something else wrote into it, `details.left` names what stayed.
The making is said on the event stream as `workspace` `unit-created`
(`UnitCreated` in `gateway-event.schema.json`).

## A file's history

A file's history has one contract and one writer (ADR-0084, contracts
0.15.0): `src/file-history.mjs` keeps what a change of a unit's file
replaces, makes the change and writes its `file-changed` line, under a lock
that holds across processes, for the gateway and for whoever else changes a
unit's files. 0.15.0 adds, on a `file-changed` event, `fromNothing` and the
`correlationId` of the step it is part of; the `DeleteFile` undo; and `undo`
to `UnitJournal`, required as the engine always answers it. A client that
reads `undo` meets a third `kind`, `delete`, whose request has no body. It
also adds `locks` to `EngineRecord`: a unit's `.locks/`.

**0.15.0 breaks `UnitJournal` both ways:** its schema rejects the answer of an
engine at 0.14.0 or before (v0.8.0's: no `undo`), and theirs rejects this
one's (a property they do not know); their readers also count every line that
says `fromNothing` as malformed. A client pinned to an older contracts version
must move to the engine's, together with the engine.

**0.17.0** (ADR-0088) is for what a tool makes. `src/unit-outputs.mjs` puts a
call's files in their unit through `file-history.mjs`, as one step
(`placeOutputs`, which says what it had placed when it fails, and with `rescue`
what became of each file it could not put), after they were
made in the unit's `.making/` (`withStaging`; `openStaging` for one that outlives a
function). `orRescue` keeps what a longer piece of work had made when it fails. `src/file-revisions.mjs` says
what a level's kept contents take (`keptVersions`), and a restore refuses one
whose bytes are not those of its id. `withFileLocks` waits no longer than a
change across processes does, and `withNameHeld` holds a name nobody waits
for. No schema refuses what it took: both journal queries take a
`correlationId`, one step's events (a unit's journal then says in `elsewhere`
which others hold more of it), and `EngineRecord` has `staging`.
`src/recovered.mjs` keeps what could not be put in place in the unit's
`.cache/recovered/`, or in the next place that can hold it, and answers for each file, `src/engine-folder.mjs` holds the engine's own folders to
be no link, and `src/step-id.mjs` is the shape of a step's id. **A
`tool-run` line may carry `files`, `partial`, `recovered` and `lost`, which a reader at 0.16.0 or
before counts as malformed**: a client that reads journals must move with the
engine. What an engine answers changes: a `written` or `uploaded` line that says `fromNothing` has an undo of
kind `delete`, which only a `restored` one had; a `tool-run` line and a
spend's carry the event's own `correlationId`; and a `spend-settled` line
says in `note` that the money is spent for good.

**0.19.0** (ADR-0090) is for what the agent writes by itself in a turn, with its
harness's own tools or a shell. `src/turn-files.mjs` takes a unit's baseline when
a turn starts (`takeBaseline`) and, when it ends, says in the same history each
file that is not as it was and keeps what it held (`reconcileTurn`); the gateway
calls both. `src/file-history.mjs` asks it, at each change, to tell the agent's
work from the change. **Code that writes a unit's files without
`file-history.mjs` reports each**, as it writes it (`src/write-ledger.mjs`):
`reportWrite(files, work)` for what is done at once, `reportMaking(files, work)`
for what takes a while. It costs nothing outside a person's request, and what is
not reported is said to be the agent's. `placeOutputs` with no `origin` is for
whoever the request in progress is made for.

**What breaks for a client.** The schemas are closed, so a reader at 0.18.0 or
before counts these as malformed, and a client that reads journals or events must
move with the engine:

- a `file-changed` line may say `notKept` (a file was there and its content was
  not kept), `revisionUnknown` (its bytes were not read) and the `origin`
  `unknown` (it was changed while a writer that cannot report ran);
- `turn-unrecorded` is a new kind of line: what of a turn could not be recorded,
  and the files it only touched, counted, with the first 20 and, in `list`, the
  file that has them all;
- `turn-recording` is a new event of the gateway: a message to the agent waits,
  for its last turn to be recorded or its own to be prepared;
- `EngineRecord` has `turns`: a unit's `.cache/turns/`, where the baseline is, and
  its `journal/turns/`. The mark of an open turn is among the library's `locks`.

**0.20.0** (ADR-0091) adds what a model is, whoever runs it
(`model-profile.schema.json`; [below](#what-a-model-is)). It only adds: no journal
line and no event changes.

**0.21.0** (ADR-0092) adds the kinds of work a model is asked for
(`src/model-roles.mjs`; [below](#a-kind-of-work-a-model-is-asked-for)), and two
capabilities, `music.generate` and `speech.isolate`. **What breaks for a client:**
`ModelList` has `roles`, which is required, and each model's `roles`; the schema is
closed, so a reader at 0.20.0 refuses the answer.

**0.22.0** (ADR-0093) adds `reserveNothingHere` to `src/budget.mjs`, by which a
process that can be ended at any moment says that it reserves no money. It only
adds: no schema changes.

**0.23.0** (ADR-0095) adds research: a source's record, a reference picture's, what a
text cites, and the answers a client reads of them (`research.schema.json`;
[below](#research)). A picture's record says of each picture it was drawn after which
reference it is and which level has it, when it was named by its id or is kept as
`reference-only` (`references[].reference` of `image-provenance.schema.json`), and what
to ask again with has `referenceIds`: new in a closed schema, so a reader at 0.22.0 refuses
the record of a picture guided by one. Nothing else that was there is changed.

**0.24.0** (ADR-0094) lets a person free the space of what is kept
(`unit-space.schema.json`; [below](#the-space-a-unit-takes)), and says what is no
longer kept wherever a history is read:

- `UnitJournal` and `FilmJournalEntry` **require** `noLongerKept`: the earlier content an
  entry's undo would have put back, when that is gone, and its `undo` is then null. Both are
  closed, so a client pinned to an earlier version refuses the answers;
- `space-freed` is a new kind of line;
- a `RevisionMeta` whose space was freed has `contentAvailable: false` and `droppedAt`;
- a restore, or a read, of a version whose bytes are gone is refused `410 REVISION_NOT_KEPT`,
  with `path`, `id` and `droppedAt`: it was `404 NOT_FOUND`, as for an id that never was, which
  still is;
- the `details` of `pva_kept_versions` **changed shape**: they are a `UnitSpace`, for a film with
  its scenes and shots. What was `{ count, bytes, files, recovered }` is in `keptVersions` and
  `recovered` (whose `count` is now `files`), and `oldest` and `newest` are when a version was
  kept, not when it was written;
- `keptVersions` of `src/file-revisions.mjs` is gone: `unitSpace` of `src/unit-space.mjs`
  measures a unit and every unit below it.

**0.25.0** (ADR-0096) lets a `CapabilityBinding` and a `ProviderJob` name every capability of
the vocabulary, by reference: they had a list of eight of their own. It adds how a
model is chosen for a kind of work and the record of it
([below](#how-a-model-is-chosen)): an optional `binding` in an `ImageProvenance`, in
a take's `Voice` and in a `WordTiming`'s `Alignment`, `asks` on a pipeline's stage
and `models` on a pipeline. The lines that close a spend say the model too: `data.binding`
of `spend-settled` and `spend-released` (`withSpend`'s `binding`). A record made before
has none and still holds.

**What a reader at an earlier version refuses.** These schemas are closed, so a
validator of an earlier version refuses a document that has the new key, and a
client that validates what it reads must move with the engine:

- an `ImageProvenance` with `binding`: every picture made from now on;
- a `Voice` with `binding`, in a take and so in the narration that holds it: every
  take whose speech says it;
- a `WordTiming` whose `alignment` has `binding`: every timing an aligner measures;
- a `ModelList` with `choice`: only the answer to a question with a channel and a
  role; and a `ModelQuery` with `series` or `episode`;
- a `CapabilityBinding` or a `ProviderJob` of a capability outside the eight.

A pipeline's manifest and a journal's line are open: an earlier reader takes them, and
an earlier engine does not follow a manifest's `models`.

**Refused, that was not.** An `image.provider` in a unit's `pipeline.yaml` that cannot be
a model's name is refused, where it was sent to fal as one: with a space, a `?`, a leading
`@`, a part that begins as a key does (`hf-`, `sk-`), or, with no dash in it, more
than 24 letters and digits, or 16 with two digits among them. A client that writes the
file writes a name that can be one.

**0.26.0** (ADR-0098) adds what a client sends and reads to make an episode, change its
record and ask a series what waits and what happened (`series-answers.schema.json`;
[below](#a-series-and-its-episodes)), and `slugFromTitle`. **What breaks for a client:** a
journal has a new kind of line, `unit-created`, which an earlier reader counts as malformed;
`workspace` `unit-created` is said of an episode too, with `episode`, which that reader's
closed schema refuses; and a journal's cursor may name a unit with `@` or `#` in it.

**0.27.0** (ADR-0099) has the review of an episode's spec, a channel's sources and a unit's
pins (`source-answers.schema.json`), and an episode's footage (`footage-answers.schema.json`).
**What breaks for a client**, the schemas being closed:

- a stage of the status may have `review`, where the review of a stage that follows the unit's
  files stands, with the `reviewOf` a decision on it sends back;
- two events of the gateway are new, `review.invalidated` and `pin.changed`, both on `pipeline`;
- `…/approve` and `…/reject` with the operator's key need `reviewOf`;
- what is said of a film's clip is held to its fields: another is `400`.

**0.28.0** (ADR-0102) has the proven pairing (`ModelPairing` in `model-profile.schema.json`)
and what reads, keeps and judges it (`src/model-pairings.mjs`); `ShippedPairing` is the one
Sergio may ship, with a request's id as a digest alone. What a pipeline and a stage are called
has one definition each, `PipelineId` and `StageId` of `pipeline-manifest.schema.json`. **What breaks for a client**,
the schemas being closed:

- a journal has a new kind of line, `pairing-made`, which an earlier reader counts as malformed;
- a model's binding may have `revision`; a picture's record and a timing's alignment, `reserveId`;
- a model in the list has `revision`, and `standing` when a stage is asked for with `pipeline`
  and `stage`; a choice may have `standing` and `chosenBy`;
- the outcome of a person's approval may have `pairings`: what it proved, and what it did not;
- a refusal's code may be `on-trial`, and a file that is refused of the record `pairings`.

**0.29.0** (ADR-0105) has a unit's generations (`generations.schema.json`), and what a run says of
them in the journal: a line when it starts (`tool-run-started`), its assets, each with its kind, its
prompt's version and its own end, what of its parameters is in a file (`left`), and what it waits for
(`waitsFor`). A `ToolRun` may say `reserved`, `settled` and `waitsFor`, a tool its `units`, and a refusal
be `TOO_MANY_RUNS`. A validator of an earlier version counts those lines as malformed.

**0.30.0** (ADR-0104) has where a tool writes: `src/write-place.mjs`, the place of a file of a unit
with its links followed, or a refusal, for whoever waits and for whoever cannot. A clip brought in
again may say `made`, what it lacked and has now (`footage-answers.schema.json`). **What breaks for a
client**, the schemas being closed: a validator of an earlier version refuses an answer that says it.

**0.31.0** (ADR-0103) has the key of a request that starts paid or long work (`RequestKey` and
its refusals in `gateway-error.schema.json`, `src/request-key.mjs`). **What breaks for a client**,
these lists being closed:

- `AgentSessionErrorCode` and `ToolRunErrorCode` have `REQUEST_KEY_MALFORMED`, `REQUEST_KEY_REUSED`,
  `REQUEST_KEY_AT_WORK`, `REQUEST_KEY_UNANSWERED` and `REQUEST_KEY_ANSWER_NOT_KEPT`, answered only to
  a request that sent a key;
- `EngineRecord` has `requests`, a level's `.requests/`; `EngineRecordRefusal` is the answer to a read
  of one too, where a read of the engine's other records stays.

`check:compatibility` passes on this change and says nothing of it: it holds its own example cases to
the policy, and compares no schema with the one before.

**0.32.0** (ADR-0106) has a result chosen and a step undone, finished or dropped as one:

- `generations.schema.json`: the routes `choose`, `undo`, `finish` and `drop` under `{unit}/generations`, what each takes
  (`GenerationChoice`, `StepToUndo`, `StepToFinish`, `StepToDrop`) and its answer. They take no `Idempotency-Key`, since a second makes
  nothing: a client whose first answer was lost sees, on its repeat, `200` with `step: null` (choose), `409 NOTHING_TO_UNDO` (undo) or
  `404 STEP_NOT_FOUND` (finish, drop) for something that worked, and reads the listing to know. A late repeat of a choice or an undo, when the files moved on since, is
  answered `409 CONFLICT`; a result says its number, seed, cost, `address`
  and whether it is `choosable`; a generation what of it was `notMade`, an asset its `revision`;
- the listing and `UnitJournal` say the steps a process was stopped in (`unfinished`), and `FilmJournal` and `SeriesJournal` those of
  their units, each with the request that finishes it or drops it;
- a tool says whether it makes `several` results; `TakeRefusal` is why `pva_register_take` registered nothing;
- `GET /api/tools` lists `pva_register_take`: a person may run it, since what it replaces is kept as one step of the history (ADR-0104 had
  left it out). It reads a sound of the unit, links followed and `.requests/` refused (on macOS and Windows a program
  that swaps a folder for a link and back, twice, at the right instants could have another read), and writes the take's audio and the takes
  document in that unit, and nothing else.

**What breaks for a client**, the schemas being closed and the new fields of the answers required:

- `GenerationsErrorCode` has `OPERATOR_REQUIRED`, `RESULT_NOT_FOUND`, `STEP_NOT_FOUND`, `STEP_UNFINISHED`, `CONFLICT`, `REVISION_NOT_KEPT`,
  `REVISION_DAMAGED`, `TOOL_RUNNING`, `NOTHING_TO_UNDO`, `NOT_UNDOABLE`, `FILE_BUSY`, `ENGINE_RECORD`, `ENGINE_FOLDER` and `FORBIDDEN`, answered to
  the new routes;
- the journal has three new kinds of line, `result-chosen`, `step-undone` and `step-dropped`; a file's line may be `kept`, and a run's
  asset may say `notMade`. A validator of an earlier version counts such lines as malformed;
- a take may say the file it was `registeredFrom`, and one whose line is spoken again as it is registered is refused, `line-changed`, to
  be asked again: before, it was registered with the text of another sound;
- `EngineRecord` has `steps`, and what freeing space spares may be a `step`'s.

**0.33.0** (ADR-0107) has a spec sent back hold the building of its episode: `SpecHold`
(`production-answers.schema.json`) is what is held, why and what frees it, on a status and on its `spec` stage as `hold`,
and as the `details` of a tool's refusal; `src/spec-hold.mjs` has the rule, a person's rejection until a person's later
approval, and `requireNotSentBack`, which what builds asks. **What breaks for a client**, the schemas being closed: `StageReasonCode` has `spec-sent-back`,
and a `StatusAnswer`'s `data` and a `StageStatusReport` may have `hold`.

**0.34.0** (ADR-0109) has the archives a person can search (`archives.schema.json`): the list of the
providers, each with its media, its key and whether it is set, its licences and what a search of it is asked by; and
what a search answers. It only adds: a result has `preview`, its small picture's address at the gateway, or null, beside
the `previewUrl` it had, and the `details` of `pva_search_media` have `leftOut`. A preview's address is signed as a
library file's is, by the same recipe: its path begins with `/library/`, and no folder of the library has it. A
`MediaProvenance` may name a provider's licence with its version (`provider:apache-2.0`, `provider:ofl-1.1`), which a
reader at an earlier version refuses.

**0.65.0** (ADR-0142) has a unit's full journal set aside: `JournalAsideRequest` and `JournalSetAside` (`journal-answers.schema.json`) of `POST …/journal/aside`, the event `journal-set-aside`, and `src/journal-aside.mjs`, which does it for
the gateway and the command line alike. `UnitJournal`, `Generations` and, by unit, `FilmJournal`, `SeriesJournal` and `ChannelJournal` may have `aside`, the journals kept; `JournalQuery` takes `aside`, one of them. A `StatusAnswer`'s `data` may have `journals`, those near their end,
and a stage of a `StageTakesReport` `left`, how many takes are in the kept ones alone.
**What changes for a client**, the schemas being closed: an answer with one of those is refused by a validator of an earlier version, and there is a new event in a journal and on the stream. `src/journal-aside.mjs` has `whyMerged`, which tells by its events whether a journal is that of two copies merged. The refusals of a status have `JOURNAL_MERGED`, and those of a journal the codes of the new route. No document that was valid is refused.

**0.64.0** (ADR-0140) has what the settings say of a folder that a person brought back, where they are read through a link: `linkedSettings` of `FileMoved`, and `LinkedSettings`
(`level-files.schema.json`). It only adds, but the answers of this file are closed: a reader at an earlier version refuses a move that has it.
In `src/`: a move through a link that leads to nothing is `leads-nowhere` (`file-history.mjs`); `whoDecidesChange` also holds the file that the settings of what is set aside are read from.

**0.63.0** (ADR-0140) has who reviews the layout sheet of a series' episodes, as a route says it: `SheetApproval`, `SheetApprovalChange` and `SheetApprovalRefusal`
(`series-answers.schema.json`), of `GET` and `PUT …/sheet-approval`, at a channel and at a series. `agent`, whether the agent may have its own reading count, is
always in what `GET` answers; what `PUT` answers may be without it. It only adds to the schemas: no document that was valid is refused.
**What changes for a client**: a write, a move, a restore or a delete of a `settings.yaml`, or of what holds one, may be refused to the agent's credential, 403 `operator`, where it would
take a person's review of a layout sheet away with an episode under way.

In `src/`: `settings-said.mjs`, what a change of a `settings.yaml` makes of the mode and of the budget; `readsSettings` (`budget-said.mjs`); `sheetApprovalOfFiles`
(`sheet-reviews.mjs`), the policy by the files that say it. `saysWhoDecides` and `mayDecide` (`who-decides.mjs`) are true of a `settings.yaml`.

**0.62.0** (ADR-0138) has the record of a 3D set as the engine's own, and a set that keeps its folder while a job of it is under way. `SetJobRefusal`
(`level-files.schema.json`) is how `POST {level}/move` and `DELETE {level}/files` refuse such a folder: 409 `SET_JOB_UNDER_WAY`, with `details` `path`, `set`, `step` and `askedBy`.
**What breaks for a client**:

- an `EngineRecord` may be `place-set`, a set's `set.json` and what is in its `jobs/`: a validator of an earlier version refuses the refusal that names it. A client that wrote or
  deleted a `set.json` is refused, 403 `ENGINE_RECORD`: it only reads it;
- a move or a delete of a folder may be refused with a code there was not, to a person too: a client shows its `message`, which says what frees the folder, and does not send the same again by itself;
- a journal line of a `set.json` has no `undo`, and a `PlaceSet` of a film may be `not-read` with a step in `pending`: its first job is under way, and it has no folder yet.

In `src/`: `set-jobs.mjs`, the jobs noted for the sets in a folder; `filmSetJobPath` (`layout.mjs`); `reservationIn` (`budget.mjs`) answers the reservation's `estimate` too.

**0.61.0** (ADR-0136) has who says each value of a unit's control, and what a change of it was made on. `UnitControl` is the definition of what `GET` and `PUT …/control` answer, which had none, with three fields more than the engine gave: `values`, each
value the level has as it is in force (`pipeline`, `from`, `file`, `state`, `problem`, `underWay`, `unjudged`), and `revision`, both always there; and
`warnings`, which may be missing, as `unjudged` may in a value. `UnitControlChange` is the body of the PUT, which takes `expected`. A `FilmRefusal` may have
`details.control`, and its `error` may be `inline`, `unreadable`, `value-in-use` (409), `no-pipeline` (422), or, of a control, `revision-conflict` (409) and `operator` (403).
**What breaks for a client**:

- an earlier version has no definition of the control's answers, and cannot hold one to anything. Its `FilmRefusal` holds the refusals of a control, the new codes and `details.control` with them;
- a validator of this version refuses the answers of `GET` and `PUT …/control` of an earlier engine, which has neither `values` nor `revision`. Without `warnings`, and `unjudged` in a value, an answer is held;
- a client that reads `declared` alone takes for not declared what the file defines in its own text or cannot be read: `declared` is null for all three, and `values` tells them apart;
- a person's change that an earlier engine made may be refused, by the codes above: a client shows them.

In `src/`: `who-decides.mjs`, the door to who decides, whose judge each process that writes for the agent gives (`decidesBy`).

**0.60.0** (ADR-0137) has the 3D sets of the places of a channel and of a series. A `SeenPlace` has one more field, always there: `sets`, each a
`SharedSet`: `set`, a film's `PlaceSet`; `askedBy`, the episode that began it, or null; and `job`, the `SetJob` it has under way at the provider, or null.
**What breaks for a client**, the schemas being closed, both ways:

- a validator of an earlier version refuses the answer of `GET {level}/places` as soon as there is a place in it, and every answer of `POST {level}/places` and
  `PATCH {level}/places/:place`;
- a validator of this version refuses the same answers of an earlier engine, which has no `sets`. A list with no place is held by both;
- an `EngineRecord` may be `place-jobs`, a level's `.place-jobs/`, where the jobs of those sets are noted: a validator of an earlier version refuses the refusal that names it.

A film's places are as they were. In `src/`: `placeSetPath`, `placeJobPath` and `PLACE_JOBS_DIR` of `layout.mjs`; `reservationIn` of `budget.mjs`, what a ledger says of
one reservation; and `withNameHeld` (`file-locks.mjs`) hands its work a function that says whether the name is held still.

**0.59.0** (ADR-0134) has a series, or a film's scene, take a copy of its own of a character of the level above: `POST {level}/characters/:id/copy`, with
`CharacterCopy`, answered by a `CharacterChanged`. A `CharacterRefusal` may say `release-changed` and `other-disk`, of that route alone. It may say `ENGINE_FOLDER` too,
of any of its routes: they answered it before, and the schema did not list it.
**What breaks for a client**, the schemas being closed: the `file-changed` event of a character so copied has `copiedFrom`, where it was and the
revision it was copied at, and a validator of an earlier version refuses that event. Every other answer is as it was.

**0.58.0** (ADR-0134) has a person make and change a character: `POST {level}/characters` and `PATCH {level}/characters/:id`, with
`CharacterCreation`, `CharacterChange`, `CharacterChanged` and `CharacterRefusal` in `character-answers.schema.json`. A `SeenCharacter` has two
more fields, always there: `revision`, the state its record was read at, which a change sends back, and `likeness`. **What breaks for a client**,
the schemas being closed, both ways:

- a validator of an earlier version refuses the answer of `GET {level}/characters` as soon as there is a character in it;
- a validator of this version refuses the same answer of an earlier engine, which has neither field. A list with no character is held by both.

In `src/`: the guarded name `character`, a character's record of a channel, a series, a film or a scene, which the agent changes by a writer that says
`own: "character"` alone; `isCharacterPlace` of `engine-records.mjs`.

**0.57.0** (ADR-0133) has the places of a channel and of a series: `place.schema.json` and `place-answers.schema.json`, of `GET` and `POST
{level}/places` and `PATCH {level}/places/:place`, with `src/place.mjs` and `src/place-answers.mjs`. `EpisodeManifestChange` takes `places`, the ids of the
places an episode uses. In `src/`: `placePath`, `LOCATIONS_DIR` and `PLACE_MANIFEST` of `layout.mjs`; the guarded name `location`, the record of such a
place, which the agent changes by a writer that says `own: "location"` alone. It only adds for a client: a film's places, and every
answer there was, are as they were.

**0.56.0** (ADR-0131) has the assemble of an episode's cut lay it, from the episode's sections and the sounds of its timeline.
`CutAssembled` may have `notLaid` (`film-cut.schema.json`): what the timeline says and the cut does not, or not the same, each a
`NotLaid` with a `code`, a sentence and, where it is of some items, their names. An episode's answer always has it, empty when there is
nothing; a film's never has. **What breaks for a client**, the schemas being closed, and of an episode alone:

- a validator of an earlier version refuses the answer of `POST {episode}/cut/assemble`, for `notLaid`. The route answered `409 no-sections`
  whatever the episode had; it answers `200` with the cut, or a refusal that says what is missing;
- `409 no-sections` is of an episode with no timeline, or with one that cannot be compiled, and its message says which. New are
  `409 sections-not-current` and `409 sounds-not-current`, with each section or sound, its state and why in `details.problems`,
  `409 format-differs` and `409 too-many-sources`. `cut-exists` and `locked` are answered as for a shot;
- the body takes `replace` and `expectedRevision`: a film's other fields are `400 bad-input` for an episode, named in `details.problems`;
- `CutCheck` of an episode may have a warning `source-changed`, for a file that is not the one the cut was laid from. It is told by the
  cut's own `metadata.assembled`: a client that writes a whole `cut` sends its `metadata` back as it read it, or the warnings are lost.

Of a film, a shot whose picture track a person locked is not assembled: `409 locked`, as a scene's and the film's.

**0.55.0** (ADR-0130) has what of a channel travels with it when it is shared, and what stays on the machine it was made on.
`RECORD_TRAVELS` (`src/engine-records.mjs`) says it of each kind of the engine's records, with `REVISIONS_THAT_TRAVEL` and
`LOCAL_FOLDERS`; a kind added says its own. `src/travels.mjs` makes of it the rules a channel's `.gitignore` has
(`LOCAL_PLACES`), and says of a file whether it stays (`localPlaceOf`) or is the work the channel is shared for (`isWork`). It only
adds: no schema changes, and nothing breaks for a client.

**0.54.0** (ADR-0125) has the making of a unit take a request's key, and be made once. `UNIT_MAKING_ROUTES`
(`src/request-key.mjs`) is the seven routes that make a channel, a series, an episode, a film, a scene or a shot; they are among
`REQUEST_KEY_ROUTES`. A key is one making's in the whole library, whatever it is to be made in. `makesUnit` says whether a request is of one of them. **What breaks for a client**:

- `POST /api/films`, its scenes and its shots refuse a name taken, `409 name-taken`, whatever the unit there lacks. They answered `201`
  and made what was missing. `existingFiles` is always empty, and `styleNotApplied.code` is no longer `film-exists`;
- `path` in `FilmCreated`, `SceneCreated` and `ShotCreated` is the unit's folder inside the library. It was a full path on the
  gateway's machine, and so was `data.path` in the answer of `…/episodes/{episode}/init`;
- the lists being closed, a validator of an earlier version refuses `unit` as what a request had started (`RequestStarted`), and
  `made-unfinished` and `making-not-known` for an episode (`EpisodeCreationRefusal`): the unit is there, and what comes after its
  making failed; or the disk could not be looked at after, and whether it is there is not known;
- a channel or a series whose style somebody else applied first, between its making and its style, is `201` with
  `styleNotApplied.code` `style-exists`, as a film is. It was refused, and its files taken back;
- `details.left`, of a unit that was refused, no longer names the folder the unit was to be in: only what is at the unit's own place and is not the unit; with
  `name-taken`, a folder somebody else put there while the unit was made.

**0.53.0** (ADR-0129) has a person cast: `CastRoleChange`, `CastRoleRemoval`, `CastRoleChanged` and
`CastRefusal` (`character-answers.schema.json`), of `PUT` and `DELETE {level}/cast/:role`. **What breaks for a client**, the
schemas being closed: `CastRead` has one more required field, `revision`, so a validator of an earlier version refuses every
answer of `GET {level}/cast`. In `src/`: `CHARACTER_REQUESTS` and `CHARACTER_REFUSALS`; the guarded name `cast`, a production's
`cast.yaml`, which the agent changes by a writer that says `own: "cast"` alone.

**0.52.0** (ADR-0127) has whose decisions count in a channel that several people decide in, and this copy's person.
`people.schema.json` is new, with `GET` and `PUT /api/person`. An answer may say whose a decision is, `who`: a stage's
`review`, a chosen take, an answer to a review in the lists of what waits and in `review.answered`. A `GateReview`, a
`TakeSelected` and a `StageLeased` may have `by` and `sig`. **What breaks for a client**, the schemas being closed: a
validator of an earlier version refuses an answer or a line that has them. None has, in a channel that is not shared, and
nothing shares one yet. In `src/`: `peopleOf` (`people.mjs`) judges a person's decision, and each reader takes it as
`people` beside the `key` it had; `person-key.mjs` says by `whyNoPersonKeys` when the runtime cannot be used for them, and
its functions then throw `NoPersonKeys`. `fixtures/signed-bytes.json` has the bytes that are signed, for other programs.

**0.51.0** (ADR-0120, #429) has a film's scene answer with the cast its shots are filmed with. `CastMember` of
`character-answers.schema.json` gains a required `castAt`, the level whose `cast.yaml` gives the role: a scene has its own
roles, and those of its film that it does not cast itself. `exists` of a `CastRead` is whether the level asked has a
`cast.yaml` of its own: a scene can have roles with `exists: false`, where that meant that nobody was cast; it still does for a
series and a film. **What breaks for a client**, the schemas being closed and the field required: a validator of 0.50.0 or
before refuses every `CastRead` with a role in it, and one with it refuses those of an engine before it. A client that takes
a scene's roles for the scene's own looks at `castAt`.

**0.50.0** (ADR-0117) has what is kept of an episode's renders, and the records its sections are told by, believed only once an
engine that keeps others out of them has emptied those folders and left its mark in the unit's `.locks/`. **No schema changes.** What the
answers say does: until the first render of an episode by this engine, a section whose file is there is `stale`, for `record`, in
`EpisodeSections`, and its file is among the `strays` of a `UnitSpace` and of a `SpaceFreed`, at the episode, its series and its
channel, not in `sections`, and so not in its `cited` nor its `kept`: freeing space leaves it. In `src/`: `cache-mark.mjs`
(`isCacheMarked`, `markCache`, `requireMarkable`), whose refusals are `RENDER_CACHE`, what is there could not all be taken away, and `ENGINE_FOLDER`,
one of the folders is a link or a file; and the agent's doors refuse, as `render-cache`, a file where a render keeps its folders, and a
unit that comes to have one of them through a link.

**0.49.0** (ADR-0116) has a series' episode with a cut, as a film's units have: the same bodies and answers
(`film-cut.schema.json`) at the episode's address, listed in `EPISODE_CUT_ROUTES` and `EPISODE_CUT_BODIES` (`src/film-cut.mjs`) beside
the film's, which are as they were. `CutRendering` is the render in progress of an episode's cut. **What breaks for a client**, the schemas being closed, and
only of an episode that has a cut: a `CutAnswer` and a `CutAssembled` may say `level: "episode"` (`CutLevel`), an `UndoCutStep` may have an
episode's `path`, and a `UnitSpace` of an episode may name `cutPieces` in `notMeasured`. `guardedNames` and the doors know an episode's
`artifacts/cut-record.json` as a `cut-record`; `REQUEST_KEY_ROUTES` has the render of an episode's cut.

A cut that was recorded and is gone says so, a film's too: a `CutDrift`'s `hash` may be null, and it may have `takenAway`,
when a person took the cut away. An `EngineRecord` may be `cut-work`: a render's line that waits for the journal, the lock of
a cut's writers, the lease of its renders, what one lays out. A `render-cache` may be a unit's `.cache/media/cut-pieces/` too. **What breaks for a client**, the schemas being closed: those three. In `src/`:
`recordGone` of a `FileHistory`, for a file the engine keeps a record of that is taken away, and `hold` of its records, by
which a change waits for whoever else writes one; `askForCut` (`doors.mjs`). `heldFiles` answers `kept-cut` for a cut
that has a record, and a take's `left` may name it.

An episode's sections say which its cut cites: `citedByCut` on each of them and of `leftOver` (`episode-sections.schema.json`),
true, false, or null where the cut is there and cannot be read; and in `unit-space.schema.json` `sections.cited`, their episodes
and paths, beside `sections.citedByCut`, which was always null and is now how many, and `sections.unread`, the episodes whose cut
cannot be read. **Freeing space keeps them**: `sections: true` leaves the files a cut cites, and all of an episode whose cut
cannot be read, and `SpaceFreed` says them in `sections.kept`; a person has those go too with `citedSections: true`, which is
in the answer's `rule`. **What breaks for a client**, the schemas being closed: those fields, required; and one that freed the
sections and counted on the cited ones going must ask for them. In `src/`: `citedInCut` (`cited-by-cut.mjs`).

**0.48.0** (ADR-0063, #308) has `GET /health` say which agent it speaks of. `HealthReport` gains a
required `agent` (`HealthAgent`: `backend`, `label`; `null` when the gateway runs none), and each
part (`ComponentHealth`) a required `askedAt`, when it last said what is told of it, or null: a
client that validates strictly is generated again. `pi` stays, for whichever agent runs, and is
`degraded` for one that was found and has nothing to converse with.

**0.47.0** (ADR-0126) has a status say who accepts each stage, beside who may do it: `acceptance` of a `StageStatusReport`
(`StageAcceptance`, `production-answers.schema.json`), whatever the stage's state. `by` is `nobody`, `person`, `agent`, `rule` (with the
check's name in `rule`), `files` or `unknown`. **What breaks for a client**, the schemas being closed and the field required: a
validator of 0.46.0 or before refuses a `StatusAnswer`, and a `SeriesWaiting` with a stage in it, that has it; and one with it refuses those of
an engine before it. A client moves together with its engine. No journal and no pipeline changes.

**0.46.0** (ADR-0124) has an error say what became of its request's key. `RequestKeyState` is `kept`, `freed` or
`not-taken`, and `KeyedRefusal` (`gateway-error.schema.json`) an error that says it in `details.requestKey`. A key whose
request started nothing is refused from then on, `REQUEST_KEY_LET_GO`, with `details.status`. **What breaks for a client**:

- one that sends the same key again after a refusal, a `retryable` one too, is answered `REQUEST_KEY_LET_GO`: where
  `requestKey` is `freed` it sends a new key. Nothing is started or paid by the repeat;
- the lists and the schemas being closed, a validator of 0.45.0 or before refuses `REQUEST_KEY_LET_GO`
  (`RequestKeyErrorCode`, `AgentSessionErrorCode`, `ToolRunErrorCode`), and `requestKey` in a `NotHandedOver` and in the
  `details` of an `EngineRecordRefusal`.

An error without `requestKey`, as an earlier engine's, is read as `kept`.

**0.45.0** (ADR-0106) gives five answers a code a client can act on, where they had a sentence or none.

- **The budget** (#427). `BUDGET_UNREADABLE` is a file that says what may be spent, or what was, and cannot be read: a person mends
  it, and asking again changes nothing. `BUDGET_UNAVAILABLE` is now only a ledger another writer holds, `retryable`; it was both. The first has
  `details: { level, file }` (`BudgetFileAtFault`, `budget.d.mts`), whose file it is and which, by its path inside the library, from the
  budget's routes, a tool's answer and a stage alike; a stage's status and outcome have it as `budgetRefusal` (`BudgetRefusal`,
  `production-answers.schema.json`) beside the reason code `budget`, with `BUDGET_EXHAUSTED` where the budget is used up. The release of a
  reservation answers `500 BUDGET_UNREADABLE` where it answered `503 BUDGET_UNAVAILABLE` for such a file. In `src/`: `BudgetUnreadable` has
  `code`, `file` and `details`, is what `readBudget` and `resolveLibraryBudget` throw too, and its constructor takes
  `(message, { level, file, cause })`; a refusal of the ledger (`LedgerResult`) and `SpendRefused` may have `details`.
- **The browser videos are drawn with** (#433). Where there is none, a render, a layout sheet and a section fail with `no-browser`, the
  code music has for its own, and one sentence that says what to do. A tool's answer, and so a person's run of it, has `details: { code, why }`, `why` being
  `not-fetched`, `not-writable` or `does-not-start`. It is a `StageReasonCode` too, on the outcome of a stage that failed for it.
- **A generation finished after a stop** (#430). The journal has a new kind of line, `step-finished` (`StepFinishedData`): a step a process
  was stopped in was made whole, and by whom. A `Generation` whose process stopped before it said its end, and whose asset the journal says was put in place whole,
  reads `completed` with its `endedAt`, and `afterStop: { by, asked }`; it read `unknown`, with no end, for ever. An older journal reads right too: `by` is
  then null, and the end is its files' last line. What is read is the journal's lines and the steps left unfinished, not the disk: a file deleted by hand since is
  told by its result's `inPlace`. One of which no line says it was put in place whole stays `unknown`.
- **Footage that is no media** (#365). `POST …/footage` answers `422 unreadable-media` when no file came in, where it answered `500 INTERNAL`, and
  `201` with `refused` (`FootageRefused`: `index`, `file`, `error`, `message`) beside `results` when some did: a client counts what came in by `results`, not by what it asked.
- **A held episode** (#398). A `SpecHold` says why an approval given since does not count: `lapsed`, `{ why: "unverified" }` or `{ why: "renamed", as }`. A
  `StageReview` that is `changed`, `invalid` or `unverifiable` has a `reasonCode` (`ReviewReasonCode`) and, where there is more to say, the engine's own words alone in
  `detail`. A decision refused as `blocked` has the reason code `unfinished`, the files have to be put right, or `stage-held`, the same request may pass in a moment; a
  selection and a retry have the second too. In `src/`: `sentBack` answers `lapsed`, and `deriveGateState` a `code` (`GateLapseCode`).

**What breaks for a client**, the schemas and lists being closed: a validator of 0.44.0 refuses an answer that has a new field, a new reason code
or a journal line of the new kind. An engine older than this refuses to undo a step whose lines have a `step-finished` (`NOT_UNDOABLE`). The `details.code` of
`pva_align_take`, refused by the budget, was `budget` and is now the ledger's own code (`BUDGET_EXCEEDED`, `BUDGET_UNREADABLE`, …).

**0.44.0** (ADR-0120) has what a client reads of characters, casts and places
(`character-answers.schema.json`), and only adds. Among a unit's generations an asset made of an `.spz` or a `.blend` is
`model3d`, where it was `unknown`. A `character.yaml` or a `cast.yaml` that is
long (256 KB), takes long to read (5 s, or more memory than a record is given) or says over 1 MB with its aliases and its merges written out is
said as not read, where the agent's tools, which have no such limits, go on or call it broken. A path in a `character.yaml` is held to its
folder, whatever characters it has.

**0.43.0** (ADR-0119) has a series and an episode say how they are meant to be made. **What breaks for a client**, the schemas
being closed: `EpisodeManifestAnswer` has three more required fields, `approach`, `approachUnread` and `problemsLeft`, how many problems its bounded `problems` leaves out, and its `problems` may name
`series.json`, have the code `invalid`, and a `path`; so a validator of an earlier version refuses every answer of `…/episodes/{episode}/manifest`. A
client that switches on `ApproachOrigin` meets `series` and `episode` there, and never in a film's answers. What is new:
`SeriesManifestAnswer`, `SeriesManifestChange`, `SeriesManifestRefusal`, of `GET` and `PUT …/series/{series}/manifest`; `approach` in
`EpisodeCreation`, in `EpisodeManifestChange` and in the body that makes a series. A channel's `/manifest` refuses always, `bad-unit`. `UnitCreationRefusal`'s `details.field` may be `approach`, and `EpisodeManifestRefusal` may be `operator`, `ENGINE_RECORD` or `FILE_BUSY`, which a validator of an earlier version refuses. A film's answers do not
change. In `src/`: `episodeApproachInForce`, `validateApproach`, `writtenApproach` and `changedApproach` (`film.mjs`); `maxBytes` of
`readRegularFileSync`, and `readCheckedFileSync`, which judges a file by what was opened (`read-checked.mjs`); `checkInto` and `holds`
(`schema-lite.mjs`); how much is said of what is wrong with a document (`problems-said.mjs`).

**0.42.0** (ADR-0080, ADR-0121) has a journal say which files a take left as they were. A `stage-completed` and a `take-selected`
line may have `left` (`StageCompleted`, `TakeSelected`, `execution-event.schema.json`): a person's files and records of the
engine's, which are no part of a take, and a render that a golden reference names, which is not taken away for another take.
A line has it only where there were such files: in a folder that a stage named, or in a take recorded before this. **What
breaks for a client**, the schemas being closed: a validator of an earlier version refuses a line that has it. A review
message's `author` is by the credential it was sent with, in the spelling it had. `src/person-key.mjs` is new.

**0.41.0** (ADR-0118) has a history of a series' and of a channel's own files, as a film's have one. `GET
{series}/journal` answers the series' own lines with its episodes', and `own` in its query the series' own alone;
`ChannelJournal` and `ChannelJournalQuery` (`series-answers.schema.json`) are the same of a channel. `series` and `channel`
are levels of an entry (`JournalLevel`) and of a `UnitSpace`; an `episodeRef` may name a channel itself,
`<channel>/_/_`, or a series itself, `<channel>/<series>/_`. **What breaks for a client**, the levels being closed lists: one
at an earlier version refuses a series' journal that has a line of the series' own, whose `undo` is asked at the series'
address. In `src/`: `historyPath` and `isLevelItself` (`layout.mjs`), beside `episodePath`, which refuses both as before;
`appendLevelEvent` and `levelJournal` (`level-journal.mjs`), the one writer of these journals and what may stand in their
place; `ownerOf` (`file-place.mjs`), whose own a file is; and `keptInOneGo` (`kept-in-one-go.mjs`), which does what writes
several files at once as one step of their level's history.

**0.40.0** (ADR-0117) has the sections of an episode, each rendered to a file of its own. `EpisodeSections`
(`episode-sections.schema.json`) is what `GET {unit}/sections` answers: each part of the episode with its place, its
length, its `state` (`current`, `stale`, `failed`, `missing`), whether it is being made, why it is not current, and its
file, by the path a cut cites. The stream has `pipeline` `sections.changed`, which says those that are no longer as they
were last said. An `EngineRecord` may be `sections`: no route of files writes in an episode's `.cut/sections/`, where
what each file was made from is recorded. A unit's
space counts them, a `SpaceFreeRequest` takes `sections`, and a `space-freed` line may say them. **What breaks for a
client**, the schemas being closed: a `UnitSpace`, a `SpaceFreed` and its `rule` have `sections`, required; a `Stray` and
what was `skipped` may be of `sections`; the event stream has one kind more, and `EngineRecord` two values more: `render-cache` is what an episode's renders are made from without
being drawn again, in the `segments/`, `video/`, `audio/`, `loudness/` and `stills/` of its
`.cache/remotion/` and `.cache/remotion-sections/`.

**0.39.0** (ADR-0115) has what a person pays set by nothing the agent can write. A journal may have a `spend-carried` line
(`SpendCarried`, `execution-event.schema.json`), what an older production's files said was spent, taken in once; and a
`spend-reserved` line may have `older: "none"`. An `EngineRecord` may be `rentals`, what the library's `.render` keeps of
rented machines. **What breaks for a client**, the schemas being closed: a validator of 0.38.0 refuses a journal line, and a
refusal, that has them. What a client meets anew: `403 operator`, to the agent's credential, for a `settings.yaml` of any level whose
`budget` a change would make, change, remove or leave unreadable, and for a move, a rename or a delete that takes a level with a
`budget` of its own, or has a unit held to another than it is, or deletes one that spent under one; `500 BUDGET_UNREADABLE` from `GET …/budget`, and
`503 BUDGET_UNAVAILABLE` from the release of a reservation, where a `settings.yaml` that may set the budget cannot be read,
which was read as no budget. In `src/`: `isLevelName` and `holdLevelName` (`layout.mjs`), what a level may be called, which
`episodePath` and `seriesPath` now hold: they throw `UnitNameError`, `UNIT_NAME`, for a name that is no level's, and for `_` in a channel;
`budgetSaid`, `carryOlder` and `BudgetUnreadable`, which says the `level` (`budget.mjs`); `carryTouched`, `carryMoved`, `saysSpend` and
`hasLedger` (`older-spend.mjs`); `budgetChange` and `readsSettingsBy` (`budget-said.mjs`), and `askForBudget` (`doors.mjs`): the one rule of whose a budget is to change, for every writer, which refuses the agent every `settings.yaml` that says anything in a process that has said no reader of YAML; `textHeld`, what is to be written as a text; `askNoUnit` (`doors.mjs`), which `takeFolder` and `moveFolder` ask, so that no tool of the agent's
moves or takes away a unit; `disk` of a `GuardedLibrary`; `resolveBudgetEnvelope` and `readLegacySpend` throw for a file that is there
and cannot be read; `prices` among what is `Guarded` (`guarded-names.mjs`); `RENDER_DIR`, `RENTAL_FOLDERS`, `RENTAL_FILES` and
`PRICE_FILES` (`engine-records.mjs`).

**0.38.0** (ADR-0073, amended) says of a unit that is made what of its style is not there: `styleNotApplied`, `{ code, message }`
(`StyleNotApplied`, `film-units.schema.json`), may be in `FilmCreated`, `SceneCreated`, `ShotCreated`, `ChannelCreated`, `SeriesCreated`
and `EpisodeCreated`, with `201`; it is there only then. A film found already there with a style asked for says so there too, `film-exists` (since 0.54.0 it is refused, `name-taken`).
**What changes for a client**, the schemas being closed: a validator of 0.37.0 refuses an answer that has it; and what was
answered `409 FILE_BUSY` for a unit that had been made is `201`. A channel or a series is still refused, and not there, for a
style that does not hold or a file that is not the asker's to write. `EpisodeCreationRefusal` names the codes the route has
answered since 0.36.0: `operator`, `ENGINE_RECORD`, `FILE_BUSY`. In `src/`: `reasonOf` (`doors.mjs`), why, of a refusal said about what was made all the same;
`recordOf` of a `FileHistory`, and `putWithRecord` and `RecordNotKept` (`guarded-write.mjs`), for a file the engine keeps a record of,
which are written both or neither; `askedFirst` and `LibraryGone` (`doors.mjs`); `refuseLinkToNothing` (`write-place.mjs`).

**0.36.0** (ADR-0073, amended) changes no shape: an answer valid at 0.35.0 is valid, and no code is new. Every writer of
a level's files asks for its place, so these routes may answer a code where they could not:
`POST /api/channels`, `POST /api/channels/:channel/series` and `POST …/series/:series/episodes` answer
`403 operator` to the agent and `403 ENGINE_RECORD` to anyone where one of the files the unit is made with would be such a
file, and `409 FILE_BUSY`; `POST …/episodes/:episode/init` the same three. In `src/`: `library-moves.mjs` and `move-at-once.mjs`,
the count of a library's moves, which every process of the engine tells and reads; `folderNow` (`unit-outputs.mjs`), for what works
for a while before it writes; `inOneGo`, `MovedMeanwhile`,
`isRefusal` and `lookedAt` (`doors.mjs`); and in `guarded-write.mjs` `takeFolder`, `makeFolder`,
`content` for `placeAsked`, `fresh` and `own` for `putMade`, and `own` for the others, which holds at that record's own name alone.
What moves, takes away or replaces something there needs the look of `atTheDoors`, and `movingIn` the library it is told: with
neither they throw, and nothing is done.

**0.35.0** (ADR-0073, amended) changes no shape: an answer valid at 0.34.0 is valid, and none has a new code. What a
client meets more often, or anew:

- `FileRefusal` (`403 operator`) and `EngineRecordRefusal` (`403 ENGINE_RECORD`) are answered by the routes that write
  a unit's files beside the file routes too (reviews, asset and take selection, manifests, a cut's control, footage,
  styles, units made), and by the file routes for what is kept through links, for `film.yaml`, and for a unit, or a
  folder that would be one, moved with a guarded file in it. Where both hold it is `ENGINE_RECORD`;
- `409 FILE_BUSY`, `retryable`, is answered by the same routes, and says in `message` what is waited for: another change
  of the file, or of the library; or, to the agent's credential, a project on a disk that does not answer.

**0.37.0** (ADR-0111, ADR-0112, ADR-0113) is what an editor of cuts reads and asks. In short, each told below:

- a file has a proxy: `?part=proxy`, a measure's `proxy`, the events `proxy-ready` and `proxy-failed`;
- a cut has a history: `POST …/cut/undo` and `…/cut/redo`, `history` in its answers, `cutStep` and an undo in the journal;
- a clip has `enabled` and `link`; a unit's space counts and frees `proxies` and `mediaMeasures`, and counts `cutHistory`;
- **what breaks for a client**, the schemas being closed: required fields new in `MediaMeasure`, `CutAnswer`, `CutAssembled`,
  `UnitJournal`, `FilmJournalEntry`, `UnitSpace` and `SpaceFreed`; and new values of kinds, changes, reasons and records.

A file's proxy (ADR-0111) is the light copy a page scrubs and plays a cut's draft from: `MediaProxy`
(`level-files.schema.json`) says where it stands (`none`, `absent`, `queued`, `making`, `ready`, `failed`), where it is
(`url`, a path under `/library/` to be signed as any other), how far its making is and why there is none. It is what
`GET {level}/media/*?part=proxy` answers, having asked for it, and what a measure says as `proxy`. Two events say its
end, `workspace` `proxy-ready` and `proxy-failed` (`gateway-event.schema.json`), with the project and the file's hash.
**What breaks for a client**, the schemas being closed: a `MediaMeasure` has `proxy`, required, and the event stream has
two kinds more.

A cut has its own history (ADR-0112): what can be taken back and what can be done again. `CutHistory`
(`film-cut.schema.json`) is two lists of steps, the nearest first, each a `CutHistoryEntry`: the revision it gave the
cut, who made it (`person`, `agent`, `assemble`, `outside`), when, and `CutChange`, what it changed, counted. `POST
…/cut/undo` and `POST …/cut/redo` take `CutStepBack`, `{ expectedRevision }`, and answer `CutAnswer`. A `cut-changed`
line of the journal may say `change: "undo"` or `"redo"`, then with `step`, and so may the stream's `cut.changed`.
**What breaks for a client**, the schemas being closed: a `CutAnswer` and a `CutAssembled` have `history`, required, and
the two `change`s have two values more.

A cut has what it lacked for an editor (ADR-0113, `cut-timeline.schema.json`): a clip's `enabled`, false for a
clip turned off, which keeps its place and is neither seen nor heard, and its `link`, a word the clips that belong
together share. It only adds: a cut without them is as it was. A reader at an earlier version refuses a cut that has
either, the schema being closed.

The cut's undo is the journal's too, and the proxies have their space (ADR-0112, ADR-0111). An `Undo`
(`journal-answers.schema.json`) may be `UndoCutStep`, `kind: "cut-undo"`: the cut's own `POST …/cut/undo`, offered on
the `cut-changed` entry of the cut's last step; every other `cut-changed` entry says why it has none in `cutStep`
(`CutStepStanding`: `reason` and `last`). A `UnitSpace` has `proxies` (`unit-space.schema.json`), a `SpaceFreeRequest`
takes `proxies`, a `SpaceFreed` and its `rule` say it, and a `space-freed` line may. **What breaks for a client**, the
schemas being closed: a `UnitJournal` and a `FilmJournalEntry` (a series' too) have `cutStep`, required; a `UnitSpace`
and a `SpaceFreed` have `proxies`, required; an `Undo` has one kind more.

What of a cut's history can be used is said, and counted (ADR-0112, ADR-0111, ADR-0113). `CutHistory` may have
`damaged`, why a step kept cannot be taken: its two lists hold only what can be, by who asked. A step made by an `assemble`
may say who asked for it, `askedBy`; one in `redo` says who took it back, `takenBackBy`, and so does a `CutStepStanding` of a
step `taken-back`, whose `reason` may be `persons` too. A `CutAnswer` and a `CutAssembled` may have `historyNotKept`, of a
cut written whose step back could not be kept. The routes of a cut's steps refuse 409 `history-damaged`, and the agent's
credential 403 `operator` for a step that is not its own. An `EngineRecord` may be `cut-history` or `media-copies`: no route
of files writes in a unit's `.cut/history/` or a project's `.cache/media/`. What is measured of the files (posters, sheets,
the drawings of sounds) is counted in a unit's space, `mediaMeasures`, with its own `halfMade`, and a `SpaceFreeRequest` takes it. A cut's problems may
have the warning `link-alone`. **What breaks for a client**, the schemas being closed: a `UnitSpace` has `cutHistory` and
`mediaMeasures`, required, and its `proxies` have `halfMade`, required; a `SpaceFreed` and its `rule` have `mediaMeasures`,
required; a `Stray` may be of `cutHistory`; an answer may have the fields above.

In `src/`: `enginesOwn` (`doors.mjs`), by which the engine writes what it keeps for itself, in one go and in the one store
it names, whoever asked for what it is part of.

## A signed address of a library file

The gateway serves a library file under `/library/<path>` only to a request
with a credential (#221, ADR-0071). The one a `<video>`, an `<img>` or an
`<audio>` can carry is a signature in the address, for one path and a short
time: `/library/<path>?exp=<unix seconds>&sig=<signature>`.
`src/library-signature.mjs` is the recipe, once for the gateway that checks it
and for a client that holds the token and signs itself, with Web Crypto (a
browser or Node): `canonicalLibraryPath` (the path signed, decoded once, or
null for one the mount serves nothing at), `librarySigningKey` (HMAC-SHA256 of
the token over `LIBRARY_SIGNATURE_CONTEXT`), `signLibraryPath`,
`signedLibraryUrl`, and the longest life a signature may have
(`LIBRARY_SIGNATURE_MAX_LIFE_SECONDS`). A client that would rather ask posts
the paths to `/api/library/signatures` (`LibrarySignatures`).

## A unit's session with the agent

`src/agent-session.mjs` (ADR-0064) names the answer of each route of a unit's
session with the agent (`AGENT_SESSION_ROUTES`), the body the message route
takes (`AGENT_SESSION_BODIES`), the bounds of a page (`PAGE_LIMIT`), and
`validateAgentSession(definition, doc)` holds a document to one of
`AGENT_SESSION_DEFINITIONS`: an answer, the message, the read's query, one
`AgentEntry` of the record, or a refusal. The record is the gateway's, one
entry a line in the unit's `journal/agent-session.jsonl` (`AGENT_SESSION_PATH`
in `src/layout.mjs`); an entry is closed, so a tool's input or output has no
place in it. Like the library's answers, these carry no `apiVersion` or
`kind`.

## What a client sends to a unit's cut

`src/film-cut.mjs` (ADR-0063, #250) names the body each route of a film's
unit's cut takes (`FILM_CUT_BODIES`: the assemble's `CutAssemble` for now),
and `validateFilmCut(definition, doc)` holds a document to one of
`FILM_CUT_DEFINITIONS`. The gateway refuses a body that does not hold with
`400 bad-input` and its problems. `CutRevisionExpected` is the revision a
writer read: `0` stands for no cut, or one with no revision a cut can have,
which the cut's status reports as `revision: null`. The cut itself is
`cut-timeline.schema.json`.

`FILM_CUT_ROUTES` (#190) names each route's answer. `GET` and `PUT …/cut`
answer `CutAnswer`: `{ unit, level, cut, exists, hash, status }`, the cut as
its file holds it (open: `cut-timeline.schema.json`'s CutTimeline when the
status has no error; null when there is none, or it is no cut), `hash` the
SHA-256 of the stored file, and `status` library-answers' `CutStatus`.
`POST …/cut/assemble` answers `CutAssembled`, the same with the assemble's
`notes`; `GET …/cut/check` `CutCheck`, `{ problems }`; `POST …/cut/render`
`CutRenderStarted`, `{ rendering, quality, startedAt }`, sent `202`; and
`DELETE /api/films/:film/render` `RenderStopping`, `{ stopping }`. What a
render does after it starts is on the event stream (`render.started`,
`render.progress`, `render.completed`, `render.failed` of
`gateway-event.schema.json`). What the routes refuse themselves is
film-units' `FilmRefusal`.

## The gateway's event stream

`src/gateway-events.mjs` (#183) names the definition of
`gateway-event.schema.json` each kind of event is, by its channel and type
(`GATEWAY_EVENTS`; `AGENT_EVENTS` for the events of a unit's session with the
agent on the `pi` channel, which name their backend, `"pi"` or `"claude"`;
`CLAUDE_EVENTS` for the one only Claude's sessions publish), and
`validateGatewayEvent(event)` holds an event to the kind it names. The
gateway's tests hold every event it publishes to it; a client holds what it
receives to it at its edge. Every event is one the gateway builds, and
closed: Pi's own events are read by the gateway, never forwarded (ADR-0075). The stream is not resumable: an event's id is
ordered within one run of the gateway only, and the gateway keeps no event
once sent.

## What the gateway is

`src/gateway-info.mjs` (ADR-0063, #185) names the answers of `GET /`
(`GatewayInfo`) and `GET /health` (`HealthReport`), and
`validateGatewayInfo(definition, doc)` holds a document to one of
`GATEWAY_INFO_DEFINITIONS`. A client reads `GET /` when it starts an engine,
to refuse one of another release (`engine`) or other contracts (`contracts`);
both answers are built by the gateway, so both are closed.

## A film's units through the gateway

`src/film-units.mjs` (ADR-0063, #196, #193) names the answer of each route
that makes a film's unit (`FILM_UNIT_ROUTES`: `FilmCreated`, `SceneCreated`,
`ShotCreated`) or reads and changes its manifest (`UnitManifestAnswer`: the
manifest copied whole, open, with its problems), and
`validateFilmUnits(definition, doc)` holds a document to one of
`FILM_UNIT_DEFINITIONS`, `FilmRefusal` included: how a film route refuses
when it builds the refusal itself. Not every refusal of a film route is one: a request refused before the route runs (a body that does not parse, one too large, no credential) is answered in the gateway's own envelope, `{ error, message, correlationId, details? }`, which has no schema yet (#186). A unit is named by its `ref`; `path` is its
folder, and `createdFiles` and `existingFiles` its files, all paths inside the library.

A film's and a scene's manifest may say how it is meant to be made, for the
most part: `approach` (film.schema.json's `Approach`, #300, ADR-0082), with
a `picture` (the sources, in a shot's words but `mixed`, and the one used
most), a `sound` (where the voice, the music, the effects and the ambience
come from, each a choice of its own) and `direction` (the person's notes).
Every answer that holds a unit's manifest (`UnitManifestAnswer`, each node
of `FilmTree`) also holds the approach in force for it, part by part and its
sound field by field (`SoundInForce`), with where each comes from
(`ApproachInForce` in library-answers.schema.json: the scene's own, else the
film's); `approachInForce(film, scene)` in `src/film.mjs` reads it the same
way, for the browser and the engine.

A series and an episode say it by the same shape, in `series.json` and
`episode.json` (ADR-0119): `SeriesManifestAnswer` and `EpisodeManifestAnswer`
(series-answers.schema.json) hold the same `ApproachInForce`, each part from
`episode`, else `series`, read by `episodeApproachInForce(series, episode)`;
and `approachUnread`, the levels whose file is there and could not be read,
whose silence is not known. Their `problems` are the first few, up to 16 and
8 KiB, and `problemsLeft` counts the others. `validateApproach`, `writtenApproach` and
`changedApproach`, there too, hold one, write one and merge a change of one,
the same for the four levels.

## A level's files through the gateway

`src/level-files.mjs` (ADR-0063, #191) names the answer of each route of a
level's files (`LEVEL_FILES_ROUTES`), where `{level}` stands for each of
`/api/channels/:channel`, `…/series/:series` and `…/episodes/:episode`: the
answer is the same at the three. `validateLevelFiles(definition, doc)` holds
a document to one of `LEVEL_FILES_DEFINITIONS`. The gateway builds each
answer and it is closed, but for two it copies whole from a file: an
episode's asset manifest (`AssetList`, whose items are untyped: asset.schema.json's
AssetManifest lists attempts flat, while the select route reads groups of a
scene's attempts, and the two do not agree yet) and a stored state's record
(`RevisionMeta`). A
file's text revision (`ContentRevision`) is the first 16 hexadecimal digits
of its bytes' SHA-256; a stored state's id (`SnapshotId`), which a write
names `previousRevision`, is another thing: the time of the state and its
revision. An entry's `presentation` names the viewers and actions of
`src/presentation.mjs`.

## What the gateway answers when a client reads a journal

`src/journal-answers.mjs` (#228, #189) names the answer of each route that
reads a journal (`JOURNAL_ROUTES`: `UnitJournal`, `FilmJournal`), the query
each takes (`JOURNAL_QUERIES`), how both refuse (`JournalRefusal`, with
`BAD_REQUEST`, `UNIT_NOT_FOUND` or `JOURNAL_UNREADABLE`) and the bounds of a
page (`JOURNAL_PAGE_LIMIT`: 1 to 200, 50 when the query says none; `0` is not
"everything"). A page is paged by a cursor (`Cursor`): `before` asks the
events just before one, and `earlier` names the oldest of a page when there
are older ones, as its id, its unit (in a film's journal) and where its line
starts, since a unit copied holds the ids of another and a journal may hold
an id twice. An event is a line held by `journal-event.schema.json`;
`isJournalEvent(doc)` says whether a parsed line is one, and a reader counts
the others (`malformed`) rather than serving or hiding them. A film's entry
carries its unit, its level and `undo`: the request that puts back what the
event changed where the engine keeps what was there (a file's earlier
content, restored by `POST {level}/revisions/restore`; the take a stage stood
on before, selected by `…/stages/:stage/select`), or null. A cut keeps no
earlier state, so its entries have none. `validateJournalAnswer(definition,
doc)` holds a document to one of `JOURNAL_DEFINITIONS`.

## A series and its episodes

`src/series-answers.mjs` (ADR-0098) names, for each route by which a person
makes an episode, reads or changes its record and asks a series what waits
and what happened, its answer (`SERIES_ROUTES`), what it takes
(`SERIES_REQUESTS`) and how it refuses (`SERIES_REFUSALS`). What waits is a
stage as its status gives it, with a `kind` from the status' own reason
codes; what happened is entries as a film's journal has them.
`SERIES_WAITING_LIMITS` bounds a page in stages and in episodes read.
`validateSeriesAnswer(definition, doc)` holds a document to one of
`SERIES_DEFINITIONS`. `slugFromTitle` (`src/unit-title.mjs`) is the name an
episode gets when none is given.

## What the gateway answers about a unit's stages

`src/production-answers.mjs` (ADR-0063, #195) names the answer of each
route about a unit's stages (`PRODUCTION_ROUTES`: `StatusAnswer`,
`OutcomeAnswer` for a claim, a completion, a decision and a selection,
`TakesAnswer`) and how they refuse when the runtime's
execution service does (`ProductionRefusal`, `{ ok: false, error }` with the
runtime's `ExecutionError`). `validateProductionAnswer(definition, doc)`
holds a document to one of `PRODUCTION_DEFINITIONS`. The stages, outcomes and
takes are the runtime's (`studio/runtime/src/execution/types.ts`), passed on
as they are, and closed: the gateway types its answers with these bindings,
so a field whose type the runtime changes does not compile, and its tests
hold the routes' answers here, so one it adds is refused until the schema
has it. The status route has no Fastify response schema: one would strip
what it does not declare. The journal's
records of the same facts are `execution-event.schema.json` and
`gate-review.schema.json`.

## Media found by what they show

`src/media-meaning.mjs` (ADR-0087, contracts 0.18.0) names the answer of each
tool that searches by meaning (`MEANING_TOOLS`: `MediaIndexRefreshed`,
`MediaFound`, `MediaPicked`) and how they refuse (`MeaningRefusal`: a `code`
and a sentence). `validateMeaningAnswer(definition, doc)` holds a tool's
`details` to one of `MEANING_DEFINITIONS`; the agent's tests hold the tools to
them. They are answers, not records: no `apiVersion` or `kind`. Every path is
relative to the project, the film's or the channel's folder; `unit` is who asked.

## What a model is

`src/model-profile.mjs` (ADR-0091, contracts 0.20.0) holds a model to one shape
whoever runs it (`ModelProfile`), the answer of `pva_list_models` and
`GET /api/models` (`ModelList`: the models, and the declarations that cannot be
used, with why) and what they are asked (`ModelQuery`).
`validateModelProfile(definition, doc)` holds a document to one of
`MODEL_DEFINITIONS`, and to what the schema cannot say: a name is an input or a
parameter and never both, the parameters are a JSON Schema, an id is its
provider's and is in the list once. A profile also says what is less than sure:
`limitsAt`, the only places that hold an input to its limits when the model runs
in others too; `estimate` on a rate the ledger settles at because the provider
reports no cost; `notFound`, the day the provider answered that there is no such
model. A declaration in `unusable` that is a file of the library's is named by
its path there (`file`). The providers' packages declare the models
and know nothing of this; `studio/agent/src/model-profiles.ts` gathers them.

## A kind of work a model is asked for

`src/model-roles.mjs` (ADR-0092, contracts 0.21.0) has the roles, declared once in
`src/model-roles.json` (`MODEL_ROLES`, `modelRole(id)`): a capability refined by
what the work gives a model and what it must have from it. `satisfies(profile,
role)` computes whether a model's types fit one, with the `reasons` when they do
not and what the model goes `without`; `rolesOf(profile)` is every role it fits.
**It is a filter and no leave to use the model**: types say that a call can be
made, not that what comes back is good. `ModelRole` is held with
`validateModelProfile`. In a `ModelList`, a role has `askedBy`, the tools that ask
for it, and a model the `roles` it fits; no declaration has either.

## How a model is chosen

`src/model-choice.mjs` (ADR-0096, contracts 0.25.0) is the one place a model is
chosen. `chooseModel` is given a role and what was said for it, and takes the first
of `MODEL_RULES` that says one: the `call`, the `tool` when it is one model's, the
`unit` or what it belongs to, its `pipeline`, the studio's `default`. It answers a
`ModelBinding` (what was asked, the model, who runs it and where, by which rule and
from where) or a `ModelRefusal`: what was chosen and cannot be taken is refused with
why and with what would do, and **the next is never taken in its place**. It reads
no file: who calls it gives the models, and what is known of the machine. A model no
profile declares, and one only the voice worker knows (`WORKERS`), are bound with
`declared: false` and a `note` that says why. `modelsIn(doc)` reads the `models` of a
unit's `pipeline.yaml`, or of a pipeline, and says what in it is not a choice.
`src/nameable.mjs` says which value read from a file may be said back in an answer: one
with the shape of an id, and not of a key.
`ModelChoice` is a window's one read of it all, in a `ModelList` asked with a unit
and a role.

## The space a unit takes

`src/unit-space.mjs` (ADR-0094) measures what the engine keeps of a unit and of every
unit below it (`unitSpace`), and frees it for a person (`freeSpace`: with `dryRun`, what the
same request would drop; a drop whose `origin` is not `human` throws). `sayLeftFreeing`
writes the line of a run that was killed. `src/kept-pointers.mjs` reads what still points at
a kept version, from every record of the channels and films that can name it; what a plan and a drop ask of a disk goes
through `src/disk.mjs`, which their modules import in place of `node:fs`, and by it through the one gate
of the process (`src/disk-gate.mjs`): a disk that does not answer ends them with its name and leaves the
process a file thread. What the routes and the
agent's two tools answer is held by `validateUnitSpace(definition, doc)` of
`src/unit-space-answers.mjs`.

## A tool the operator runs

`src/tool-runs.mjs` (ADR-0085, contracts 0.14.0) names the answer of each
route through which a person runs one of the agent's tools on a unit
(`TOOL_RUN_ROUTES`), the body that starts one (`TOOL_RUN_BODIES`), and
`validateToolRuns(definition, doc)` holds a document to one of
`TOOL_RUN_DEFINITIONS`. A run is closed; what the tool said (an update's
`details`, a result's `content` and `details`) and a tool's `parameters`,
its own JSON Schema, are copied whole and open. The same version adds the
`tool-run.started`, `tool-run.progress`, `tool-run.completed` and
`tool-run.failed` events and the journal's `tool-run` line, written when a run
ends, with the parameters as they were sent. It also holds the first release
of `image-provenance.schema.json` and `cost-estimate.schema.json` (ADR-0086).

## Research

`src/research.mjs` (ADR-0095, contracts 0.23.0) has where the two records are
(`<level>/research/sources/<id>.json`, `<level>/references/<id>.reference.json`,
one rule at every level), what a level sees of the levels above it (the nearest
of each id), and the citations of a text in Pandoc's notation, `[@id, p. 33]`.

`referenceLook(root, project)` is what every door asks before a file becomes
material: `refusal(file)` is a sentence when the file is a picture kept as
`reference-only`, by a record beside it or by its bytes anywhere in the
project, and a provider's still by its bytes whatever its record says since. While a
record of the project cannot be read it refuses every picture a person's record does
not free, naming the record. Make one for the whole of a piece of work: it reads the project's
records once. A picture encoded again or cropped is another file, and is not
recognised.

## A path held inside a folder

`src/path-guard.mjs` (#280) is the studio's one guard of a path a tool is
given: `guardPath(root, path)` refuses it by its text and by where it really
leads, links followed, and answers the place to read or write. The agent's
tools hold a unit's paths by it (`studio/agent/src/trust-guards.ts`), and
`@studio/film` a film's.

`src/write-place.mjs` (ADR-0104) is that guard as whoever writes asks it:
`writePlace(library, unit, target)`, and `writePlaceSync` where nothing can
wait, answer where to write, or throw `PathRefused`, before anything is made.

## The names that address a unit

`src/unit-address.mjs` (ADR-0097) holds the names a unit is addressed by,
before the layout makes a path of them: `guardUnitNames(params)` refuses, with
the layout's `UnitNameError` (`UNIT_NAME`), any parameter that names a unit
(`channel`, `series`, `episode`, `film`, `scene`, `shot`, `project`, `owner`,
and `source` where the caller says it is one) and is not one folder's name: a
separator, `..`, a NUL, nothing, or a leading `.` or `_` (but for a film's
`_`). It need not be a slug. The gateway asks it of every route's address and
the agent of every tool's parameters, each in one place, so a route or a tool
asks nothing: `guardUnitNamesWithin(value, { free })` holds the words that name
a unit at any depth of a query, a body or a call, but in the places listed as
free. It does not look at the disk: a unit that is a link is a unit.

## Series templates

`src/series-templates.mjs` exports:

- `validateSeriesTemplate(manifest)`: closed manifest shape and canonical filenames,
  including the optional `sheet.instants` rules a layout sheet adds (avg-3th.1).
- `validateTemplateBundle({manifest, files})`: exact UTF-8 manifest text and a
  filename → UTF-8 text map; verifies every file hash and compiles the self-contained
  Draft 2020-12 data schema. No filesystem access or schema downloads.
- `instantiateEpisodeSpec(bundle, episodeRef)`: a fresh revision-1 draft,
  pinned to the manifest's hash, with `__FILL__` markers retained. No writes.
- `validateEpisodeSpec(spec, bundle)`: compile-ready validation: exact pin,
  no remaining placeholders (even embedded in text), and the series data schema.
  No coercion, default insertion or field removal.
- `validateSeriesReference(reference)`: descriptor shape and approval artifact
  bindings, **not** a signature/file trust check or approval operation.
- `placeholderPaths(data)`: JSON paths of unresolved content.

`src/sheet-reviews.mjs` (`avg-3th.2`) is the review of a layout sheet: a
gate review of stage `layout-sheet`, signed with the operator key, bound to
the sheet's `inputsHash` (its plan) and to `sheet.json` and the grid (its
outputs). `buildSheetReview` builds it unsigned; `verifySheetReview` answers
`approved`, `rejected`, `stale` (another sheet) or `invalid`, checking the
signature only when given the key.

`src/series-references.mjs` (`avg-jao.6`) is where a descriptor becomes a
verdict: `verifySeriesReference({seriesDir, templateId, referenceId, key})`
reads the descriptor, its signature, a withdrawal, the files, the pinned
release and the provenance, and answers `trusted`, `withdrawn`, `invalid` or
`unverifiable`; `buildReferenceApproval` and `buildReferenceWithdrawal` build
the receipts the operator's CLI signs. It reads files and never writes them.

`src/person-key.mjs` tells who signed a thing without their secret. The operator
key gives a pair of Ed25519 keys, always the same: `personKeyOf(operatorKey)` is the
public one, the person's id, for an operator key of 43 characters of base64url that
spell 32 bytes, with more than 10 different ones among them; `signAs(operatorKey, kind, doc)` signs a document whole,
and `verifyAs(personKey, kind, doc, signature)` checks it with the id alone, and never
throws. It says which key signed, not whose it is, whether it is trusted, or when.
Another operator key is another person. A runtime that cannot do it (Bun before 1.4.5) is
refused by a sentence, `whyNoPersonKeys`, and gives no key.

Validators return `{code, path, message}[]`. Instantiation throws on invalid
bundles or episode identities. Bundle validity alone does not prove its unfilled
defaults can form a valid episode: validate a filled example before release.

The three release files are `FORMAT.md`, `episode-spec.schema.json` and
`episode-spec.template.json`; the last contains the series data object, not
an envelope. The manifest names reviewed, versioned compiler/validator registry
entries, never executable workspace paths. Canonical storage paths come from
`src/layout.mjs`.

See [ADR-0037](../../docs/adr/0037-series-templates-pin-editorial-standards.md)
for release, approval, snapshot and integration rules. The fixture in
`fixtures/series-template/example/` is deliberately synthetic: it does not
represent an approved production, registered compiler or available media.
Runtime compiler/promotion integration is not implemented by these helpers.

## Vocabulary

Canonical capabilities (from `src/vocabulary.mjs`):

| Capability | Description |
|---|---|
| `image.generate` | Generate images from prompts |
| `image.edit` | Edit or transform existing images |
| `speech.synthesize` | Text-to-speech synthesis |
| `graphics.render` | Local exact-graphics rendering |
| `terminal.record` | VHS terminal recording |
| `video.compose` | FFmpeg video composition |
| `media.probe` | Media file inspection |

Artifact kinds: `markdown`, `json`, `yaml`, `audio`, `video`, `image`, `captions`, `tape`, `directory`.

## Bindings

TypeScript bindings are generated by `npm run bindings:generate` and verified in sync by `npm run bindings:check` (wired into `npm run check`). Generated files live in `bindings/ts/`.

**Python bindings are deferred** (ADR-0028). The TTS worker and any future Python consumers will use JSON Schema directly or adopt a codegen step when needed, avoiding untested dual-language surface area.

## Release rule

Contracts use semantic package versions and explicit resource `apiVersion` values. Canonical records are closed by default; extensibility uses preserved `metadata`, namespaced `extensions`, and open-vocabulary identifiers. Breaking changes require a new resource version and migration fixtures. Generated bindings are tested against the same fixtures to prevent cross-language drift.

## Contract documentation

- [`docs/contract-catalog.md`](docs/contract-catalog.md)
- [`docs/compatibility-policy.md`](docs/compatibility-policy.md)
- [`docs/wire-conventions.md`](docs/wire-conventions.md)
- [`docs/identity-and-provenance.md`](docs/identity-and-provenance.md)
- [`docs/workspace-and-policy.md`](docs/workspace-and-policy.md)

Run `bun run check` (or `npm run check`) to validate schemas, execute compatibility fixtures, verify bindings, and run tests.

Install with `bun install`.

## Plan

Work is tracked once, for the whole repository, at its root; this module keeps no plan of its own.
