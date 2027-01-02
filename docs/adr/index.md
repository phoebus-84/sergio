# Decision records

Each record keeps the decision as it was taken; its Status says whether it
still holds. Read the Status before the decision: a superseded or amended
record describes code that has since changed.

| ADR | Decision | Status |
|---|---|---|
| [0001](./0001-series-pipelines-use-explicit-inheritance) | Series pipelines use explicit inheritance | Accepted. |
| [0002](./0002-pi-directs-a-deterministic-pipeline-runtime) | Pi directs a deterministic pipeline runtime | Accepted. |
| [0003](./0003-production-state-is-filesystem-first) | Production state is filesystem-first | Accepted. |
| [0004](./0004-channels-and-series-are-distinct) | Channels and series are distinct | Accepted. |
| [0005](./0005-artifact-formats-follow-ownership) | Artifact formats follow ownership | Accepted, amended. |
| [0006](./0006-autopilot-is-bounded-not-unattended) | Autopilot is bounded, not unattended | Accepted. |
| [0007](./0007-fal-uses-a-dedicated-provider-adapter) | fal uses a dedicated provider adapter | Accepted. |
| [0008](./0008-qwen-tts-runs-as-a-long-lived-worker) | Qwen3-TTS runs as a long-lived worker | Accepted. |
| [0009](./0009-ffmpeg-compiles-a-typed-edit-timeline) | FFmpeg compiles a typed edit timeline | Superseded by [ADR-0034](0034-a-layered-kit-based-edit-timeline). |
| [0010](./0010-visual-continuity-is-an-artifact) | Visual continuity is an artifact | Accepted, partly implemented. |
| [0011](./0011-multi-video-requests-spawn-independent-episodes) | Multi-video requests spawn independent episodes | Accepted, partly implemented. |
| [0012](./0012-feedback-is-anchored-and-revisions-propagate-staleness) | Feedback is anchored and revisions propagate staleness | Accepted. |
| [0013](./0013-the-browser-connects-through-an-agent-gateway) | The browser connects through an Agent Gateway | Accepted, amended by [ADR-0048](0048-tools-written-once-served-to-any-harness): the gateway runs a Pi process or a Claude Agent SDK session (`AVG_AGENT_BACKEND`). |
| [0014](./0014-repository-inputs-are-pinned-and-untrusted) | Repository inputs are pinned and untrusted | Accepted. |
| [0015](./0015-stages-request-capabilities-not-providers) | Stages request capabilities, not providers | Accepted. |
| [0016](./0016-youtube-rendering-not-publishing-defines-the-mvp) | YouTube rendering, not publishing, defines the MVP | Accepted. |
| [0017](./0017-contracts-are-versioned-in-a-dedicated-module) | Contracts are versioned in a dedicated module | Accepted, amended by [ADR-0028](0028-contracts-scope-six-schema-families-with-typescript-bindings): bindings are TypeScript only. |
| [0018](./0018-typescript-is-the-control-plane-python-isolated-to-mlx) | TypeScript is the control plane; Python is isolated to MLX | Accepted, amended. |
| [0019](./0019-mvp-captions-use-narration-segment-timing) | MVP captions use narration-segment timing | Partly superseded by [ADR-0038](0038-word-timing-comes-from-forced-alignment). |
| [0020](./0020-exact-technical-graphics-are-rendered-locally) | Exact technical graphics are rendered locally | Accepted. |
| [0021](./0021-generated-media-is-immutable-and-not-auto-committed) | Generated media is immutable and not auto-committed | Accepted. |
| [0022](./0022-modules-have-independent-git-and-beads-history) | Modules have independent Git and Beads history | Superseded by [ADR-0032](0032-single-repository-with-reusable-packages). |
| [0023](./0023-flat-workspace-layout-and-legacy-freeze) | Workspace layout is flat channel/series/episode nesting; the existing library is frozen as legacy | Superseded. |
| [0024](./0024-canonical-pipeline-manifest-owned-by-contracts) | The runtime-parsed pipeline manifest shape is canonical and its schema lives in contracts | Accepted. |
| [0025](./0025-editorial-and-capability-stage-types) | Stages are typed editorial or capability; "llm" is not a capability | Accepted for pipeline manifests. |
| [0026](./0026-capability-dispatch-via-package-imports) | Capability dispatch uses in-proc TypeScript package imports; HTTP only for the Python TTS worker | Accepted, amended. |
| [0027](./0027-the-gateway-never-produces-artifacts) | The gateway never produces artifacts | Accepted, amended by [ADR-0085](0085-the-gateway-runs-the-agents-tools-for-the-operator): the gateway hosts one of the agent's tools when the operator asks, and the tool produces. |
| [0028](./0028-contracts-scope-six-schema-families-with-typescript-bindings) | Contracts owns six schema families plus capability vocabulary; bindings are TypeScript-only for the MVP | Accepted. |
| [0029](./0029-skills-single-source-of-truth) | video-built-in-pipelines is the single source of truth for production skills | Accepted, amended. |
| [0030](./0030-secrets-are-environment-only-and-dev-auth-is-explicit) | Secrets live only in the environment; development auth is an explicit opt-in | Accepted. |
| [0031](./0031-bun-is-the-javascript-package-manager) | Bun is the package manager for all TypeScript modules | Accepted. |
| [0032](./0032-single-repository-with-reusable-packages) | One repository, split into reusable packages and the product | Accepted. |
| [0033](./0033-blender-is-a-reusable-scene-provider) | Blender is a reusable scene provider with editable handoffs | Accepted for the initial Pi-directed Blender integration. |
| [0034](./0034-a-layered-kit-based-edit-timeline) | A layered, kit-based edit timeline | Accepted. |
| [0035](./0035-shared-material-is-pinned-never-copied) | Shared material is pinned, never copied | Accepted. |
| [0036](./0036-the-studio-renders-episodes-through-the-edit-timeline) | The studio renders episodes through the edit timeline | Accepted. |
| [0037](./0037-series-templates-pin-editorial-standards) | Series templates pin editorial standards | Accepted. |
| [0038](./0038-word-timing-comes-from-forced-alignment) | Word timing comes from forced alignment against the text | Accepted (`avg-8hs.2`). |
| [0039](./0039-format-kits-share-frozen-libraries) | Format kits share frozen libraries | Accepted (`avg-dcf.3`). |
| [0040](./0040-channel-themes-carry-the-look-as-data) | Channel themes carry the look as data | Accepted (`avg-dcf.4.1`), amended by [ADR-0061](0061-the-application-keeps-only-generic-kits): of the ten neutral 16:9 lesson-stage kits only `brand-mark@2.0.0` is still the application's; the other nine were retired with their format. |
| [0041](./0041-a-series-release-carries-its-own-code) | A series release carries its own code | Accepted (`avg-d1x`, phase 1). |
| [0042](./0042-kits-a-channel-or-series-carries) | Kits a channel or a series carries | Accepted (`avg-d1x`, phase 2). |
| [0043](./0043-the-toolbox-for-library-code) | The toolbox for a channel's and a series' code | Accepted (`avg-d1x`, phase 3), amended by [ADR-0061](0061-the-application-keeps-only-generic-kits): the library modules `lesson-stage`, `lesson-tools` and `interprete` are removed, so a sealed kit that imports one no longer loads. |
| [0044](./0044-the-application-ships-no-channel) | The application ships no channel's format | Accepted (`avg-d1x`, phase 4). |
| [0045](./0045-a-channel-is-its-own-repository) | A channel is its own repository; its media are named by hash | Accepted (`avg-d1x`, phase 5). |
| [0046](./0046-archive-media-carry-licence-and-evidence) | Archive media carry their licence and its evidence | Accepted (`avg-fe8.2`). |
| [0047](./0047-audio-edits-are-recipes) | Audio edits are recipes: cut on words, mixed, mastered, reproducible | Accepted (`avg-8hs.5`). |
| [0048](./0048-tools-written-once-served-to-any-harness) | The agent's tools are written once, for Pi, and served to other harnesses over MCP | Accepted, amended by [ADR-0058](0058-sergio-works-in-a-studio-folder): a plugin or a studio folder starts the server, not the repository's `.mcp.json`; and by [ADR-0085](0085-the-gateway-runs-the-agents-tools-for-the-operator): the gateway is one more host of the tools, for the operator. |
| [0049](./0049-channel-media-use-a-content-addressed-s3-remote) | Channel media use a content-addressed S3 remote | Proposed in the implementation of [issue #74](https://github.com/phoebus-84/sergio/issues/74). |
| [0050](./0050-a-film-is-produced-at-three-levels) | A film is produced at three levels, each with its own cut and renders | Accepted. |
| [0051](./0051-portable-qwen-inference) | Portable Qwen inference preserves the worker boundary | Proposed in [PR #95](https://github.com/phoebus-84/sergio/pull/95). |
| [0052](./0052-a-character-is-a-record-and-takes-any-form) | A character is a record, and takes any form | Proposed. |
| [0053](./0053-music-is-code-rendered-offline) | Music is Strudel code, rendered offline by the engine the studio plays it with | Accepted; amended by ADR-0055. |
| [0054](./0054-styles-are-optional-parametric-templates) | Styles are optional, parametric templates | Accepted. |
| [0055](./0055-comfyui-is-a-generic-local-generation-backend) | ComfyUI is a generic local generation backend, and generated music is a source of its own | Proposed. |
| [0056](./0056-machines-are-declared-once) | The operator's machines are declared once, and the tools route by them | Accepted. |
| [0057](./0057-atlas-builds-location-sets-behind-world-capabilities) | World Labs Atlas builds a location's 3D set, behind `world.*` capabilities | Accepted. |
| [0058](./0058-sergio-works-in-a-studio-folder) | Sergio works in a studio folder; the repository is its developer's | Accepted. |
| [0059](./0059-a-drawn-face-moved-by-one-face-timeline) | A character's face is drawn, and one face timeline moves it in every form | Accepted; amended by [ADR-0061](0061-the-application-keeps-only-generic-kits) (the application ships no vector figure). |
| [0060](./0060-disposable-machines-run-batches-on-request) | Rented machines are declared like the others, started only on request, and fed whole batches | Proposed (2026-11-29), revised 2026-12-08. |
| [0061](./0061-the-application-keeps-only-generic-kits) | The application keeps only generic kits | Accepted. |
| [0062](./0062-the-engine-ships-as-a-package-per-system) | The engine ships as a package per system, and says which contracts it carries | Accepted; the packages are attached to a release by hand until a follow-up has the release workflow do it. |
| [0063](./0063-the-answers-a-client-of-the-gateway-reads-are-schemas) | The answers a client of the gateway reads are schemas in the contracts | Accepted. |
| [0064](./0064-the-gateway-keeps-a-units-session-with-the-agent) | The gateway keeps a unit's session with the agent, in the unit's folder | Accepted. |
| [0065](./0065-a-text-file-is-written-and-read-through-the-gateway-in-one-way) | A text file is written and read through the gateway in one way | Proposed; accepted when the change that implements it (#211, #234, #230) is merged. |
| [0066](./0066-a-librarys-pipelines-are-read-from-its-pipelines-folders) | A library's pipelines are read from its `pipelines/` folders, nearest first | Proposed; accepted when the change that implements it (#253) is merged. |
| [0067](./0067-a-claim-given-back-is-recorded-as-released) | A claim given back is recorded as `stage-released`, and is not a try | Proposed; accepted when the change that implements it (#237) is merged. |
| [0068](./0068-the-operator-takes-an-attended-stage-for-the-agent) | The operator takes an attended stage for the agent, and only they close it | Proposed; accepted when the change that implements it (#216) is merged. |
| [0069](./0069-a-decision-names-what-it-is-about) | A decision on a stage names what it is about, and older engines do not read it | Proposed; accepted when the change that implements it (#215) is merged. |
| [0070](./0070-what-is-edited-through-the-gateway-is-journaled) | What is edited through the gateway is journaled, with whose credential asked | Proposed; accepted when the change that implements it (#229, #189) is merged. |
| [0071](./0071-a-library-file-is-served-to-a-signed-address) | A library file is served to a signed address, and only under the gateway's own names | Proposed; accepted when the change that implements it (#221) is merged. |
| [0072](./0072-measures-of-a-delivered-file-are-written-once) | What is measured in a delivered file is written once, in `@av/media-measure` | Accepted. |
| [0073](./0073-the-operator-chooses-how-far-the-agent-is-held-to-the-tools) | The operator chooses how far the studio holds the agent to its tools | Proposed; accepted when the change that implements it (#169) is merged. |
| [0074](./0074-an-integration-describes-itself-and-is-handed-the-studios-services) | An integration describes itself, and the studio hands it its services | Accepted; step 1 begun. |
| [0075](./0075-the-gateway-drives-pi-over-its-rpc) | The gateway drives Pi over Pi's own RPC, and says the agent's session in one vocabulary for either backend | Proposed; accepted when the change that implements it (#206) is merged. |
| [0076](./0076-the-gateway-drives-codex-over-its-app-server) | The gateway drives Codex over `codex app-server`, a third backend in the same vocabulary | Proposed; accepted when the change that implements it (#271) is merged. |
| [0077](./0077-one-file-one-key) | A file of the library has one key, and every change of it, its lock and its history go by it | Proposed; accepted when the change that implements it (#251, #264) is merged. |
| [0078](./0078-the-studio-chooses-the-agents-model-and-effort) | The studio chooses the agent's model and effort, and a person reads what runs | Proposed; accepted when the change that implements it (#269, #270) is merged. |
| [0079](./0079-the-gateway-refuses-in-one-shape) | The gateway refuses in one shape, says no machine's paths, and answers 404 for what is not in the library | Proposed; accepted when the change that implements it (#186, #255, #200, #254) is merged. |
| [0080](./0080-the-stored-review-thread-is-the-contract) | The review thread as it is stored is the contract | Proposed; accepted when the change that implements it (#187) is merged. |
| [0081](./0081-a-files-measures-are-kept-by-its-hash-in-its-projects-cache) | What a file is measured to be drawn small is kept by its hash in its project's `.cache`, never beside it | Proposed; accepted when the change that implements it (#220) is merged. |
| [0082](./0082-a-film-and-a-scene-say-how-they-are-meant-to-be-made) | A film and a scene say how they are meant to be made, part by part, as a preference | Proposed; accepted when the change that implements it (#300) is merged. |
| [0083](./0083-a-route-makes-a-unit-once-a-tool-ensures-one) | A route makes a channel or a series once; the agent's tools ensure one | Proposed; accepted when the change that implements it (#299) is merged. |
| [0084](./0084-what-replaces-a-file-keeps-what-it-replaced) | What replaces a file keeps what it replaced, whoever does it and whatever its size | Proposed; accepted when the change that implements it is merged. |
| [0085](./0085-the-gateway-runs-the-agents-tools-for-the-operator) | The gateway runs the agent's own tools for the operator | Proposed; accepted when the change that implements it is merged. |
| [0086](./0086-a-picture-says-what-made-it-and-a-cost-can-be-asked-first) | A picture says what made it, a person chooses with what, and a cost can be asked first | Proposed; accepted when the change that implements it is merged. |
| [0087](./0087-a-films-media-are-found-by-what-they-show) | Media are found by what they show, for an episode as for a film, with a model on the person's machine | Proposed; accepted when the change that implements it is merged. |
| [0088](./0088-what-a-tool-makes-is-in-the-history-like-an-edit) | What a tool makes is in the history like a hand's edit | Proposed; accepted when the change that implements it is merged. |
| [0089](./0089-a-fal-price-is-a-rule-in-the-models-profile) | A fal price is a rule written in the model's profile, with the day it was read, and one function reads it | Proposed; accepted when the change that implements it (#310) is merged. |
| [0090](./0090-what-the-agent-writes-by-itself-is-in-the-history) | What the agent writes by itself in a turn is in the history, found when the turn ends | Proposed; accepted when the change that implements it is merged. |
| [0091](./0091-a-model-is-a-profile) | A model is a profile, in one shape whoever runs it | Proposed; accepted when the change that implements it is merged. |
| [0092](./0092-a-role-is-a-kind-of-work-a-model-is-asked-for) | A role is a kind of work a model is asked for, and whether a model fits it is computed | Proposed; accepted when the change that implements it is merged. |
| [0093](./0093-a-tool-that-holds-its-process-runs-in-one-of-its-own) | A tool that holds its process runs in one of its own | Proposed; accepted when the change that implements it is merged. |
| [0094](./0094-a-person-frees-the-space-of-what-is-kept) | A person frees the space of what is kept, and what went is said | Proposed; accepted when the change that implements it is merged. |
| [0095](./0095-research-has-a-shape) | Research has a shape: sources, citations, and pictures that are never material | Proposed; accepted when the change that implements it is merged. |
| [0096](./0096-a-model-is-resolved-by-its-role-and-the-choice-is-recorded) | A model is resolved by its role, and the choice is recorded | Proposed; accepted when the change that implements it is merged. |
| [0097](./0097-a-unit-is-addressed-by-names-held-in-one-place) | A unit is addressed by names, held in one place, and a link its owner made is a unit | Proposed; accepted when the change that implements it is merged. |
| [0098](./0098-a-series-and-its-episodes-from-the-application) | A series and its episodes from the application | Proposed; accepted when the change that implements it is merged. |
| [0099](./0099-an-episodes-spec-sources-and-footage-from-the-application) | An episode's spec is decided on, its sources pinned and its footage logged from the application | Proposed; accepted when the change that implements it is merged. |
| [0100](./0100-what-the-archives-are-asked-goes-only-where-the-provider-says) | What the archives are asked goes only where the provider says | Proposed; accepted when the change that implements it is merged. |
| [0101](./0101-what-a-providers-answer-names-is-fetched-only-as-public) | What a provider's answer names is fetched only as public, and a key stays with its host | Proposed; accepted when the change that implements it is merged. |
| [0102](./0102-a-model-is-proven-in-a-stage-by-a-persons-approval) | A model is proven in a stage by a person's approval of what it made | Proposed; accepted when the change that implements it is merged. |
| [0103](./0103-a-request-that-starts-paid-work-is-made-once) | A request that starts paid work is made once | Proposed; accepted when the change that implements it (#333) is merged. |
| [0104](./0104-a-tool-writes-and-probes-only-inside-its-unit) | A tool writes and probes only inside its unit | Proposed; accepted when the change that implements it is merged. |
| [0105](./0105-an-assets-generations-are-read-from-its-history) | An asset's generations are read from its history, and its prompt is a file with versions | Proposed; accepted when the change that implements it is merged. |
| [0106](./0106-a-result-is-chosen-and-a-run-is-undone-as-one-step) | A result is chosen, and a run is undone, as one step of the history | Proposed; accepted when the change that implements it is merged. |
| [0107](./0107-a-spec-sent-back-holds-the-building-of-its-episode) | A spec sent back holds the building of its episode | Proposed; accepted when the change that implements it is merged. |
| [0109](./0109-what-a-search-found-is-shown-by-the-engine) | What a search found is shown by the engine, and what can be searched is listed by it | Proposed; accepted when the change that implements it is merged. |
| [0111](./0111-a-cuts-draft-is-played-by-the-page-from-proxies-the-engine-makes) | A cut's draft is played by the page, from proxies the engine makes | Proposed; accepted when the change that implements it is merged. |
| [0112](./0112-a-cuts-history-is-its-own) | A cut's history is its own, and an undo is a new revision | Proposed; accepted when the change that implements it is merged. |
| [0113](./0113-a-clip-is-turned-off-linked-and-a-track-moved) | A clip is turned off or linked, and a track is moved, in the cut itself | Proposed; accepted when the change that implements it is merged. |
| [0114](./0114-a-credential-goes-only-to-a-host-the-engine-or-a-person-names) | A credential goes only to a host the engine names, or a person names in the environment | Proposed; accepted when the change that implements it is merged. |
| [0115](./0115-what-a-person-pays-is-set-by-nothing-the-agent-can-write) | What a person pays is set by nothing the agent can write | Proposed; accepted when the change that implements it is merged. |
| [0116](./0116-an-episode-has-a-cut) | An episode has a cut, addressed by its three names | Proposed; accepted when the change that implements it is merged. |
| [0117](./0117-a-section-of-an-episode-is-rendered-to-a-file-of-its-own) | A section of an episode is rendered to a file of its own | Proposed; accepted when the change that implements it is merged. |
| [0118](./0118-a-series-and-a-channel-have-a-history-of-their-own-files) | A series and a channel have a history of their own files | Proposed; accepted when the change that implements it is merged. |
| [0119](./0119-a-series-says-how-it-is-made-and-an-episode-corrects-it) | A series says how it is made, and an episode corrects it for itself | Proposed; accepted when the change that implements it is merged. |
| [0120](./0120-characters-casts-and-places-are-read-as-the-engine-casts-them) | Characters, casts and places are read as the engine casts them, following no link | Proposed; accepted when the change that implements it is merged. |
| [0121](./0121-a-person-is-a-public-key) | A person is a public key, made from their operator key | Proposed; accepted when the change that implements it is merged. |
| [0123](./0123-ffmpeg-is-found-one-way) | FFmpeg is found one way | Accepted. |
| [0124](./0124-an-error-says-whether-its-requests-key-is-still-held) | An error says whether its request's key is still held | Proposed; accepted when the change that implements it (#399) is merged. |
| [0125](./0125-making-a-unit-takes-a-request-key) | Making a unit takes a request's key, and is made once | Proposed; accepted when the change that implements it is merged. |
| [0126](./0126-a-stages-status-says-who-accepts-it) | A stage's status says who accepts it, before it waits for anyone | Proposed; accepted when the change that implements it is merged. |
| [0127](./0127-in-a-shared-channel-a-decision-says-whose-it-is) | In a channel that several people decide in, a decision says whose it is | Proposed; accepted when the changes that implement it are merged. |
| [0128](./0128-a-tool-of-a-model-at-fal-is-its-profile-and-falwork) | A tool of a model at fal is its profile and `falWork` | Proposed; accepted when the change that implements it is merged. |
| [0129](./0129-a-person-casts-by-the-functions-the-agent-does) | A person casts by the functions the agent does, and a cast is kept as any file is | Proposed; accepted when the change that implements it is merged. |
| [0130](./0130-what-of-a-channel-travels) | What of a channel travels, and what stays on each machine | Proposed; accepted when the change that implements it is merged. |
| [0131](./0131-an-episodes-cut-is-laid-from-its-sections-and-its-sounds) | An episode's cut is laid from its sections and its sounds | Proposed; accepted when the change that implements it is merged. |
| [0132](./0132-what-the-gateway-writes-and-answers-is-held-where-it-leaves) | What the gateway writes and answers is held where it leaves | Proposed; accepted when the change that implements it is merged. |
| [0133](./0133-a-channel-and-a-series-have-places-of-their-own) | A channel and a series have places of their own | Proposed; accepted when the change that implements it is merged. |
| [0134](./0134-a-person-makes-and-changes-a-character-by-the-functions-the-agent-does) | A person makes and changes a character by the functions the agent does | Proposed; accepted when the change that implements it is merged. |
| [0135](./0135-what-an-earlier-review-holds-where-nobody-is-asked-now) | What an earlier review holds, where nobody is asked now | Proposed; accepted when the change that implements it is merged. |
| [0136](./0136-who-may-change-who-decides) | Who may change who decides | Proposed; accepted when the change that implements it is merged. |
| [0137](./0137-the-3d-sets-of-a-channels-and-a-series-places) | The 3D sets of a channel's and a series' places | Proposed; accepted when the change that implements it is merged. |
| [0138](./0138-a-sets-record-is-the-engines) | A 3D set's record is the engine's, a film's as a shared place's | Proposed; accepted when the change that implements it is merged. |
| [0139](./0139-a-file-of-a-level-is-read-by-one-careful-reader) | A file of a level is read by one careful reader, and a journal's place is the engine's | Proposed; accepted when the change that implements it is merged. |
| [0140](./0140-who-may-change-who-reviews-a-layout-sheet) | Who may change who reviews a layout sheet | Proposed; accepted when the change that implements it is merged. |
| [0141](./0141-a-unit-under-way-that-asks-a-person-is-a-persons-to-move) | A unit under way that asks a person is a person's to move | Proposed; accepted when the change that implements it is merged. |
| [0142](./0142-a-units-full-journal-is-set-aside-by-a-person) | A unit's full journal is set aside by a person, and work goes on in a new one | Proposed; accepted when the change that implements it is merged. |

_Generated by `tools/gen-docs.mjs` from the records' Status sections. Edit those, not this file._
