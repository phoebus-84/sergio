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
   temporary file, no render, no question to an archive or to an aligner that may
   be paid. **Nothing is removed, moved or replaced but where the unit really
   is**: the folder the file is in is asked. A link is itself a file of its folder:
   removing one removes the link, and never what it leads to.
3. **The unit is where its owner keeps it.** A unit, a level or a film that is
   itself a link to another disk is that unit (ADR-0097), and is written there.
   What is refused is a link inside it that leads out of it. A link that stays
   inside is followed.
4. **No program is started through a shell with a caller's text in the
   command.** Arguments are a list.
5. **A file a caller names is opened alone, by exactly its name.** `fileInput`
   of `@av/media-input` makes the arguments, in one place, wherever FFmpeg or
   FFprobe is given such a file. It says the protocols (`file,crypto,data`, as
   ADR-0101 has them) and the formats: media that is whole in one file. A list
   (a playlist, a concat script) is refused before anything it lists is looked
   at, whatever its name says it is. Formats are listed as those allowed:
   FFmpeg has no list of those refused, and one it does not know is then refused.
   - What a caller names is one regular file. A pipe, a device or a socket is
     refused before it is opened, at the door every tool's parameters go through
     (ADR-0095's), also when a list names it; `regularFile` refuses it, and a
     folder, again where a tool takes the name of a file.
   - `%02d` and `*` in its name are part of its name: the one format that reads
     a pattern there (`image2`) is told not to (`-pattern_type none`), or is
     not used.
   - A picture is what its first bytes say, whatever its extension. Under a name
     with such a character FFmpeg goes by the extension, so when that is not true
     to the bytes the input names the reader of that one format (`png_pipe`,
     `webp_pipe`…): it reads one file, knows no pattern, and holds a picture as a
     still. Tried on FFmpeg 6.1, where `image2` with patterns off takes the
     decoder from the extension. A true extension keeps `image2`, which reads the
     file whole, as under a plain name.
   - A picture FFmpeg cannot decode is a problem of the cut that names the file:
     one frame is decoded before it is held as a still, since FFmpeg would ask
     for it again without end.
   - A list Sergio writes to join files is Sergio's; its entries are the
     caller's. `listOfFiles` writes it, and says the same formats and protocols
     beside each entry, so that a list among them is not followed.
   - A numbered sequence Sergio made itself (a render's frames) is another kind
     of input, named by the code, and is not opened by this module.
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
| A cut's sources and effects' files, and the media a shot is assembled from | read inside the unit or the film: a problem `outside` of the cut, said by its check, that stops a render; a clip of the log where its owner keeps it is used (below) |
| `pva_apply_style`, `pva_set_style`, `pva_save_style`, the style's pin; `pva_create_character`, `pva_update_character`, `pva_cast` | the level's or the owner's folder; a release's entry is a file of the release |
| `pva_register_take`, `pva_align_take`, `pva_verify_take` | a take's id is a name before its audio is written; the takes document, the timing and the report. The audio a take replaces is removed only from the episode's own folder. The timing's place is asked before the aligner is |
| `pva_init_spec`, `pva_upgrade_spec`, `pva_propose_reference`, `pva_build_timeline`, `pva_record_sheet_reading`, `pva_compare_versions`, `pva_fetch_media` | the file or folder each writes |
| `pva_render_terminal` | the tape it reads, the tape and the recording it writes; a name has no line break |
| `pva_compose_multitrack_video`'s cues; a take's timing and audio for a face; the pictures a rig's sheet names, for `pva_release_model` | read inside the unit |
| `POST {level}/move` | both folders; a link that is itself moved is moved as it is |
| `within` of the music routes; review threads; a film unit's `control` | the folder or file, `403` or `409 outside` |
| A stage's declared outputs, the candidate kept of them (it replaces one left there), a take put in place and the one it displaces | inside the episode, links followed |
| `POST …/assets/select` | the manifest's folder, `409 outside` |
| A render's journal line that waited to be written, then removed from `output/` | only in the unit's own folder |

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
| What the other removals and renames take away: temporary files, locks, stagings, a release's folder, a location's job notes, a workflow's half-written outputs, a style moved aside | their names are the code's own, in a folder made or asked by the guard just before |
| A media lock and its cache in a channel's folder (`sergio`'s command for a channel's repository) | fixed names in the folder the operator names on the command line |
| Caches (`.cache/remotion`, previews) | the machine's own, made again |
| `GET` of files, listings and an old revisions record | issue 293, the owner's decision |
| A clip of a film's linked `footage/` whose log entry was edited by hand to name another file of the same size in `media/` | "as the log has it" is the path and the size: the log is the person's, and reading every clip's bytes each time a cut is resolved would cost a film of large originals more than it holds. A look at the clip by a tool reads them |
| A clip logged as `linked`, reached through a folder of `footage/` that is itself a link | the entry says a person put the original elsewhere; which link on the way leads there is not told apart. It is followed, with the size logged |
| A GIF held in a cut as a still | refused by FFmpeg, whose GIF reader does not repeat a picture, under any name: as before |
| A picture with no mark of its own in its first bytes (TGA, PCX…) under another format's extension | nothing says what it is: refused, by a sentence that names the file |
| Taking a file by its full path (`pva_ingest_footage`, `pva_save_reference_picture`) | what they are for |
| The race between the check and the write, and between the check and a read | the check is asked right before; closing it needs the system's own means, which `readCheckedFile` has for reading on Linux. A read by any other way trusts the check: a file changed for a pipe after it was found to be a file is still waited on, until it is opened without waiting and what was opened is checked. Amended 2026-12-24: a file's revision, what registering a take reads, and what the gateway reads of a series' episode for its sheet, takes and edits, are read so ([ADR-0106](0106-a-result-is-chosen-and-a-run-is-undone-as-one-step.md)) |
| What a run keeps of what it was asked (ADR-0105: a prompt, a text too long for its line), and what the listing of generations reads | held already: written by the history's writer, which refuses a link out of the unit, and read by the file routes' place, regular files alone |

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

### What FFmpeg and FFprobe are given

| Input | How |
| --- | --- |
| Every probe and measure of a file: `pva_probe_media`, `pva_inspect_media`, `pva_ingest_footage`, `pva_analyze_audio`, `pva_estimate_cost` and `pva_generate_avatar_speech`, the media routes' measures, poster and sheet, `pva_compare_versions`, takes, archives' files, the delivery QA, the lengths `@av/remotion-composer` asks | `fileInput` |
| A cut's sources, for its still, preview and render | `openedAlone`, which is `fileInput` where a job is run: a piece kept from before keeps its name |
| `pva_stitch_video_clips`' clips; the master `pva_extend_episode` repeats | `listOfFiles` |
| `pva_extend_episode`'s music and its soundtrack; `pva_compose_multitrack_video`'s clip and cues; the takes a face says in `pva_rig_shot` and `pva_stage_shot`; `pva_edit_audio`'s sources; `pva_derive_media`'s; `pva_mapillary`'s downloads; the pictures and videos `pva_index_media_meaning` reads | `fileInput` |
| `pva_clean_voice`'s recording, a workflow's and a provider's files | sent as bytes: no FFmpeg opens them here |
| What a tool made in its own staging, then levels, joins or draws over: a mix, a soundtrack's parts, a cut's pieces, comparison stills, a provider's picture scaled, the episode's render and its audit | a bare input: the code named and wrote it |
| The frames of Blender, of a location's view, of a vector animation, of a Mapillary move | a numbered sequence the code made |
| A timeline's media, played by Remotion | not FFmpeg's command line: Remotion's own reader, given files held inside the episode |
| The speech worker (`packages/voice`, Python) | a bare input. A take it aligns or hears was measured by `fileInput` when it was registered, and is the same by its hash; a voice is enrolled there by the operator, and by no tool |

## Consequences

- A unit with no links behaves as before, and a name with two dots or a pattern
  in it (`take..2.mp4`, `take%02d.mp4`) is a name: only a part of a path that
  is `..` leads out.
- **A film whose `footage/` is a link to where its owner keeps it goes on being
  cut**: its cuts are checked, looked at, previewed and rendered from the clips
  its log holds. It is the class of a clip logged as a link: a person put it
  there. A clip is used only as the log has it, at its path and with the size
  it had, and only while it is in that folder; its bytes are not read again
  each time a cut is resolved.
- **Nothing is written there**: no clip is brought in, no sheet or proxy made
  and no note kept through such a link. The clips already logged may stay
  where they are. The refusal says so, and what to do to write there: replace the
  link with a folder of that name and copy into it all that the link leads to,
  the log included; an original too large to keep twice is then brought in with
  `link`, which leaves it where it is. The same holds for an
  episode, and for any other folder inside a unit that is a link out of it
  (`assets/`, `artifacts/`). Whether links out get one rule everywhere is the
  owner's to decide (issues 293 and 336).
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
- On an episode as on a film's shot.
