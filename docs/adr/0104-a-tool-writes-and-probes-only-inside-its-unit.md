# ADR-0104: A tool writes and probes only inside its unit

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0088](0088-what-a-tool-makes-is-in-the-history-like-an-edit) (how what a
tool makes is put in its unit),
[ADR-0097](0097-a-unit-is-addressed-by-names-held-in-one-place) (the names of a
unit, and a link its owner made) and
[ADR-0101](0101-what-a-providers-answer-names-is-fetched-only-as-public) (what
FFmpeg may open). Amends
[ADR-0085](0085-the-gateway-runs-the-agents-tools-for-the-operator): a person
may run `pva_probe_media`, and the links it left open are held.

## Context

A tool's parameters come from the agent and, through the gateway, from a form a
person fills in a window. Many of them end in a path. A path is held by its
text and by where it really is: a folder on the way may be a link. The guard
that follows links has been there since issue 280, and what a tool makes at the
end of a call goes through it (ADR-0088). Some writers were older than either,
or wrote a record of their own beside it, and some asked after they had made a
folder.

A program is a reader too. FFmpeg and FFprobe open what a playlist lists, so a
file inside a unit could stand for one that is not.

## Decision

1. **A tool that writes, writes where the unit really is; a tool that reads a
   file a caller names, reads it inside the unit.** One guard says it:
   `guardPath` (`studio/contracts/src/path-guard.mjs`), and for whoever writes
   `writePlace` and `writePlaceSync` (`write-place.mjs`, beside it), which were
   the agent's and are now in the contracts, so that the film, the episode, the
   style, the cast, the runtime and the gateway ask the same one.
2. **A place is checked before anything is made in it**: no folder, no lock, no
   temporary file, no render, no question to an archive.
3. **The unit is where its owner keeps it.** A unit, a level or a film that is
   itself a link to another disk is that unit (ADR-0097), and is written there.
   What is refused is a link inside it that leads out of it. A link that stays
   inside is followed.
4. **No program is started through a shell with a caller's text in the
   command.** Arguments are a list.
5. **A file a person names is opened alone.** `@av/media-input` says, in one
   place, the protocols (`file,crypto,data`, as ADR-0101 has them) and the
   formats FFmpeg and FFprobe may open: media that is whole in one file. A
   playlist is refused before anything it lists is looked at. Formats are
   listed as those allowed: FFmpeg has no list of those refused, and one it
   does not know is then refused. The options go before each `-i`.
6. **A clip of the footage that lacks what a stop left out is completed by
   bringing the same file in again.** It was the smaller change: the call has the file, and
   finds the clip by its bytes already. What is made is said in `made`; what a
   person said of the clip stays; what is there is not made again, unless its
   file is gone.

## The family

Every `pva_*` tool, and every function a route calls, that joins a caller's
text into a path and then writes, makes a folder, reads, or hands it to a
program.

### Held already

| What | By |
| --- | --- |
| What a making tool puts in its unit: pictures, clips, speech, sounds, music, models, rigs, faces, Blender's and ComfyUI's outputs, graphics, a cut's and an episode's render | `putInUnit`, `placeOutputs`, `withStaging` |
| `pva_face_timeline`'s file: no folder is made before the place is asked | `writePlaceSync`, since ADR-0088 |
| The files those tools are given: pictures, sounds, models, references, consent records, workflow inputs, narration's own | `guardEpisodePath`, `guardWorkspacePath`, `readCheckedFile` |
| `pva_derive_media`, `pva_reuse_local_media`, `pva_check_provenance`, `pva_mapillary` | `mediaPath`, which follows links |
| `pva_inspect_media`, `pva_add_research_source`, `pva_save_reference_picture`, `pva_create_source`, `pva_create_channel`, `_series`, `_episode` | `guardPath`, `writePlace` |
| An audio edit's sources | their real path |
| The gateway's write, create, upload, delete, restore, media measures and episode manifest | `placeIn`, `realPlaceWithin` |

### Mended here

| What | What holds now |
| --- | --- |
| `pva_edit_audio`: its file and two records | asked before a take is read or anything is rendered |
| `pva_ingest_footage`, `pva_footage`, the footage routes, of a film and of an episode | the log, the media, the sheets and the proxies, before the file is read |
| `pva_probe_media` | the file inside the unit, a list of arguments, no playlist, a stop heard |
| `pva_create_film`, `_scene`, `_shot` and their routes | the unit's folder; a film's name is held before its styles are looked for |
| A cut's write, its lock and record (`pva_edit_cut`, `pva_assemble_cut`, the cut's routes) | before the lock is made |
| A cut's sources and effects' files, and the media a shot is assembled from | read inside the unit or the film: a problem `outside` of the cut, said by its check, that stops a render |
| `pva_apply_style`, `pva_set_style`, `pva_save_style`, the style's pin; `pva_create_character`, `pva_update_character`, `pva_cast` | the level's or the owner's folder; a release's entry is a file of the release |
| `pva_register_take`, `pva_align_take`, `pva_verify_take` | a take's id is a name before its audio is written; the takes document, the timing and the report |
| `pva_init_spec`, `pva_upgrade_spec`, `pva_propose_reference`, `pva_build_timeline`, `pva_record_sheet_reading`, `pva_compare_versions`, `pva_fetch_media` | the file or folder each writes |
| `pva_render_terminal` | the tape it reads, the tape and the recording it writes; a name has no line break |
| `pva_compose_multitrack_video`'s cues; a take's timing and audio for a face; the pictures a rig's sheet names, for `pva_release_model` | read inside the unit |
| `POST {level}/move` | both folders; a link that is itself moved is moved as it is |
| `within` of the music routes; review threads; a film unit's `control` | the folder or file, `403` or `409 outside` |
| A stage's declared outputs, and a take put in place | inside the episode, links followed |

### Left, and why

| What | Why |
| --- | --- |
| Paths a unit's own documents hold, that no parameter gives: the segments of a narration manifest, a rig's clips and earlier sheet, a location's records, a pin's source, the record of a render of music | they are read, by tools whose documents have a contract of their own; holding each at its reader is one more check per tool, and where a document is validated is where it belongs. That needs a design |
| `pva_run_job`: the declaration it runs, and a job's results | a declaration is commands, by what it is, held by the text of its path to the library's and the kit's `jobs/`; whether one may be a link is a question of who may write jobs |
| `pva_blender_create_scene` and a `.blend` that names other files | what a scene opens is Blender's to follow; ADR-0085 leaves the tool out |
| A character's release whose tree has links in it | followed on purpose: what a release shows is what it points at |
| The reference look of a cut being saved | it compares a file's bytes with the references', and says only whether it is one |
| What `pva_register_take` and `pva_align_take` replace (a take's audio, its timing, the takes document) is not kept in the history | needs the step on an asset's generations; where they write is held here, and neither is offered to the operator |
| A scene's sequence, refused after the scene is made | it is a name in the film's manifest and no path; a test holds that the scene made is said to be the person's |
| Caches (`.cache/remotion`, previews) | the machine's own, made again |
| `GET` of files, listings and an old revisions record | issue 293, the owner's decision |
| Taking a file by its full path (`pva_ingest_footage`, `pva_save_reference_picture`) | what they are for |
| The race between the check and the write | the check is asked right before; closing it needs the system's own means, which `readCheckedFile` has for reading on Linux |

### Programs, and the text they are given

- **Through a shell, mended**: `pva_probe_media`; the delivery QA of
  `@av/video-composer`, which a stage runs on a render; two questions of
  `pva_capability_status`, which held no caller's text.
- **Commands for another machine** (`@av/jobs`, `@av/render-worker`,
  `@av/machines`, ComfyUI's installer) go through SSH as text, which is what SSH
  takes: each value is quoted (`shellQuote`, `shellPath`, `quote`). In
  `qwen-rented.ts` a line's `sceneId` is not quoted, and is held to letters,
  digits, `_` and `-` before.
- **A job's `run` and `install`, a terminal's tape**: commands, by what they are.
- `findOnPath` of `@av/video-composer` asks a shell for `ffmpeg`, a name in the code.
- `pva_report_issue` writes a command for a person to run, quoted, and runs none.

FFmpeg's input is opened alone by the probes and measures of
`@av/video-composer`, `@av/audio-edit`, `@av/media-measure`,
`@av/remotion-composer`'s lengths, the episode's and the agent's. Left: a cut's
render, whose files are probed first; the engine's own renders and concat
lists, which are not a caller's; the speech worker (`packages/voice`), in
Python, which is given a registered take, measured by the episode's own probe
before; and `@av/media-index`, which finds its files itself.

## Consequences

- A unit with no links behaves as before. One whose `footage/`, `assets/` or
  another folder is a link **out** of it is refused by name: link the unit
  itself, or bring large originals in with `link`, which the log knows. A film's
  cut keeps using a clip the log says is a link while the file has the size the
  log says; its bytes are not read each time a cut is resolved.
- A path of a cut through a scene's or a shot's folder that is a link to another
  disk (`project:scenes/…`) is outside the film. That unit is used by its name.
- `pva_probe_media` is on the list of what a person runs. `pva_register_take`
  and `pva_render_terminal` stay off it for what remains: neither keeps what it
  replaces, and a tape is commands.
- `pva_estimate_cost` ends when it is stopped, and refuses a machine that is not
  in the library's machines file, in the tool's own sentence. For a render it
  does not: a host may be named in `render-hosts.json` or be a tailnet peer.
- A film's render stopped while it reads its files is `cancelled` on the event
  stream. The agent's tool still says `PROCESS_CANCELLED` in its details, which
  the gateway's tool runs read as a stop.
- FFmpeg reads a name with `%d` in it as pictures beside it, of its own folder.
  That is not held.
- On an episode as on a film's shot.
