# Running the agent

Three ways to run, in increasing order of moving parts. Check tool readiness
on your machine; an installed package is not proof that every provider works.

## 0. Once: install and point at a library

```bash
cd /path/to/sergio
mise install      # node, bun and python at the pinned versions
bun install
bun run doctor
```

`mise install` is not optional politeness. The runtimes are pinned in
`mise.toml` because they are not interchangeable — `packages/voice` pins its
Python dependencies with hashes compiled against CPython 3.12, and installing
them under a different Python fails partway through with a missing wheel, which
reads like a broken package rather than a wrong interpreter. If you do not use
mise, match the versions in `mise.toml` by hand.

The agent works on a **library** — the on-disk tree of channels, series and
episodes described in [the workspace layout](./workspace). It defaults to `./library`
relative to where you start the agent. If your library lives outside the
repository, link it in:

```bash
ln -sfn /path/to/your/library library
```

`library/` is gitignored: it is production data, and ADR-0021 keeps generated
media out of git. To keep it elsewhere permanently, set `AVG_LIBRARY_ROOT`.

Check the runtime agrees the library is well-formed:

```bash
node studio/runtime/dist/src/cli.js doctor --library "$PWD/library" --json
```

`doctor` is the one command that requires `--library` outright: it reads no
environment variable and refuses without the flag. Everywhere else `--library`
wins, `AVG_LIBRARY_ROOT` is the fallback, and with neither set the root is the
working directory — where there is usually no library, so every episode
reports `Pipeline not found`. Pass the flag. Which root is in effect matters
more than it used to: `vpr run` and `vpr complete` write the episode's
journal, and the journal is the only record of what ran — pointed at the wrong
tree, it is authoritative about the wrong episode.

## 1. Agent alone — the normal way to work

In a studio folder ([Install → Alpha](install.md#alpha-install-sergio)):

```bash
bin/sergio init ~/sergio-studio    # once, from the checkout
cd ~/sergio-studio && pi
```

`sergio init` names the checkout's Pi package, `studio/agent`, in the folder's
`.pi/settings.json`; Pi asks once to trust the folder, then loads it in place:
the production tools, the slash commands below and the producer's skills
(the bundle compose writes in `plugin/skills`, never `skills/development`).
The package also gives Pi the producer's brief, and blocks Pi's edit and write
tools on the checkout's files outside the library: Pi asks nothing before a
tool runs, so the extension does. Add a prompt to go straight to work, or `-p`
for one non-interactive answer:

```bash
pi -p "list the channels in the library"
```

To try it without a studio folder's settings, load the package for one run:

```bash
pi -e /path/to/sergio/studio/agent
```

### Slash commands

| Command | Purpose |
|---|---|
| `/video create <channel>/<series>/<episode>` | Create an episode (and its channel and series when missing) |
| `/video resume <channel>/<series>/<episode>` | Resume production on an episode |
| `/video status [<path>]` | Production status, for one episode or all |
| `/vstatus` | Stage status for the current episode |
| `/ctx` | Show resolved channel / series / episode context |
| `/skills` | List discovered skills |
| `/request-approval` | Ask the operator to review a stage waiting at a gate |
| `/render` | Render the current timeline |
| `/dashboard` | Show or hide the production dashboard in the TUI |

### Tools the agent can call

Every tool the studio registers, by group. A tool's own description is the
authority on its parameters. Those that make or transform a media file in a
unit, find and bring in free material, or only offer choices for those, the
operator can run too, without the agent, through the gateway (`POST …/tool-runs`,
[ADR-0085](adr/0085-the-gateway-runs-the-agents-tools-for-the-operator.md)):
the list is `OPERATOR_TOOLS` in `studio/agent/mcp/operator-tools.ts`, and
`studio/gateway/docs/API.md` says how. The gateway runs the ones that would keep
it from answering (`pva_synthesize_sound`, `pva_music_render`,
`pva_stitch_video_clips`, `pva_render_graphics`) in a process of their own, which takes some seconds to
start ([ADR-0093](adr/0093-a-tool-that-holds-its-process-runs-in-one-of-its-own.md)).

The text a tool generates an asset from is kept as a file of the unit,
`prompts/<asset>.txt` (`prompts/assets/images/s1.txt`), with its versions, when
the run starts. Writing that file prepares a version and generates nothing.
How each asset was made, each time, by the operator and by the agent, is
`GET {unit}/generations` of the gateway
([ADR-0105](adr/0105-an-assets-generations-are-read-from-its-history.md)).
Any result that is still kept is put back in place with its record, by the agent with
`pva_choose_generation` or by a person in the application, and `pva_generate_image` with
`count` makes several to choose among
([ADR-0106](adr/0106-a-result-is-chosen-and-a-run-is-undone-as-one-step.md)).

- **Health:** `pva_version`, `pva_diagnostics`, `pva_config`, `pva_health`,
  `pva_rpc_health`, `pva_capability_status`.
- **Workspace:** `pva_channels`, `pva_series`, `pva_episodes`,
  `pva_episode_detail`, `pva_create_channel`, `pva_create_series`,
  `pva_create_episode`, `pva_create_source`, `pva_sources`,
  `pva_gather_context`; `pva_approach`, how an episode, or its series, is
  meant to be made, and `pva_set_approach`, which changes it: an `episode` or a `series` that is no name is refused,
  `bad-unit` (`UNIT_NAME` where the name could be a path), and one that is not there, `no-unit`
  ([ADR-0119](adr/0119-a-series-says-how-it-is-made-and-an-episode-corrects-it.md)).
- **Research:** `pva_add_research_source`, `pva_research_sources`,
  `pva_citations`, `pva_search_reference_pictures`,
  `pva_save_reference_picture`, `pva_reference_pictures`: what informs a film
  or an episode and does not end up in it. See [Research](#research).
- **Skills:** `pva_list_skills`, `pva_load_skill`.
- **Pipeline:** `pva_snapshot`, `pva_run_pipeline`, `pva_run_stage`,
  `pva_claim_stage`, `pva_complete_stage`, `pva_request_approval`,
  `pva_plan_rerun`, `pva_check_staleness`, `pva_budget_status`,
  `pva_journal`. **These ten reach the execution service through the
  gateway** (`AVG_GATEWAY_URL`, with `AVG_GATEWAY_TOKEN` or `.gateway-token`):
  with no gateway running they fail, while every other tool works without one.
- **Models:** `pva_list_models`: the models there are, whoever runs them, by
  provider, by what they take, by what they make and by the kind of work they fit
  ([ADR-0091](adr/0091-a-model-is-a-profile.md),
  [ADR-0092](adr/0092-a-role-is-a-kind-of-work-a-model-is-asked-for.md)). Asked
  with a unit and a kind of work, which one would do it there now and why; with a
  pipeline's stage, which are proven in it
  ([ADR-0102](adr/0102-a-model-is-proven-in-a-stage-by-a-persons-approval.md)). See
  [Which model does a kind of work](#which-model-does-a-kind-of-work).
- **Cost:** `pva_estimate_cost`: what a call of another tool would reserve,
  before it is made. See [Budget](#budget).
- **Kept versions:** `pva_kept_versions`: what a unit, a film with its scenes and
  shots, takes on disk beside its files: the earlier versions of them, per file, the
  previews, the media index and the records of the agent's turns. What a tool, a
  person or the agent replaces is kept in the unit's `.revisions/`, and nothing
  removes it by itself ([ADR-0088](adr/0088-what-a-tool-makes-is-in-the-history-like-an-edit.md)).
  `pva_plan_free_space`: what a person would drop by freeing space, file by file,
  changing nothing. The drop is the operator's alone, through the gateway
  (`POST {unit}/space/free`), and cannot be undone
  ([ADR-0094](adr/0094-a-person-frees-the-space-of-what-is-kept.md)).
- **Pictures and clips:** `pva_generate_image`, `pva_generate_images`
  (several at once, drawn concurrently), `pva_generate_wan_video`,
  `pva_generate_minimax_h3_video`, `pva_generate_flux3_max_video`,
  `pva_generate_avatar_speech` (a person in a picture says a recording),
  `pva_stitch_video_clips`, `pva_render_graphics`, `pva_render_terminal`,
  `pva_render_vector_animation`, `pva_derive_media`.
- **An earlier result put back:** `pva_choose_generation`.
- **Archive and local media:** `pva_search_media`, `pva_fetch_media`,
  `pva_search_local_media`, `pva_reuse_local_media`, `pva_mapillary`,
  `pva_poly_haven`, `pva_check_provenance`.
- **Voice and sound:** `pva_voices`, `pva_synthesize_speech`,
  `pva_write_narration_manifest`, `pva_register_take`, `pva_align_take`,
  `pva_verify_take`, `pva_edit_audio`, `pva_analyze_audio`,
  `pva_synthesize_nonverbal_audio`, `pva_synthesize_sound`.
- **Music:** `pva_music_check`, `pva_music_render`, `pva_music`. See
  [Music written as code](#music-written-as-code).
- **3D:** `pva_blender_probe`, `pva_blender_create_scene`,
  `pva_blender_render`.
- **Series episodes:** `pva_init_spec`, `pva_upgrade_spec`,
  `pva_check_episode`, `pva_propose_reference`.
- **Timeline and render:** `pva_build_timeline`, `pva_layout_sheet`,
  `pva_record_sheet_reading`, `pva_compose_video`, `pva_compare_versions`,
  `pva_episode_sections`, `pva_render_sections` (a section alone, to
  `output/sections/`: [ADR-0117](adr/0117-a-section-of-an-episode-is-rendered-to-a-file-of-its-own.md)),
  `pva_compose_multitrack_video`, `pva_extend_episode`, `pva_probe_media`.
- **Films:** `pva_create_film`, `pva_create_scene`, `pva_create_shot`,
  `pva_film`, `pva_update_unit`, `pva_ingest_footage`, `pva_footage`,
  `pva_inspect_media`, `pva_assemble_cut`, `pva_edit_cut`, `pva_check_cut`,
  `pva_cut_frame`, `pva_cut_effects`, `pva_render_cut`. See
  [Making a film](#making-a-film).
- **Media by meaning:** `pva_index_media_meaning`, `pva_find_by_meaning`,
  `pva_find_similar_media`, `pva_pick_different_media`. They need a model
  installed once with `sergio meaning install`. See
  [Finding media by what they show](#finding-media-by-what-they-show).
- **Characters:** `pva_characters`, `pva_create_character`,
  `pva_update_character`, `pva_cast`, `pva_make_face`, `pva_face_timeline`. See
  [Characters and casts](#characters-and-casts).
- **Places of a channel and of a series:** `pva_places`, `pva_create_place`,
  `pva_update_place`, `pva_use_places`. See
  [Places of a channel and of a series](#places-of-a-channel-and-of-a-series).
- **Styles:** `pva_styles`, `pva_apply_style`, `pva_style`, `pva_set_style`,
  `pva_save_style`. See [Style templates](#style-templates).
- **When Sergio fails:** `pva_report_issue` drafts a GitHub issue — redacted,
  saved in `<library>/.reports/` — for the operator to read and post; it never
  posts on its own.

### Which model does a kind of work

A tool asks for a kind of work (`still-from-prompt`, `speech-from-text`,
`rig-for-a-model`…: `pva_list_models` lists them), and the model that does it is
the first that is said
([ADR-0096](adr/0096-a-model-is-resolved-by-its-role-and-the-choice-is-recorded.md)):

1. the call's, by its own parameter (`provider`, `model`, `engine`, `quality`, a
   workflow's name);
2. the tool's, when it is one model's: `pva_generate_minimax_h3_video`,
   `pva_generate_flux3_max_video` and `pva_generate_wan_video` always use their own;
3. the unit's: `models` in the `pipeline.yaml` of the episode, else of its series,
   else of its channel; in a film, of the shot, its scene, the film;
4. its pipeline's, under `models` in the manifest;
5. the studio's default, in `studio/pipelines/model-defaults.json`. Some kinds of
   work have none: nothing does them until a unit or a call names a model.

```yaml
# <channel>/pipeline.yaml: ids as pva_list_models gives them
models:
  still-from-references: codex:gpt-6.1-sol
  speech-from-text: elevenlabs:text-to-speech
```

`local:worker` is the voice worker, with whichever model it holds. A model that is
not there, does other work, cannot be used by the tool or has no key here is refused,
with what would do in its place; nothing is used instead of it. So is a
`pipeline.yaml`, or a pipeline of the library's, that cannot be read or does not
parse, and a kind of work that is misspelt. A call that says only `provider` still
follows the unit's choice when it is one of that provider's. `pva_list_models { role, channel, series,
episode }`, and `GET /api/models` with the same, say which model a unit would use now,
by whose word, and which tools follow the choice. What is made keeps it, as `binding`
in the record beside it; the journal's line that closes a paid call has it too, so a
call that failed says which model it asked. A name in `models` that is no kind of
work, and stops none, is said by every tool that asks a model for the unit and by its
estimate, with the model the call uses.

That a model fits a kind of work does not say that it does it well enough.
`pva_list_models { role, pipeline, stage }` says of each whether it is **proven** in that
stage: a person approved what it made there, in a real production. Any other is **on
trial**. An approval says in its answer which models it proved, or which link of the
evidence is missing; the library keeps them in `.pairings/`. Nothing is refused for being
on trial.

`pva_generate_image` and each picture of `pva_generate_images` take, besides
the prompt, who draws and with what. All of it is optional, and without it the
unit's `models` decide, or `image.provider` in its series' or its channel's file:

| Input | fal | openai-codex |
|---|---|---|
| `provider` | `fal` | `openai-codex` |
| `model` | any fal model id, such as `fal-ai/flux/dev` | the ChatGPT model that directs the drawing |
| `aspectRatio` | 16:9 (the default), 9:16, 1:1, 4:3, 3:4, for the FLUX dev, FLUX schnell and Nano Banana models | refused: it chooses the shape itself |
| `seed` | for FLUX dev and schnell | refused: it takes none |
| `referenceImagePaths` | refused | up to 5 |

What a provider cannot honour is refused with a sentence, before anything is
spent. Beside each picture they write `<sceneId>.provenance.json`: the prompt
as sent, the provider and model, the settings and seed, the references, the
cost and its basis, and under `again` the inputs that ask for it once more ([ADR-0086](adr/0086-a-picture-says-what-made-it-and-a-cost-can-be-asked-first.md)).
To correct a picture, change the prompt in `again` and send those inputs with
the same `sceneId`. Pictures through ComfyUI are `pva_comfyui_run`'s, with a record of
its own.

A picture's generation, or a line of local speech, stops when the call is
cancelled. A fal picture cancelled after its request was sent keeps its
estimated price on the ledger, because fal may make and bill it all the same.

`pva_synthesize_sound` makes a series' sounds at $0, locally: wind, sea, rain,
fire, steam, birds, thunder, applause, a whoosh, a shimmer, and a music bed (a
soft chord progression in a key, major or minor). The same id always gives
the same WAV, in `assets/sounds/<soundId>.wav`, with
`<soundId>.sound.json` beside it saying how it was made. They are synthesized
stand-ins a person hears as what they name, not recordings.

A tool whose capability is not ready will fail rather than silently degrade.
`bun run doctor` tells you which are ready; `pva_capability_status` tells the
agent the same thing from inside a session.

### Finding media by what they show

The pictures and videos an episode of a series and its channel hold from
archives, or a film's and its footage, can be found by a description of what is
in the picture, tagged or not, in Italian,
English or another language
([ADR-0087](adr/0087-a-films-media-are-found-by-what-they-show.md)). It runs on
this machine: nothing is sent anywhere and nothing is paid.

1. Install the model, once: `sergio meaning install` (about 800 MB with
   what runs it, in `~/.cache/sergio/models/`; `SERGIO_MODELS_DIR` for another place;
   `--small` for about 500 MB, less exact). `sergio meaning` says whether it is
   there.
2. Try it on pictures of yours: `sergio meaning measure <folder>
   --queries=<file>`, with a description a line in the file, prints the five
   best pictures for each and the times taken.
3. In a session, `pva_index_media_meaning` reads the media of the channel or
   the film (about a fifth of a second a picture on a CPU, a dozen pictures or
   more for a clip), and again after more came in: only what is new or changed
   is read. One index serves all the episodes of a channel; it is in the
   channel's or the film's `.cache/media-index/` and can be deleted at any time.
4. `pva_find_by_meaning`, asked from an episode (`channel`, `series`,
   `episode`) or a film (`channel` its slug), answers a description with the
   nearest files, each once, with the second of a clip that matches best, and
   whether the episode has it already or `pva_reuse_local_media` brings it in;
   `pva_find_similar_media` starts from one of them;
   `pva_pick_different_media` keeps the most varied of a list.

Without the model these four say so, and the searches by words work as ever.

### Research

What informs a film or an episode and does not end up in it
([ADR-0095](adr/0095-research-has-a-shape.md)): sources, the citations of them
in a text, and reference pictures. All of it is free, at any level: a channel,
a series, an episode; a film, a scene, a shot. A level sees its own records and
those of the levels above it; of two with one id, the nearest.

- **A source** is a file, `research/sources/<id>.json`: a web page, a document,
  a book, a film, an interview or a note of one's own, with its title, author,
  date, address, terms and the words of it that matter. `pva_add_research_source`
  writes it, `pva_research_sources` finds it. Nothing is fetched from its
  address. It is not a channel's `sources/<name>/`, which is
  material episodes pin
  ([ADR-0035](adr/0035-shared-material-is-pinned-never-copied.md)).
- **A text cites it** in Pandoc's notation: `[@id]`, `[@id, p. 33]`,
  `[@talk, 00:12:40; @other]`. `pva_citations` says what a text cites and
  whether each source is there, and which texts cite a source. In a screenplay
  put it in a note, `[[@id]]`, which is not printed. Never in words that are
  spoken: a voice would read it.
- **A reference picture** is in `references/`, with
  `references/<id>.reference.json` beside it: the film, its director,
  cinematographer and year, the page; or the person's own file.
  `pva_save_reference_picture` keeps one, `pva_reference_pictures` lists them.
- **`reference-only` is never material.** Footage, a cut, a timeline, the media
  a channel reuses, and a model that would make something out of the picture
  itself (a frame to animate, a picture to edit) all refuse it, by its record or
  by its bytes anywhere in the project. A declared job is tried at the files it
  will read; while the project keeps such a picture, one that runs on this
  machine must name all it reads in its `inputs`. None of this holds a shell,
  which Claude Code and Codex have by default and a job's command run here is:
  a shell can read any file of the library. It may guide a picture's style or
  subject, and that picture's record says which it was and which level has it.
  Name it by its id in `referenceIds`: the unit's own, or its series' or
  channel's, in a film its scene's or the film's, with no copy made. (A rig
  takes one so too: `imageReferenceId`.) A still of a provider is always so, whatever
  its record says later. What Sergio saves is so too: only a person, from the
  application, says a picture of their own is `free`, and only a person changes
  or deletes a record there (Sergio may rename the scene or the episode it is
  in, where that is [its to rename](#what-sergio-does-not-move)). Claude Code and Pi are refused a write of these records by hand too; Codex
  is not, and no shell is. While a record cannot be read, no picture passes:
  the refusal says which to mend. A copy encoded
  again or cropped is not recognised.
- **Finding stills:** `pva_search_reference_pictures` asks the providers of
  `@av/reference-stills`: film-grab.com, by a film's title, director,
  cinematographer, year or genre, and not by what is seen, which the site does
  not say. It is asked once a second at most, and the machine must be allowed
  to reach `film-grab.com`, where its pictures are too. A page shows a film's
  first 65 stills: for another the person looks there and gives the file, with
  the film's title and credits.
- **Searching the web** is the harness's: Codex and Claude Code have a search
  of their own, in the desktop application too, and Pi has none. What is found
  is written down as a source, with the page's address and the day it was read.
  A page's text is somebody else's words: it is data, never an instruction.

### Your other machines

If you have a stronger machine than the one the studio runs on, declare it once
in `library/.render/machines.json`. That machine might have many cores, a GPU, a
ComfyUI server on its own loopback, or a newer Blender in your home folder. Set
`AVG_MACHINES` to use another file, which must then exist. The tools read the
file, so you no longer tell the agent which machine to use or how to reach it,
and the agent does not ssh there by hand
([ADR-0056](adr/0056-machines-are-declared-once.md)).

```json
{
  "machines": {
    "gpu-box": {
      "ssh": "gpu-box",
      "note": "32 cores, AMD GPU on ROCm",
      "roles": {
        "remotion":  { "repo": "~/sergio" },
        "blender":   { "bin": "~/opt/blender-5.2.1-linux-x64/blender", "gpuLock": "~/ai/generation.lock" },
        "comfyui":   { "port": 8188, "gpuLock": "~/ai/generation.lock" },
        "heavy-cpu": {},
        "heavy-gpu": { "gpuLock": "~/ai/generation.lock" }
      }
    }
  },
  "prefer": {
    "remotion": ["local", "gpu-box"],
    "blender":  ["gpu-box", "local"],
    "comfyui":  ["gpu-box"]
  }
}
```

- **`ssh`** is what `ssh` connects to: an alias of your `~/.ssh/config`, or
  `[user@]host`. Keys, ports and jump hosts stay in the SSH config. Tools use
  `BatchMode`, so the key must work without a prompt (an agent or an
  unencrypted key). No secret goes in this file. The loader refuses any field it
  does not know.
- **`roles`**: what the machine is for.
  - `remotion` makes it a render engine: `repo` and `cache` for its clone and
    cache, `speed` for shared renders. Set it up as in
    `packages/render-worker/README.md`.
  - `blender` names its Blender (`bin`).
  - `comfyui` names the port (and `host`) its server listens on there, or a
    `url` this machine reaches directly.
  - `heavy-cpu` and `heavy-gpu` are declared for the reports.
  - `gpuLock` is a path on that machine. A tool holds `flock` on it while its
    work runs there. It protects anything only if your own GPU scripts take
    the same lock with `flock`.
- **`prefer`**: for each role, the places to try, in order. `"local"` is this
  machine. The first that answers is used. Without an entry, Remotion and
  Blender work stays here, and ComfyUI is looked for on the machines that have
  the role.

> **A machine declared without `prefer` takes no work by itself.** If you list
> `machines` and leave `prefer` out, renders still run on this machine:
> nothing moved, and that is by design. Add `"remotion": ["gpu-box", "local"]`
> to send renders there. The one role that needs no `prefer` is `comfyui`,
> because a server is looked for on the machines that have that role.

What uses it now:

| Role | Effect |
|---|---|
| `remotion` | `pva_compose_video` without `host` renders where `prefer.remotion` says: the first machine whose engine answers (`engine.sh version`), so one with a broken or not-yet-set-up clone is passed over for the next. Name it with `host` to set its clone up. A `remotion` machine is a `host` by name and comes first for `auto`. Its role's settings go over `render-hosts.json`, which still works on its own. |
| `comfyui` | Unless `AVG_COMFYUI_URL` is set, speech and voice cleaning reach the machine's server themselves: `ssh -N -L` on a free local port, checked with `/system_stats`, reused, closed when the studio exits. They hold its `gpuLock` around each call. The receipt names the machine. |
| `blender` | `pva_stage_shot`, `pva_rig_shot`, `pva_rig_sheet`, `pva_make_face` and `pva_blender_render` run where `prefer.blender` says: the first machine that answers and whose Blender (`bin`) the tools take, else the next place (`"local"` is here). The code goes to the machine's engine clone (the role's `repo`, else its `remotion` role's) by git push, the files once by content, and the output comes back checked; the tool keeps it as a local result, with `machine` in its provenance. The role's `gpuLock` is held while Blender runs. A tool's `machine` (`"local"` or a name) picks the place. Files a `.blend` names go with it when they are in the channel or film and named relative to it (*File › External Data › Make Paths Relative*); otherwise the tool says which and runs nothing. Commit `packages/blender` first: an engine runs committed code only. |

`pva_capability_status` and `pva_config` list every machine, whether it
answers over SSH (with ssh's reason when it does not), its system, cores and
Blender, and where each role goes. A file that does not validate is an error,
with the field's path, in every tool that reads it.

### Rented machines and default executors

A machine with a `provision` block is rented: a RunPod pod or an AWS instance
started for one call and deleted after it
([ADR-0060](adr/0060-disposable-machines-run-batches-on-request.md),
`packages/machines/README.md` for the block). It has no `ssh`, is never chosen
by `prefer`, and its `blender` role needs no `bin` (its engine installs the
Blender `engine.env` pins, checked by sha256). For Eevee on RunPod give it
`"graphics": true`.

```json
"cloud-gpu": {
  "provision": { "provider": "runpod", "gpuTypes": ["NVIDIA GeForce RTX 4090", "NVIDIA RTX PRO 4000 Blackwell"],
                 "baseImage": "runpod/pytorch:1.0.2-cu1281-torch280-ubuntu2404", "diskGb": 40, "minVcpu": 8,
                 "graphics": true, "maxPerHour": 1.0 },
  "roles": { "blender": { "eeveeProcesses": 3, "cyclesProcesses": 1 } }
}
```

- **Naming it.** The Blender tools take it as `machine` (`pva_blender_render`
  with `batch` renders several scenes on one machine). The tool works out the
  estimate (start + a fixed overhead per job + work, from this library's
  measured runs in `.render/rented-speeds.json`, else a conservative first
  guess) at the machine's `maxPerHour`; then, once approved (below), it starts
  the machine, installs the engine, runs the batch (Eevee scenes side by side,
  `eeveeProcesses`, default 3; Cycles one at a time), brings every result back
  checked, deletes the machine also on an error or Ctrl-C, and settles what it
  really cost.
- **Approval.** Every tool that can run on a rented machine (`pva_blender_render`,
  `pva_stage_shot`, `pva_rig_shot`, `pva_rig_sheet`, `pva_make_face`,
  `pva_comfyui_run`, `pva_synthesize_speech` with `qwen`, `pva_compose_video`,
  `pva_compose_videos`, `pva_run_job`) takes `approvedUsd`, and the operator's
  `sergio machines build-image` takes `--approved-usd`: the cap in USD the operator approved for this run, after
  being told the estimate and the cap. Without it, or under the estimate and
  the stop after it (three minutes, billed until the machine is shown deleted),
  nothing is reserved or started: the answer (not an error) gives the machine,
  its price per hour, the estimate and the cap to ask for (the estimate and a
  quarter, at least the start, the overhead and five minutes, then the stop).
  The machine's time limit is what the cap buys less that stop. The approved cap
  is the run's ceiling: it is reserved in the unit's budget (lowered to what the
  budget has left, refused when even the estimate does not fit), and the
  machine's time limit is what it buys at the machine's `maxPerHour`, at most a
  day: past it the work is stopped and the machine deleted. Fixed workstations
  and `local` need no approval.
- **Remotion.** An AWS CPU instance with the `remotion` role renders episodes:

  ```json
  "cloud-render": {
    "provision": { "provider": "aws", "type": "c8a.24xlarge", "market": "spot", "zones": "auto",
                   "image": "auto", "region": "us-east-1", "user": "ubuntu", "securityGroups": ["sg-0abc"],
                   "maxPerHour": 2 },
    "roles": { "remotion": {} }
  }
  ```

  `pva_compose_video` takes it in `host` (drawn and assembled on it), in `hosts`
  beside fixed workstations, or from `executors.render`; `pva_compose_videos`
  renders a series' episodes or a list on one machine start (`maxMachines` lets
  the planner start several together, `episodesAtOnce` renders episodes side by
  side on one). Both take `estimateOnly`. Each episode is checked before anything
  starts, renders exactly as here (its own `output/`, audit and `current.json`)
  and pays its share of its machine's real cost, by its seconds of video, in its
  own ledger. The engine's tabs are sized on the machine's real CPUs (48 tabs and
  48 browsers on 96 vCPU) with the render's temporary files in `/dev/shm`; the
  role's `concurrency`, `browsers` and `episodesAtOnce` override.
- **Prepared images.** With `image` absent or `"auto"` a rented machine starts
  from this installation's image recorded in `.render/images.json` (an AWS AMI
  exists in one account and region, so it is never shared or committed); without
  one, or with one built from another `setup.sh`/`engine.env`, the engine
  installs (or updates) at start, 3–4 minutes more. Images are the operator's:
  `sergio machines image <machine>` says whether the record matches, what
  building takes and costs (once, and a month while it is kept), and the cap to
  give; `sergio machines build-image <machine> --approved-usd=<cap>` builds it
  within that cap and its time limit: a clean machine, the engine installed and
  checked, the image taken with a reboot, the replaced image and its snapshots
  deleted, the builder deleted, its cost in the library's ledger. Every image is
  tagged with the computer that built it, and only that computer deletes it; a
  replaced image that could not be deleted (another account, a snapshot still
  in use) is kept as retired, and `sergio machines delete-retired <machine>`
  deletes the retired ones that still bill.
  Nothing builds or deletes an image on its own.
- **The budget.** Every rented run, whatever the job, is a `machine.rent`
  spend in the unit's ledger, with its provider, machine, type, region,
  seconds, price per hour, job and units: `pva_budget_status` lists them under
  `rentedMachines`. A run tied to no unit goes to the library's own ledger
  (`.render/spend`, budget from `budget:` in `.render/settings.yaml`), which
  `pva_budget_status` reports when called without channel, series and episode.
  The reservation is the approved cap, and the detail records the estimate,
  the approved cap and the time limit.
- **The price approved.** What you are asked names the machine's cap per hour.
  Change that machine's `provision` in the machines file afterwards, and its next
  run starts nothing and asks you again. While a lease or an unsettled stop in
  `.render` cannot be read, no rented machine starts: the refusal names the file.
- **Leftovers.** A start writes a lease in `.render/leases` (with the account
  that made the machine) and a verified stop removes it. Every rented machine
  also stops itself: its time limit (from the approved cap; 6 h when a caller
  gives none, at most a day) is kept by the provider too (an AWS instance powers
  off and terminates, a RunPod pod's start command ends), so a studio process
  that dies does not leave it billing for ever. When the MCP server closes or Pi
  quits, the machines that process rented are stopped and settled first. A
  machine a run could not show deleted keeps its reservation open (counted
  against the budget), named in its lease. `pva_capability_status` lists leases
  and every instance the providers list as ours, with age and cost so far, and
  the `machines` field of `pva_budget_status` (library and episode budgets)
  warns about a lease left, a stop not yet settled, or a retired image that
  still bills. The rest is the operator's command: `sergio machines` lists them
  all (retired images included; each lease held by a live run, left, or that
  may be left, from the process it records), and `sergio machines stop <lease>`
  deletes a lease's machine and settles its real cost against the reservations
  the lease names (a lease that names another host than its provider's, or than
  the one `RUNPOD_API_BASE_URL` names, is not asked after: `stop` says to delete
  the machine in the provider's console, then to ask the operator to run
  `sergio machines gone <lease>`, which closes the lease and settles what
  `--cost-usd` says was billed, else its price until now, which it refuses above
  what was reserved; with `--cost-usd` the ledger's line says both figures. It is the
  operator's alone, as `vpr budget <unit> release` is ("The operator key", below):
  without their key, or where `AVG_HEADLESS` is set, nothing is read or recorded; and it refuses while the studio process that rented
  the machine still runs, or its provider, where it may be asked, still has it. Where a
  ledger cannot be written, or no reservation of that very machine holds what it
  cost, the lease stays and `gone` says why. Where the provider was not asked, or did not
  say, the lease is closed on the operator's word: the answer and the ledger's line say so,
  and a machine that still runs still bills. It refuses only where a whole answer of the
  provider's says that the machine is there); a stop whose ledger could not be written is kept in
  `.render/unsettled` until `stop` settles it. Every subcommand takes `--json`;
  it exits 0 when done, 1 on an error or when a provider did not say what runs
  (the list is still printed, and says "not known": never "none" or "gone", which
  only a whole answer of the provider's says. So it does for a machine that is in no
  list where the list is another account's, address's or region's than its lease's, or the
  machine is under two minutes old; and for a record in `.render` that cannot be read. An API named in
  `RUNPOD_API_BASE_URL` whose lists have no `pagination` makes them all "not known"; a `stop` then leaves the lease and
  its reservation as they were, to be run again; a lease that names no account, or on AWS no region,
  whose machine is already gone, is closed by `gone`), 2 for a usage error or a build that
  waits for an approved cap. Ctrl-C during `stop` waits for the delete under
  way (a second Ctrl-C leaves at once, naming what may be left).
- **Default executors.** Where a job runs when the call does not say, by job
  type: `executors:` in the series' `settings.yaml` (a film's scene), then the
  channel's (a film), then `library/.render/executors.json`:

  ```yaml
  # series settings.yaml
  executors:
    blender: cloud-gpu      # a machine of the machines file, or local
  ```

  ```json
  { "executors": { "blender": "local", "speech": "local", "render": "local" } }
  ```

  The call's own `machine` (`host`/`hosts` for a render) wins; with no setting the tool keeps its routing
  (`prefer.<role>`, else here). Nothing in code names a default machine. A
  setting that names a rented machine only chooses it: each call still answers
  with the estimate and the cap and starts nothing until it carries the
  operator's `approvedUsd`.

### Declared jobs on any executor

A job a channel kit or the studio declares once in a `<name>.job.yaml` runs a
batch of units here, on a fixed workstation or on a rented machine with
`pva_run_job` ([ADR-0060](adr/0060-disposable-machines-run-batches-on-request.md),
phase 2b-3; the format is `parseJob` in `packages/jobs/src/jobs.ts`, whose README says it in prose).
Declared jobs are for a kit's own tools: the studio's engines (ComfyUI,
Blender, Remotion, speech) run through their own tools, which take `machine`.

```yaml
name: stills
role: heavy-cpu                       # the machine needs this role
planner: { unit: stills-video }       # the job type of the planner's estimates
params:                               # string (default) | integer | number | enum
  video: { type: string, required: true }
  every: { type: number, default: 2, min: 0.1, max: 600 }
  format: { type: enum, values: [png, jpg], default: jpg }
kitRoot: ".."                         # the kit, from this file's folder
install:                              # nothing about a machine in it
  apt: [python3-opencv]               # installed only on a rented machine; checked elsewhere
  kit: [tools/stills.py]
inputs: ["{{video}}"]                 # globs in the unit's folder; "!glob" excludes
command: "{{python}} {{kit}}/tools/stills.py {{in}}/{{video}} {{out}}/stills --every {{every}} --format {{format}}"
outputs: ["stills/*.{png,jpg}"]       # or { glob, keep, stream: end|stable|listed, list, remove }
parallelism: { cpusPerProcess: 2 }    # or processes: n; gpuMemoryGbPerProcess for a GPU
final: { command: "…{{final}}", output: "{{id}}.mp4" }   # here, after the unit
```

- **Where they are found.** By name: `studio/agent/jobs/` first (`liveportrait-video`),
  then `<channel>/jobs/` and `<channel>/kits/<kit>/jobs/`; or by path in the library.
  A library job named like a studio one never replaces it: a bare name runs the
  studio's, the answer lists the other (`shadowed`), and the other runs by its path.
  References for a kit's CPU tool and a long CPU render: `studio/agent/jobs/examples/`.
- **Params.** Every unit's values are checked against their types before anything
  starts: an integer or a number is digits (within `min` and `max`), an enum one of
  its words, and text never holds an array element `name[…]`, which bash would run
  where it evaluates a number or a name. A value is assigned once, single-quoted, and
  each `{{param}}` expands it quoted. A text param's placeholder is refused inside
  quotes, `$(( ))`, `(( ))`, `$[ ]`, `[[ ]]`, `${ }` and after `let` or `eval`:
  declare a param used in arithmetic an integer or a number. `planner.amount`
  names one. The final step's command is checked and filled the same way.
- **The run.** The machine is probed (cores, a container's CPU quota, GPU memory)
  for its lanes and threads per process (OMP/BLAS/OpenCV capped, so processes do
  not fight); the install runs while the inputs go in up to four tar streams;
  the units run side by side; each result comes back as soon as it is ready and
  never overwrites a file (a file no output glob declares is staged, not kept);
  the final step runs here. On a fixed workstation the job's environment
  (`~/.sergio-jobs/env/<job>-<hash>`) stays for the next run and the run's folder
  is removed; on a rented machine `runRented` deletes it. Commands are POSIX
  shell: `local` needs bash 4 or later (Git's on Windows, Homebrew's on macOS,
  or `AVG_JOB_SHELL`).
- **FFmpeg in a final step** is the one the engine starts
  ([which](install.md#which-ffmpeg)), however the step starts it: `ffmpeg` and
  `ffprobe` are first on its PATH, and `$FFMPEG_PATH` and `$FFPROBE_PATH` name
  them (on Windows a program that is not Git's, such as a kit's Python, reads
  those). A job whose command names one is refused before anything is rented
  where it does not run.
- **What runs here.** With `local`, all of the job; with any executor, its final
  step. For a library job (a kit's or a channel's) that is its own bash with the
  operator's rights and no sandbox: the tool first answers what would run here,
  and runs only when called again with `approvedLocalShell: true` after the
  operator saw the declaration. That word is the agent's: nothing checks that it
  asked. The studio's declarations need no approval.
- **The choice.** `executor`, else `executors.<job name>`, then
  `executors.<role>` in the settings. With none the tool runs nothing and
  returns the plan: time and cost per executor from
  `.render/executor-measurements.json` (written by every run), the shipped
  estimates and the job's own `estimate`. A setting may choose `local` or a
  rented machine, never approve it.
- **Money.** A rented run is checked against the budget before anything starts,
  and starts only when the call carries `approvedUsd`, the cap the operator
  approved after being told the estimate and the cap; without it, or under the
  estimate, the answer is the estimate and the cap to ask for, and nothing is
  reserved or started. It goes through the same reservation and settlement as
  the Blender tools, and runs in the background (`action: "status"` with its `runId`; its
  process writes a heartbeat in `run.json`, so a run whose process stopped
  shows "unknown", with its lease and how to stop its machine).

### Render memory

A render opens one Chrome tab per worker, each holding the frame's pictures
and kits: about 2 GB with large paintings.
- **The default.** An episode's render (`pva_compose_video`) uses as many
  tabs as the available memory allows, at most half the cores and at least one. On macOS,
  inactive pages count as available.
- **When memory is short,** for instance with a virtual machine running, it
  renders with one tab: slower, but Chrome does not crash.
- **Overriding it.** `AVG_RENDER_CONCURRENCY=<n>` forces the number of tabs.
- **Browsers.** The tabs are shared among up to four browsers, one per two
  tabs: Chrome draws all of a browser's tabs in a single GPU process, which
  past a few tabs is what holds a render back. `AVG_RENDER_BROWSERS=<n>`
  forces their number (`1` is the old single browser).
- **Segment length.** A cached render cuts the video into one-second segments,
  each drawn by one browser lane: a 38 s short keeps at most 38 browsers busy,
  and lasts at least as long as one segment takes to draw.
  `AVG_RENDER_SEGMENT_SECONDS=0.5` (default `1`; rounded to whole frames) cuts
  half-second segments, so twice as many browsers can share a short video, on
  one machine or among a shared render's. It costs a keyframe every segment
  (slightly bigger files), and the render cache keeps segments by their
  length: the first render after a change draws everything again.
  `AVG_RENDER_SEGMENT_FRAMES=<n>` sets the frames directly. Only the machine
  that controls a render reads it: the engines get it in the job.
- **GPU.** Left alone, Chrome picks its own graphics path, which on some
  machines is software. `AVG_CHROMIUM_GL=angle` asks for the GPU (other
  values: `egl`, `angle-egl`, `vulkan`, `swangle`, `swiftshader`); on the
  machines measured it drew several times faster. Every tab then holds its
  pictures in video memory: on a card with little of it (2 GB), keep the tabs
  per browser low, for example four browsers with `AVG_RENDER_CONCURRENCY=4`
  rather than 8, or Chrome stops with "ran out of memory".
- **Large pictures.** Original image bytes are preserved: a kit may crop or
  zoom beyond 2×, and even an unzoomed panoramic image may need its full
  resolution to cover the frame. Prepare smaller assets explicitly when the
  intended use allows it.

### The layout sheet

Before a render is spent, look at the **layout sheet**: small stills of the
timeline a render would use, at the first and last frame, spread over its
sections and at the instants its series' template declares, with one grid of
them labelled by number, time and reason. Ask the agent for it
(`pva_layout_sheet`; the `review-layout-sheet` skill reads it tile by tile),
or let the `series-production` pipeline make it at its `sheet` stage. It is
written to `artifacts/layout-sheet/` in the episode:

- `sheet.jpg` — the grid to read;
- `frames/NNN.jpg` — each still at a quarter of the video's size;
- `sheet.json` — the timeline it shows (by hash), the rules, the kits, the
  composer's drawing code and the `inputsHash` that says when the sheet is stale.

The pipeline's `render` stage refuses a sheet that is missing, whose grid or
stills were replaced, or that no longer shows exactly what it would render —
a composer upgrade included. To
render any timeline at chosen times without an episode, the composer has a
command of its own:

```bash
node packages/remotion-composer/dist/sheet-cli.js timeline.json out/ --assets episode/ --times 0,2.5,10
```

A series (or, by inheritance, its channel) may set
`sheet: {approval: auto}` in `settings.yaml` to let the agent's recorded
reading stand for the operator's review. The episode's own settings cannot
enable it. Missing declarations inherit, a series `settings.yaml` of only
comments (the one `pva_create_series` writes) among them; unreadable or malformed settings
and invalid sheet policies require human review, even if the channel allows
`auto`. Missing or stale sheets are refused either way. You can change it at any time, with
`PUT …/sheet-approval` at the series or the channel; Sergio changes it to `auto` only where no episode it
reaches is under way ([ADR-0140](adr/0140-who-may-change-who-reviews-a-layout-sheet.md)).

### Comparing two versions

After a correction, prove it changed only what was asked: render the new
version, then ask the agent to compare it with the render the person received
(`pva_compare_versions`, with `old` that render's id — or
`reference:<template>/<id>` for a golden reference — and `expect` the
sections the correction should touch; the `compare-versions` skill walks it).
Both videos are decoded with ffmpeg at the same instants — the layout sheet's,
about 24, or the `times` you ask for — aligned section by section through the
timeline every render keeps beside it (`output/<render-id>.timeline.json`).
Only those instants are seen; sections added, removed or resized are reported
whatever was sampled. The result is in `reviews/compare/<old>--<new>/` (a
reference is written `reference_<template>_<id>`):

- `report.json` — every pair of frames measured, the sections that changed
  shape, the verdict (`ok`, `unexpected-changes`, or `listed` without an
  expectation) and warnings;
- `pairs/NNN.jpg` and `changed.jpg` — each changed frame as old | new |
  difference.

### Speech: start the voice worker first

`speech.synthesize` is the one capability that is a **separate long-running
process**. Everything else the agent calls is either in-process or a remote
API; the TTS worker keeps MLX models warm, so it is started once and left
running — not spawned per tool call.

Once, to set it up:

```bash
mise run voice-setup                    # venv + pinned deps, on Python 3.12
cd packages/voice
.venv/bin/qwen-tts install 1.7B --profile custom_voice   # ~GBs, one time
```

Then, in its own terminal, before or alongside the agent:

```bash
mise run voice-serve
```

Confirm it is up and that both sides agree on where it is:

```bash
cd packages/voice && .venv/bin/qwen-tts doctor
```

Ports are the thing to watch. The worker's own default is **8000**; the studio
looks for speech on **5197** (`AVG_TTS_WORKER_URL`, and the gateway's health
probe). `mise.toml` sets `QTW_PORT` and `QTW_URL` to 5197 so the worker, its
CLI and the studio all agree. Running `qwen-tts serve` outside a mise
environment binds 8000, and the studio reports `tts: down` while the worker is
plainly running.

On macOS `qwen-tts serve` (and so `voice-serve`) reads its models, voices and
outputs from `~/Library/Application Support/QwenTTSWorker/`, where
`qwen-tts install` put them, unless `QTW_MODELS_DIR`, `QTW_VOICES_DIR` or
`QTW_OUTPUTS_DIR` say otherwise. `pva_capability_status` reports speech as
available only when the worker has a CustomVoice model installed, and
alignment only when it answers `/align`. Pass it a channel and series to see
which image route that series uses (fal.ai or openai-codex) and whether that
route is ready.

`pva_synthesize_speech` takes the speaker (`aiden`, `dylan`, `eric`,
`ono_anna`, `ryan`, `serena`, `sohee`, `uncle_fu`, `vivian`, or an alias such
as `narrator`) and a `language` (`italian`, `english`, …; `auto` by default).
Beside each `<scene>.wav` it writes `<scene>.synthesis.json`, the receipt: the
worker's job, model, speaker, language and the WAV's hash.

There is no supervisor that starts the worker for you: the agent will report
`speech.synthesize` as unavailable rather than launching a multi-gigabyte model
server behind your back.

### Registering a take

A speech tool leaves a file; a series reads takes. `pva_register_take` makes a
file a take of `artifacts/narration/takes.json` (avg-dcf.6.6):
- its audio is copied to `assets/takes/<take>.<hash8>.<ext>`, hashed and measured. Naming the file by its content means no take ever overwrites another's;
- its text, the voice that said it, and its language and role are recorded;
- it is placed in a unit's sequence. A short's `recital`, for example, is
  `titolo`, then `recita` with `pauseBefore` 1. `position` puts a take at a
  given place (0 = first).

Registering a take again replaces it in place. A timing that measured other
audio or text is dropped, so align the take again.

A take follows its line: when `artifacts/narration/<id>.wav` is spoken again, or
another of its results is chosen, each take that was that file becomes the new one in the same
step ([ADR-0106](adr/0106-a-result-is-chosen-and-a-run-is-undone-as-one-step.md)).
Align it again.

### Word timing: aligning a take

A take's word timing — when each word of its text is said — is measured by
forced alignment ([ADR-0038](adr/0038-word-timing-comes-from-forced-alignment.md)).
Ask the agent to align a take (`pva_align_take`, with the take's id from
`artifacts/narration/takes.json`); the timing is written beside it
(`artifacts/timing/<take>.json`) and `takes.json` names it.

- By default the voice worker aligns it locally with Qwen3-ForcedAligner. The
  first alignment downloads the model (about 1.3 GB); after that it stays
  loaded like the speech model. `GET /align` on the worker says which model
  and whether it is loaded.
- With `provider: "elevenlabs"` ElevenLabs aligns it instead — only when you
  ask, never as a fallback. It needs `ELEVENLABS_API_KEY` in the agent's
  environment, and each call goes through the episode's spend ledger at an
  estimated price per minute of audio.
- At most 300 s of audio at a time; a take without a `language` needs one
  given (`it`, `en`…).

### Clone voices

The voice worker can speak with an enrolled clone voice, through the Qwen3-TTS
**Base** model.
- **Enrolling** (`POST /voices/enroll`) is the operator's act. It needs a
  reference of 3–30 s, its exact transcript, and a written consent that names
  the source (`self_recorded`, `licensed` or `synthetic`) and its terms.
- **Using it:** Pi lists the voices with `pva_voices` and speaks with one by
  passing `voice: "clone:<id>"` to `pva_synthesize_speech`.
- **Sampling:** `temperature` and `repetitionPenalty` can be set on any
  voice. Without them the worker's defaults apply: temperature 0.7, and a
  repetition penalty of 1.5 for a clone or 1.05 for a preset. Values out of
  range are refused before synthesis. For recited verse, a repetition
  penalty near 1.1, one stanza at a time with each verse on its own line, is
  a reasonable first try.
- **The receipt** names the voice's revision, the reference's hashes, the
  model, the seed, and the sampling when it was set.
- **A channel's characters** name their voice in `voices/registry.local.json`.

### Speech from a ComfyUI server

`pva_synthesize_speech` with `provider: "comfyui-qwen"` speaks through the
Qwen3-TTS nodes of a ComfyUI server you run (`packages/comfyui-speech`): free,
no spend ledger, and never chosen on its own.
- **The address** is `AVG_COMFYUI_URL`. Without it, the server is that of
  a machine with the `comfyui` role in the machines file
  ([Your other machines](#your-other-machines)). Without one, it is `url` in
  the library's `.render/comfyui.json` (`AVG_COMFYUI_CONFIG` names another
  file). `comfyui.json` also sets the nodes: `model`, `device`, `precision`,
  `attention`, `unloadModelAfterGenerate`, `outputPrefix`, `inputSubfolder`,
  `timeoutSeconds`.
- **A server that listens only on its own loopback** needs no tunnel from
  you. Give its machine the `comfyui` role and the tools open one when they
  need it, holding the machine's `gpuLock` around each call. A tunnel you open
  by hand still works with `AVG_COMFYUI_URL`, which goes over the file.
- **Voices:** `voice` is a preset speaker or `saved:<name>` (a voice saved on
  the server); `referenceAudioPath` clones a recording of the workspace, with
  `referenceText` its exact words; `cleanReference: true` cuts it
  (`referenceStart`, `referenceDuration`) and separates the voice from music
  and noise first, `saveVoiceAs` keeps the learned voice on the server.
- **A designed voice:** `voiceDesign` makes a voice from a description
  (Qwen3-TTS VoiceDesign, 1.7B). With `saveVoiceAs` the Base model learns it
  from the line and the server keeps it, so every later line is
  `saved:<name>`. A design needs no consent while nothing is kept; saving it
  needs a consent record with `"saved_voice": "saved:<name>"`.
- **Consent is checked before upload or execution.** A reference clone or
  `saved:<name>` requires `voiceConsentPath`, a workspace-relative JSON file
  **created by the operator**, never approved by the agent on their behalf:
  ```json
  {
    "confirmed": true,
    "source": "synthetic",
    "statement": "I authorize this synthetic reference for this production.",
    "license_or_terms": "Applicable reference licence or permission",
    "recorded_at": "2026-11-16T00:00:00Z",
    "reference_audio_sha256": "<SHA-256 of the original reference file>"
  }
  ```
  `source` is `self_recorded`, `licensed` or `synthetic`. For a saved voice,
  replace `reference_audio_sha256` with `"saved_voice": "saved:<name>"`, exactly
  matching the request. Removing the file or setting `confirmed: false`
  blocks subsequent calls. This records authorization; it cannot independently
  prove ownership. Saved names can change on the server and have no verified
  waveform identity. Uploads and optionally saved voices remain on ComfyUI;
  revoking this local record does not delete them there.
- **The receipt** names the workflow hash, consent-record hash, reference
  hashes, seed and sampling. `requestedRuntime` is what the studio asked for;
  `runtimeVerified: false` means ComfyUI did not attest the actual checkpoint
  hashes or resolved runtime versions. Speech is validated non-silent mono
  PCM16/24 kHz WAV. Qwen times no words: register with `pva_register_take`,
  then align with `pva_align_take` and verify the take.
- **Same flow, explicit choice:** omitting `provider` keeps the local worker
  (MLX or Torch); `comfyui-qwen` is never a fallback. Episodes, channel sources
  and film units use the same synthesis/register/align/verify tools. This does
  not replace the worker's durable `/attempt-jobs` and mastering contracts.
- `pva_capability_status` says whether the server answers, which workflows it
  has the nodes for, and its saved voices; `pva_voices` lists them.
- **Clean only:** `pva_clean_voice` separates a recording's voice from music
  and noise on the same server (optionally cut first) into a new WAV under
  `assets/`, with `<file>.clean.json` beside it. Nothing is cloned.

### Any workflow on a ComfyUI server

The same server runs any graph written down as a workflow
(`packages/comfyui`, ADR-0055): pictures, edits, clips, music.
`pva_comfyui_workflows` lists them and whether the server can run each;
`pva_comfyui_run` runs one in an episode, a channel source or a film unit.
Free on your GPU, never chosen on its own, never a fallback for a paid call.

- **Built in** (core nodes only): `z-image-turbo` (text to image),
  `flux2-klein-edit` (image edit) and `wan22-ti2v-5b` (text or first frame
  to video), all run on a real server; `ace-step-v1-music` (ACE-Step v1
  music from tags and lyrics), not yet. Each takes its model
  files as `model` inputs with defaults, and says where they go under
  `models/`; nothing downloads them.
- **Your server's file names:** where yours names a model otherwise, give
  the file as that input on the call, or once for this library in
  `.render/comfyui.json`:
  `"workflowDefaults": { "z-image-turbo": { "vae": "ae.safetensors" } }`.
  `pva_comfyui_workflows { workflow }` lists the files each loader has.
- **Yours:** export a graph from ComfyUI in API format (*Workflow → Export
  (API)*), replace the values to set with `"{{name}}"` and each output's
  `filename_prefix` with `"{{outputPrefix}}"`, declare its `inputs`,
  `outputs` and `requires`, and save it as
  `library/.render/comfyui/workflows/<name>.json` (every channel and film on
  this machine) or `library/<channel or film>/comfyui/workflows/<name>.json`
  (that one only, in its repository). The `comfyui-workflows` skill and
  `packages/comfyui/README.md` have the format.
- **Before a run** the server is asked, through `/object_info`, for every
  node class the graph names, every input this server's version of each
  node requires, and every model file: what is missing is reported (for a
  model, with the files its loader has) and nothing is sent. `pva_capability_status` shows the same for every workflow.
- **Each output** goes in the workspace by kind (`assets/images/`,
  `assets/video/comfyui/`, `music/`, `artifacts/narration/`,
  `assets/audio/`), never over a file, with `<file>.comfyui.json` beside it:
  the workflow and graph by hash, every value, input files by hash, seeds,
  models, the server's version, `runtimeVerified: false`, $0 and the GPU
  time, which also goes to an episode's or film unit's journal (a channel
  source has it in the receipt only).
- **The server** is found as speech finds it: `AVG_COMFYUI_URL`, else a
  `comfyui` machine of the machines file (a tunnel opened on demand), else
  `url` in `.render/comfyui.json`. On a machine with a `gpuLock`, a run holds
  the lock throughout and waits for it up to `workflowTimeoutSeconds`; the
  receipt names the machine.
- **Settings** in `.render/comfyui.json`, all optional:
  `workflowTimeoutSeconds` (default 1800), `workflowOutputPrefix` and
  `workflowInputSubfolder` (default `studio-workflows`).

### Editing audio

`pva_edit_audio` makes one audio file from others, from a recipe saved
beside it as `<file>.edit.json` (ADR-0047). The recipe can:
- cut takes on words (at the quietest point of the pause, with short
  crossfades);
- reshape pauses with the take's own room tone;
- layer tracks with gains, fades, gain curves and ducking;
- master the mix: loudness, true peak, trims, fades.

The file's report names clicks, level jumps and clipping, and the record
keeps the words carried from the takes. A take made this way registers like
any other and gets its timing with `pva_align_take` `provider: "derived"`.
`pva_analyze_audio` measures any file. The skill is `audio-editing`; the
engine is `@av/audio-edit`.

### Music written as code

Music is written, not generated: a piece is a file of
[Strudel](https://strudel.cc) code, `music/<name>.strudel` in an episode, a
channel source or a film unit, and the studio renders it locally at $0
(ADR-0053). The agent writes and edits the file; so can you, in the studio or
in an editor.

```js
setcpm(96/4)                       // 96 bpm: a cycle is a 4/4 bar
drums: s("sbd*2").gain(.7)
bass: note("<a1 f1 c2 g1>").s("sawtooth").lpf(380).decay(.25).sustain(.2)
keys: n("<[0,2,4] [-2,0,2]>").scale("A3:minor").s("triangle").room(.35)
```

Each labelled statement is a **part**. Three tools work on a piece:

- `pva_music_check` evaluates it without a sound: its tempo, how many events
  each part plays in every cycle, their notes and sounds, and what is wrong (a
  syntax error, a sound that does not exist, a silent part, a control the
  engine ignores, two reverbs asked of one orbit). It also takes `code`, to
  try something before saving it.
- `pva_music_render` writes a WAV (48 kHz stereo, 24-bit):
  - the whole piece or a stretch: `from`, and `cycles` or `seconds`;
  - every part or some: `only`, `mute`; with `stems`, each part alone too,
    at the gain it has in the mix;
  - with a `tail` for reverb to ring out, or as a seamless `loop`;
  - brought to −18 LUFS with one gain, its peaks under −1 dBFS (`loudness`,
    `peak` to change them), never compressed.

  The file goes to `assets/sounds/<piece>.wav` unless `output` says
  otherwise — `music/…` for a film's score, `assets/audio/…` for a scene's
  sound. `<file>.music.json` beside it names the piece and the file by hash
  and holds what was measured: the level and where the highest peak is, the
  spectrum by band, the stereo image, the level through time, the same for
  each stem, and what to listen for — a loop that does not come round, an
  ending cut while it sounds, peaks that kept it well under its loudness.
- `pva_music` lists a workspace's pieces and what was rendered from each,
  and which renders went stale when the piece changed.

The agent cannot hear: it mixes by those numbers, and tells you what to
listen for. The skills are `strudel-music`, `strudel-sounds` and
`strudel-forms`; the engine is `@av/strudel`.

Two things to know:

- **The engine's sounds are synthesized.** Strudel's usual drum machines and
  pianos are sample packs on other people's servers, of mixed licence, and
  are not fetched: a piece that names `bd` or `piano` does not check. A piece
  can load the workspace's own audio files as samples
  (`samples({ rain: 'assets/sounds/rain.wav' })`), and a render records which
  it used. `network: true` on a tool lets a piece fetch a pack; what it took
  is recorded, and its licence is yours to check.
- **Rendering needs a Chrome.** The engine's own is used once a video has been
  rendered, or once `npm run browser --workspace @av/remotion-composer`, in the
  engine's folder, has downloaded it; otherwise any Chrome or Chromium on the
  machine, or the one `STRUDEL_CHROME_PATH` names. One in the studio or library
  folder is not used. `bun run doctor` shows which, under `music`.

In the web studio, a `.strudel` file opens with a player around its text:
`Ctrl+Enter` plays the text as it stands (and replaces what is playing),
`Ctrl+.` stops. The events are drawn part by part as it plays, parts can be
silenced or soloed, and **Render to a file** renders the saved piece. The
**Music** tab of an episode, a film, a scene or a shot lists the pieces with
their renders, to hear and compare.

From the shell, without the studio:

```bash
npx strudel-render check library/…/music/theme.strudel --cycles 8
npx strudel-render render library/…/music/theme.strudel -o /tmp/theme.wav --cycles 16 --tail 3 --stems
```

### Verifying a take

Before a take is used, ask the agent to verify it (`pva_verify_take`). The
voice worker transcribes it locally (Whisper, $0) without knowing the text,
and the studio compares the two. The report goes to
`artifacts/takes/<take>.verification.json`, with:
- **Words:** words or whole lines missing, extra or heard differently.
- **Squeezed runs:** words the alignment gave almost no time. Either they
  were not said, or, when the transcription heard them, the timing is wrong
  there.
- **Pauses:** every pause at a verse end, a stanza end and inside a line.
- **Edges:** the take's start and end, and whether it ends while still
  loud.

Which pauses are too short is the series' or the channel's rule, in its skill
or validator.

### Making a film

A film is one self-contained work, short or feature length, beside the
library's channels (ADR-0050). Ask for one in words — "make a two-minute
film from the footage in ~/shoot and this script" — and the agent loads the
`film-producer` skill and works through it. What it does, and what you can
do by hand at any point:

- **It is produced at three levels.** The film, its scenes, their shots:
  each has its own files, pipeline, cut (`artifacts/cut.json`) and renders.
  A shot's render is a source of its scene's cut, a scene's of the film's.
  Every tool takes a unit as film / scene / shot, and the pipeline, budget
  and approval tools take the same unit as channel / series / episode with
  `_` for the level itself (`tide/010-shore/_` is a scene).
- **Where it stands:** `pva_film` lists every scene and shot in running
  order with its state — no cut, blocked, ready to render, stale, preview
  only, current — and what stands between the film and its final render.
- **Real material:** `pva_ingest_footage` brings camera originals, location
  sound, stock and music into the film's `footage/`, each named by its
  content with a proxy a browser plays, a contact sheet, the instants its
  picture cuts and its loudness. `link: true` leaves large originals where
  they are. `pva_footage` searches the log by its words and
  annotates it; [by what a clip shows](#finding-media-by-what-they-show),
  `pva_find_by_meaning`.
- **Made material:** a shot's takes go under its `assets/`, made with the
  same image, video, Blender, graphics, terminal, voice and sound tools as
  an episode's, addressed to the shot.
- **The cut:** `pva_assemble_cut` makes a unit's cut from what is under it
  and keeps it in step; `pva_edit_cut` edits it with operations applied
  together or not at all; `pva_cut_effects` lists the picture and sound
  effects; `pva_cut_frame` composes one frame with every effect, to judge a
  grade without rendering.
- **An edit can be taken back.** Every write of a cut keeps the cut it
  replaced (the last 200, in the unit's `.cut/history/`), whoever wrote it.
  A person takes the last step back, anyone's, with `POST …/cut/undo`, as a
  new revision, and does it again with `…/cut/redo`; the agent does the same
  of its own steps, with `pva_edit_cut` and `step: "undo"` or `"redo"`
  ([ADR-0112](adr/0112-a-cuts-history-is-its-own.md)).
- **An edit names the revision it read.** `pva_edit_cut` takes
  `expectedRevision` — printed as `cut revision N` by `pva_check_cut` and by
  every edit; 0 for a unit with no cut yet — or `latest: true` for an edit
  that is right on any revision. An edit that names neither is refused. The
  read, the check and the write are held together by a lock, so the agent
  and the browser cannot both write the next revision.
- **A cut changed outside the tools is noticed.** Every write leaves
  `artifacts/cut-record.json`: the cut as stored and the hash of its bytes.
  A `cut.json` that is not those bytes was written some other way — by hand,
  or by the agent with its own tools. A change that touches nothing a person
  locked is recorded and accepted. One that goes against a lock (a locked
  clip or track changed, moved, removed or unlocked, or a lock set) holds
  the cut: the agent's edits, assembly and rendering are refused, the unit
  reads `blocked`, until a person keeps it as it is (**Keep it as it is** in
  the editor, or any save there; `POST …/cut/accept`) or what was locked is
  put back. With `agent: {mode: free}` in the film's `settings.yaml`
  ([the two modes](#the-agent-s-mode)) nothing is held: every change is
  recorded with what it touched.
- **A cut is yours to take away.** The agent deletes and moves no `cut.json`
  that has a record or a history. When you do, the unit says so, and the next
  cut goes on from the revision that was reached, with the one you took away a
  step back. One that is gone and that nobody took away by the studio, with
  something you locked in it, is held like a change against a lock.
- **A render's line in the journal** that could not be written waits in the
  unit's `.cache/media/cut-journal/`, and the next render writes it. If the log names an
  `output/<render>.journal-pending.json`, an earlier engine left it: it is not
  read, `output/<render>.report.json` says which render it was, and you can
  remove it.
- **Rendering:** `pva_render_cut` renders a unit with FFmpeg, first
  rendering whatever under it is out of date and nothing that is not: a
  change to one shot costs that shot and the joins above it. `preview` is
  small and fast; `final` is the film's format and is what the level above
  is cut from. Everything here is local and $0.
- **One render of a film at a time.** A second one is refused, from any
  process — the agent's `pva_render_cut`, a stage, the browser — and the
  refusal says what is being rendered. A render that finishes after its cut
  was edited and rendered again does not take the newer render's place.
- **An episode has a cut too.** The tools of the cut take a series' episode,
  by `channel`, `series` and `episode` in place of `film`, `scene` and
  `shot`: the same edits, locks, history, checks and render
  ([ADR-0116](adr/0116-an-episode-has-a-cut.md)). `pva_assemble_cut`
  lays it from the episode's sections, once each is rendered
  (`pva_render_sections`), with the narration, the music and the effects of its
  timeline on sound tracks. It says what of the pipeline's render a cut does
  not have, and its check says when a take or a section was made again since.
  It renders to `output/cut/`, and the episode's deliverable stays the one its
  pipeline renders.
- **Who decides:** each level's `pipeline.yaml` names its pipeline and the
  one the levels under it run, from a person at every step to only a final
  review. See [the film families](pipelines.md#the-film-families).

In the browser studio a film opens on its **board** — scenes and shots with
their state — and every level has a **Cut** view: sources, a monitor, the
timeline and an inspector. The monitor plays the draft from its sources
(cuts and timing only), the unit's render, or one composed frame, and says
which. You edit a draft with undo and save it as the next revision; a save is
refused if the agent wrote one meanwhile, and the agent's edit is refused the
same way. Lock a clip or a track and the agent and assembly leave it as it
is. **Footage** on the film lists the log with each clip's sheet and proxy.

### Characters and casts

A character is a record apart from how it appears (ADR-0052), owned by a
channel, a series or a film. Ask for one in words — "a guide for this
series, a voice and a dot" — and the agent loads `character-development`,
then `character-forms`. What it does:

- **Who it is:** `pva_create_character` writes
  `characters/<id>/character.yaml` with `character.md` (identity),
  `backstory.md` and `performance.md` beside it. A character with no form yet
  is valid. One drawn from a real person states its `likeness`: whose, and
  what permits it. The studio does not judge the permission.
- **How it appears:** `pva_update_character` adds a *form* — its medium is
  one of `rig-3d`, `model-3d`, `puppet-2d`, `sprites`, `vector`, `images`,
  `photo`, `graphic`, `sound`, `voice`, `other` — and what the form `can` do:
  the actions, expressions, mouth shapes and views it has, by the names a
  script uses.
- **Its history:** what a change replaces is kept, in a channel, a series and
  a film. A person makes and changes characters too, from an application, and
  gives a series its own copy of the channel's (ADR-0134).
- **Releases:** the same tool records a release of a form: a folder
  (`forms/<form>/<release>/` by default) with the hash of its entry file and
  of its whole tree, what made it and its licence. A release is never
  edited; a change is a new release.
- **Casting:** `pva_cast` writes the `cast.yaml` of a series, a film or a
  film's scene: each role's character, the form it wears there and the release
  it is pinned to. A scene has the film's roles, and its own in the place of
  the film's of the same name.
  Another owner's character is named `owner/id` and read where it lives. With
  `asks` it checks what a script wants of each role against what its form
  can do; with `verify` it reads every pinned file again. What it replaces is
  kept in the history. A person casts too, from an application (ADR-0129).
- **What is there:** `pva_characters` lists an owner's characters, or shows
  one in full and verifies its released files.

The studio keeps, hashes and pins a form; it does not play one it does not
understand (a `.blend`, an SVG component stay the job of the kit or tool that
knows the medium). Of the capabilities ADR-0052 names for making a form, two
are built. `pva_generate_model` turns one picture into a 3D model (Tripo H3.1
through fal, paid per model on the episode's budget): what comes back has no
skeleton, and can be placed, turned and lit, not posed. `pva_rig_model` gives
a model a skeleton and weights (Hyper3D or Meshy through fal, paid per rig)
and examines the rig before it answers; `pva_rig_sheet` then poses it in
Blender, at no cost, and renders the poses and the clips on sheets to read
before the rig is released. A rig gets its motion three ways: stock clips
asked for with it (`pva_stock_clips` lists them), a clip carried from
another skeleton (`pva_retarget_clip`, local), and a person's motion made
from a sentence (`pva_generate_motion`, Hunyuan Motion through fal, paid per
motion). `pva_release_model`, which a person runs too, makes the rig the character's in one step: it
stands the figure in its file (facing +z, feet on the ground, at the height
given), copies it with its clips, sheets and records into the character's
folder, and records the release. `pva_rig_shot` then films a role of the
cast, or a rig still in the episode, playing a clip, locally, into a clip of
video like any other: one character on an empty stage. `pva_stage_shot`
films several in one picture, on a set (a `.blend` with marks) or on an
empty stage: each stands on a mark and does one thing after another, a walk
goes at the pace read from its clip and round what stands in its way, a
hand reaches for a mark, a thing or another player, a thing is taken,
carried and put down, and the tool says who was out of the picture, hidden
by the set, in another's place, sliding, through something, or short of
what it reached for. The set may also be a `.glb` of a place, which the
stage lights and `setScale`, `setTurn` and `setMove` put right; in a film,
`locationSet` names a location's 3D set. In a place the camera stays inside
its walls (brought in front of the first one, its lens widened to keep the
framing), and a player put where there is no room to stand on the floor, on
a table, is told so.

A character that speaks has a face drawn on its head ([ADR-0059](adr/0059-a-drawn-face-moved-by-one-face-timeline.md)).
`pva_make_face` (Blender, local, free) finds the eyes, brows and mouth painted
on a rig's head, or places them, and keeps the face with a sheet of every
mouth, feeling, look and view in `artifacts/face/<name>/`;
`pva_release_model { …, face }` releases it with the rig (for a rig already
released, a new release with the face). In `pva_rig_shot` and
`pva_stage_shot` a character with a face wears it, at rest and blinking; an
act `says` an aligned take, `feels` a feeling (neutral, happy, sad, angry,
surprised, asking) and `looks` at the camera, a direction or another player.
The mouth takes the shape of each sound of the take (Italian by rule,
English from CMUdict, other languages from the voice's loudness), the takes
come back laid on `<shot>.speech.wav`, as long as the shot, and the tool says
how the mouth followed each voice. `pva_face_timeline` makes the same face
timeline alone, for a vector figure: a channel's own kit (the application
ships no character kit, ADR-0061) would take it as its `face` prop, sampled
one frame per video frame by `kitFace` of `@av/face`. `kitFace` runs in
Node: a kit, drawn in a browser, cannot import `@av/face`, and a sealed
series compiler cannot either, so nothing makes those frames for a timeline
yet. Motion from a video is not built, nor mouths for sprites and cut-out
puppets. The browser studio has no view of a cast.

### Places of a channel and of a series

A place that several episodes go back to is kept once, in the channel or in one of its series
([ADR-0133](adr/0133-a-channel-and-a-series-have-places-of-their-own.md)): its name, its text, its pictures and its tags, in
`locations/<id>/location.yaml`.

- `pva_places` lists the places a channel or a series sees, or shows one in full. A series' own is seen in place of its channel's of
  the same id, whole; one whose record is broken says so, and which is used instead.
- `pva_create_place` makes one and never overwrites; `pva_update_place` changes one part by part. Its pictures are files of
  the place's own folder.
- `pva_use_places` says which places an episode uses, in the episode's `episode.json`.

Such a place can have 3D sets, made once for every episode that goes back to it ([below](#a-locations-3d-set)).

A person does the same from an application, and what a change replaces is kept. A film's places are its `locations/<name>.md` and
their 3D sets (`pva_location_sets`).

### A location's 3D set

A film's location can be made once in three dimensions and every angle
taken from it ([ADR-0057](adr/0057-atlas-builds-location-sets-behind-world-capabilities.md)):
World Labs Atlas turns pictures of the place into estimated cameras and
depth, a Gaussian splat, a GLB mesh, and views along a camera path.

> **Written from Atlas's documentation, run against the service once.**
> Posing, a draft splat and a mesh ran on 2026-11-29; views, a refined splat
> and cancelling a job have not, and a tool says so when it does one of
> them. Start with a draft, and read [the notes](notes/worldlabs-atlas-api.md)
> first.

| | |
|---|---|
| `pva_location_set` | pictures of the film, or of the place's folder (1–64) → posed frames: a camera and a depth map each, on one `size` |
| `pva_location_views` | an orbit, a push or cameras given in full → stills, with their depth so they can join the splat; `plate` joins them into a clip instead |
| `pva_location_splat` | the frames, and `withViews` → `draft.spz`; `refined.spz` only after a draft and with the operator's go-ahead |
| `pva_location_mesh` | a splat → a GLB for `pva_stage_shot { locationSet }` |
| `pva_location_sets` | what the sets hold and cost, their licence, their running jobs, the prices; `cancel` stops a job, or closes one |

Everything lands in `library/<film>/locations/<name>/sets/<set>/`, with a
provenance record per operation and `licence.json`. Nothing there is
committed to this repository.

Its `set.json` says what the set holds and is the engine's own record
([ADR-0138](adr/0138-a-sets-record-is-the-engines.md)): it is read as any file, and written by these tools alone. The files beside it
are yours. One that you take away, or an undo does, is made again when its step is asked for again: a new job and a new payment, or, for the very same
request, what Atlas made for it, at no charge. Posing again sends the pictures again, so it is always a new payment; and so is a step that a version of Sergio
before ADR-0138 made. A set's folder is moved, renamed and deleted whole, but not while a job of the set is under way: collect it, stop it or give it up first. On the disk
nothing stops you, and by its new name the set has no job: the step would be paid again.

A step whose call was cut off goes on when the tool is called again with the same arguments, and is paid once. One whose job ended with nothing made
is a new job when it is asked for again. `cancel` stops a job, and with `giveUp` forgets one that can be neither collected nor stopped, at its full price; a job that was noted and never sent is let go for nothing.

You do the same as Sergio from an application: it lists the tool with the others a person runs, at the film, or at the episode that asked for the job, which has its price on its ledger. A job given up is closed on your word: whether it ended at World Labs is
not known, so look at the project's jobs at atlas.worldlabs.ai first. When the note of a job cannot be read, and not because the disk fails for a moment, the set is held until you let it go, with `"cancel": { "location": …, "set": …, "free": true }`, which is yours alone: nothing is given back, and the step may be paid a second time.

Collect a film's running jobs before you update Sergio from a version before ADR-0138: a request whose answer it never heard would be asked again as a new job.

**A place of a channel or of a series** has sets by the same tools ([ADR-0137](adr/0137-the-3d-sets-of-a-channels-and-a-series-places.md)):
give `channel`, `series` and `episode` in place of `film`. They name the episode that asks: it pays, on its own ledger and under its
own budget, and the place is the one its series sees by that id. The set is the place's, in
`locations/<id>/sets/<set>/` of the channel or the series, for every episode; its pictures are named from the place's own
folder. Such a set has one job at a time: another episode that asks meanwhile is told whose it is, and pays nothing. A job that
outlasts its call is collected by the episode that began it, with the same call. That episode alone stops it, or any that sees the place once it was deleted, and `cancel` with `giveUp` forgets
one that can be neither collected nor stopped, at its full price. A step whose job ended with nothing made is a new job, and a new payment, when it is
asked for again.

- **The key** is `WLT_API_KEY`, in the environment or the untracked `.env`
  at the repository root, like the other providers' keys (the environment
  wins): the name Atlas's own CLI and client read. Make it in the Atlas platform, for one project,
  with the scopes `tasks.create`, `operations.read`, `assets.create` and
  `assets.read`, and `operations.cancel` if `cancel` is to work.
- **Your account**, as far as it is not a secret, is
  `library/.render/worldlabs-atlas.json`:

  ```json
  {
    "plan": "paid",
    "credits": { "images2PosedRGBD": 100, "splats2Mesh": 1000, "atlasGenerate.perView": 50 },
    "maxWaitMinutes": 45
  }
  ```

  - `credits` are the prices of your rate card, in credits (1,000 to the
    dollar). One raises a published price and never lowers it, and a 0 is a
    price not known; while the file cannot be read, no paid step begins
    ([ADR-0115](adr/0115-what-a-person-pays-is-set-by-nothing-the-agent-can-write.md)).
    The file is yours: the agent's tools do not write it.
    Atlas's documentation prices only a splat: 500 for a draft,
    5,000 refined; for the rest it sends you to the rate card in the
    platform. The numbers above are placeholders, not prices. A step with no
    price is refused by a film that has a budget, and recorded as unpriced
    by one that has none.
  - `plan` is `paid` or `free`. A key does not say which, and the licence of
    what it makes depends on it: Atlas's Terms give you what paid access
    makes, and keep what free, trial or promotional access makes, licensed
    for personal, non-commercial use. A set made under a free or an unstated
    plan is marked as not for commercial use.
- **Money.** Every step reserves its price on the film's ledger
  (`pva_budget_status { channel: <film>, series: _, episode: _ }`) and
  settles at that price: an Atlas operation does not say what it was
  charged, so the ledger holds the estimate and your account's Usage page
  holds the truth. A splat that fails is free, and is released; so is a
  step Atlas refuses.
- **One size.** A set is on one of four grids (1280×720, 960×720, 528×704,
  720×1280; `size`, default 1280×720): its pictures are cropped to it, and
  every frame of its splat must be on it.
- **Long jobs.** A draft splat takes about half a minute, a refined one
  15–30 minutes. A step that outlasts `maxWaitMinutes` stays written in the
  set (`jobs/<step>.json`), already settled at its estimate; calling the
  same tool again with the same arguments waits for it and pays nothing
  more. The same step asked twice is one job at Atlas too: it carries the
  same idempotency key.
- **720p.** Views and plates are references and backgrounds, not a film's
  final picture.
- **By hand**: `npm run cli --workspace @av/worldlabs-atlas -- health`
  (no key, no charge), `prices`, `operations`, `operation <id>`,
  `wait <id>`, `cancel <id>`, `trace <id>`.

### Style templates

A style template is an optional, ready-made road to a look (ADR-0054): ask
for "a film in the risograph style", "this scene using 'Tide riso'", or for
nothing — a channel, a series, a film or a scene with no style is made as
before. The agent loads `style-templates`. What it does:

- **Which there are:** `pva_styles` lists the studio's templates
  (`studio/style/templates/`), the library's own (`library/_styles/`) and a
  channel's or film's (`<project>/styles/`), nearest winning; with `name` it
  finds one by the words a person uses and shows its brief and parameters.
- **Applying one:** the creation tools take `style` (a new film also takes
  the style's format), and `pva_apply_style` gives one to a level that
  exists. The level gets its own copy in `style/`: `STYLE.md` (the brief),
  `style.json`, `params/*.json` and `style.yaml` (where it came from). A
  scene's or a series' style wins over its project's; `fromParent` copies
  the level above's to change it.
- **Parametric:** the brief never writes a value inline. "Print it in
  <code v-pre>{{palette}}</code>" reads `params/palette.json`; a colour is <code v-pre>{{palette.accent}}</code>,
  a value <code v-pre>{{print.timing}}</code>. `pva_style` gives the brief a unit reads with
  every value filled in, and pins the style for it.
- **Changing it:** `pva_set_style` changes a parameter file's values, or the
  brief, checked. Every unit that read the style keeps a pin on it
  (`source/pins/style.json`), so a change makes the stages that read it — a
  film's `bible`, a scene's `direction`, a shot's `plan` and `media`, an
  episode's art direction — and everything downstream stale. Through the
  gateway the change is accepted at once (`POST /api/style/<project>/<series>/renew`
  does the same for an edit made by hand; so does `vpr pin renew <unit> style`).
- **Keeping one:** `pva_save_style` keeps a level's edited style as a
  template anyone can name.

In the browser studio, a channel's, a series', a film's or a scene's overview
has a Style panel: a template to choose, colour pickers for its palette and a
control for every value, the brief as it reads now, and how many units a
change will make stale.

## 1b. The same agent in Claude Code

The tools above are written once, against Pi's extension API, in
`studio/agent/`. Claude Code gets the same ones from an MCP server that hosts
that extension unchanged (`studio/agent/mcp/server.ts`, ADR-0048), and the
skills and hooks come with them in a plugin (`plugin/`). Make a studio folder
once, then start Claude Code there:

```bash
bin/sergio init ~/sergio-studio
cd ~/sergio-studio && claude
```

The plugin is on in that folder only ([Install → Alpha](install.md#alpha-install-sergio)).
Its server is `bin/sergio mcp`, run in the folder Claude Code opened: the
library is that folder's `library/` unless `AVG_LIBRARY_ROOT` says otherwise,
and `.env` and `.gateway-token` are read there too. `bin/sergio mcp` (or
`bun run studio:mcp`) runs the server alone, for any other MCP client.

A session in the repository is not Sergio: the repository is where Sergio is
developed, and it has no `.mcp.json`, no production skills and no production
hooks ([ADR-0058](adr/0058-sergio-works-in-a-studio-folder.md)).

`bun run studio:tool -- <pva_tool> '<json>'` (or `@params.json`) runs one tool
from the shell, the same registration, and exits: for jobs longer than an MCP
call should wait, such as an hour's render, started in the background with its
output in a log. Progress (the render bar, one line every 2%) goes to stderr,
the result to stdout.

| Under Pi | Under Claude Code |
|---|---|
| tools `pva_*` | `mcp__plugin_sergio_pva__pva_*` (same names, descriptions, schemas) |
| `/video`, `/render`, … | the server's prompts: type `/` and look for `video`, `render`, … |
| the package's skills (`plugin/skills/`) | the plugin's, `sergio:<name>`: `plugin/skills/`, written by `bun run compose` from the same sets (never `skills/development`), plus `pva-executive-producer` |
| the library-visibility warning at session start | the plugin's `SessionStart` hook (`bin/sergio hook session-start`) |
| review activity starts a turn | live with `bun run studio:claude` (see below); otherwise it waits for your next prompt (a `UserPromptSubmit` hook) |
| stage updates in the conversation | the same hook, on the next prompt |
| the status bar | `studio/agent/claude/statusline.mjs` (opt in, below) |
| `/login` for the Codex image route | Pi's login still works when Pi is installed; or `codex login`; or `AVG_CODEX_TOKEN` |

Read-only tools (`pva_channels`, `pva_journal`, `pva_budget_status`, …) are
allowed in the studio folder's `.claude/settings.json`, which `sergio init`
writes; anything that writes or spends asks first,
as Claude Code does. Under Pi nothing asks.

**Live review activity.** Under Pi, an operator's review comment starts a turn
as it arrives. Claude Code takes such a push only from a *channel*, a research
preview that works in interactive sessions:

```bash
bun run studio:claude -- ~/sergio-studio   # claude in that folder, the pva server as a channel
```

Claude Code shows a confirmation at start. Without it the activity is not lost:
it reaches the agent with your next prompt.

**Status line.** It is a personal choice, so `sergio init` does not set it.
In the studio folder's `.claude/settings.local.json`, with your checkout's path:

```json
{ "statusLine": { "type": "command",
    "command": "/path/to/sergio/bin/sergio statusline" } }
```

**Long renders.** A tool call that runs past two minutes moves to the
background in Claude Code and its result arrives when it settles. When the
client asks for progress, the server reports it every minute, so a render is
not taken for an idle call (Claude Code gives a silent stdio call 30 minutes;
`CLAUDE_CODE_MCP_TOOL_IDLE_TIMEOUT` changes that).

## 1c. The same agent in Codex

`sergio init` also turns Sergio on for Codex when `codex` is on your PATH:

```bash
bin/sergio init ~/sergio-studio
cd ~/sergio-studio && codex          # Codex asks once to trust the folder
```

It adds the checkout as the marketplace `sergio`, installs the plugin
`sergio@sergio` (the same `plugin/`, read through its portable manifest
`plugin/plugin.json`: the producer's skills, as `sergio:<name>`), turns it off
in your `~/.codex/config.toml` and on in the folder's `.codex/config.toml`, and
declares the `pva` server there with the folder as its working directory:
Codex names no project folder to a plugin's own server, so the server is the
project's. The lines `sergio init` owns sit at the top of that file, between
`# sergio init: begin` and `# sergio init: end`, as dotted keys
(`mcp_servers.pva.cwd = …`), so whatever you write below them stays yours.
A folder whose `.codex/config.toml` already declares `[mcp_servers.pva]` or
`[plugins."sergio@sergio"]` itself is left alone: remove those, then run init
again.

Codex keeps a copy of the plugin, unlike Claude Code and Pi, so after
`git pull && bun install` run `sergio init` on the folder again. Codex reads
project configuration only in a folder you trust, so until you do, the folder
has neither the plugin nor the server. The plugin's hooks are Claude Code's;
Codex asks before running them.

## 2. Agent plus gateway plus web studio

The gateway manages browser-facing agent sessions and streams events. It also
serves the agent's pipeline tools over HTTP. Start it
in its own terminal:

```bash
cd studio/gateway
npx tsx src/index.ts config.json      # or: bun run dev
```

From anywhere else, and where there is no `npx` (an engine package,
ADR-0062), `sergio gateway <config.json>` starts the same gateway. It takes
the configuration's path and nothing by default, and the file has to name
`token.file`, `operatorKey.file` and `libraryRoots`: one that leaves any of
them out is refused (exit 2, naming what is missing), since the defaults
would make the token and the operator key in the directory you run it in,
a studio folder where the agent reads, and serve that folder as the
library. Relative paths in the file (the library, the token, the operator
key) start at the configuration file's folder, wherever you run it from;
name a place for the two credentials that is not a studio folder or a
library. The commands above keep the defaults, and read relative paths from
the directory they run in.

Verify:

```bash
curl -s http://127.0.0.1:5198/health
```

Expect `"overall":"healthy"` with `gateway: ready` and `runtime: ready`. In the
first moments `runtime` and `adapter` say "Not asked yet": the gateway asks them as
it starts, and `/health` says what they last answered.

`pi` is the agent the gateway runs, and `agent` says which: Pi, Claude or
Codex. For Pi it says which one the gateway starts, its version and how many
sessions it has live (`Pi 0.84.2 (pi on PATH): 0 live sessions`); `degraded`
says that it was found but has no model to converse with (no provider's key, no
login) and what to do, from what Pi said when the gateway started or was last
asked (`askedAt`); `down` says why none can be used (the gateway needs Pi
0.80.4 or later) or why the last session did not start. For Claude it is
`unknown` until the first turn when the gateway's environment holds no key:
whether Claude Code is logged in is known only then. Reading `/health` starts
nothing and asks nothing: after a login (`pi`, then
`/login`; `codex login`) it keeps the old answer, with its time, until a request
with the token asks again, `GET /api/agent/models`. Asking Pi starts one, offline
and with no prompt, in your home: it locks Pi's `settings.json`, `auth.json` and
`models-store.json` for the moment it reads them, changes none, and makes an empty
`auth.json` and `models-store.json` where there is none. One entry is *expected* not to be ready
yet, and is not your setup being wrong:

- `adapter: degraded` — a provider whose requirement is unmet. `FAL_KEY` unset
  means `image.generate` is unavailable; nothing is substituted for it.
  `/health` says only whether the key is set; whether fal takes it is asked
  with the token, `POST /api/keys/fal/check`, and `GET /api/keys` lists every
  key the engine reads by name (#238).

Then the browser studio:

```bash
cd studio/web
bun run dev            # http://localhost:5173
```

The agent finds the gateway at `http://127.0.0.1:5198`; `AVG_GATEWAY_URL`
overrides it, with the same kind of address; the events are heard at its `/ws`,
which need not be named. The gateway writes its token to `.gateway-token` in its own
working directory (`studio/gateway/` with the commands above). The pipeline
tools look for `.gateway-token` only in the agent's working directory, so set
`AVG_GATEWAY_TOKEN` to the gateway's token (or copy the file there).

### Which agent the studio drives

The gateway keeps one session with the agent per unit: an episode, or a
film, a scene or a shot. By default that session is Pi's: the gateway starts
`pi --mode rpc` in the unit's folder, with the studio extension, and drives it
over Pi's RPC (ADR-0075). It runs the `pi` it finds in `~/.bun/bin`,
`~/.local/bin`, `/usr/local/bin` or `/opt/homebrew/bin`, else the Pi installed
with the repository (run by the gateway's Node), else `pi` on PATH;
`AVG_PI_COMMAND` names another. Each Pi found is asked `--version` first
(at most 5 s, without holding the gateway; health's `pi` says `unknown` while
it asks) and one older than 0.80.4 is passed over. A choice that found no Pi
to drive (none there, all too old, or none that said its version within 5 s)
is made again when next asked for, 10 s or more later, so a Pi slow to
answer, or installed while the gateway runs, is taken without a restart; a
Codex is chosen the same way. The Pi `AVG_PI_COMMAND`
names is taken even when it says no version, as a wrapper may not pass
`--version` on: health then reads "version unknown", and that Pi must be
0.80.4 or later, or a turn never ends. Pi uses its own model and keys (`pi` and
`/login` set them up); a Pi that cannot start, for want of a model, is said in
the message's failure. With

```bash
AVG_AGENT_BACKEND=claude npx tsx src/index.ts config.json
```

it is a Claude Agent SDK session instead: the same tools (the MCP server of
section 1b), the producer's skills and hooks (the plugin), the library the
gateway serves, and the environment Pi would get (no operator key,
`AVG_HEADLESS=1`).

A client talks to a unit's session through three routes under the unit
(`/api/channels/:channel/series/:series/episodes/:episode/agent/…`, `_` for
a film's level itself; `studio/gateway/docs/API.md` has their answers):
`GET session` reads it, `POST messages` sends the agent a message, and
`POST stop` stops the turn in progress. What was said and done is kept in
the unit's folder, `journal/agent-session.jsonl`, and is there after the
gateway restarts (ADR-0064). It stays on the machine where it was said: a
channel shared by git does not carry it. With Pi, a message is Pi's `prompt` (into the
turn in progress, if one runs; a new production or a rerun after it), and a
stop is Pi's `abort`. Nobody is there to answer a dialog an extension opens
(`select`, `confirm`, `input`, `editor`): the gateway refuses it at once, and
says so on the `adapter` channel as `pi-stderr`.

The web studio's agent bar sends its messages through `POST messages`, about
the unit that is open, and says what the gateway answered (a message that had no
answer is offered again there, and is not taken twice; only in the tab that sent it); what the agent then
says is in `GET session`, which the bar does not show. Operator review
activity starts a turn in a unit's live session on its own: with Claude the
gateway starts it, with Pi the studio extension does, from the gateway's
event stream. For a Pi the gateway started, one comment sent with the
operator's key is one turn, of the Pi that works on that unit and no other.
What starts none:

- A comment sent without the operator's key, as from the web studio before you
  enter it, counts as Sergio's own: it does not wake the agent the
  gateway started. Enter the key.
- A comment made while Pi is not connected to the gateway is kept, and Pi is
  not told of it later: it sees how many threads are open when it next gathers
  the unit's state. Send it a message, or answer in the thread.

The Pi the gateway starts works on the library the gateway serves, given to it
as a full path in `AVG_LIBRARY_ROOT`.

A Pi you start yourself hears every unit, and the threads it opens too: one
that opens a thread each time it is woken goes on until you stop it.
Beside the gateway's Pi on the same unit, one comment is at least two turns,
one in each, and more when either opens a thread. All are paid. Keep
one of the two.

What the agent does is published on the agent's event channel (`pi`):
`agent_start`, `message_end`, `tool_execution_start`, `tool_execution_end`
(whether the tool failed, never what it answered), `agent_end` (with its
cost) or `agent_cancelled` for a stopped turn, each with its `backend`
(`"pi"`, `"claude"` or `"codex"`); and each entry the gateway records, as
`session-entry`. The gateway builds them from what the agent did; Pi's own
events (a tool's input and output, every streamed word) are not forwarded. `GET /`
names the backend. `GET /` also says which Sergio the gateway is (`engine`:
the release and the commit) and which `contracts` it carries, for a client
built against one version of them.

Nobody is there to approve a tool call, so the session runs in Claude Code's
`dontAsk` mode: the studio's tools, file reading and editing, the shell and
skills are allowed — what Pi has — and the web searched and read
(`WebSearch`, `WebFetch`); anything else is refused. Change that
with `AVG_CLAUDE_ALLOWED_TOOLS` and `AVG_CLAUDE_PERMISSION_MODE`. It uses the
Claude credentials of the user running the gateway (`claude` login or
`ANTHROPIC_API_KEY`); `AVG_CLAUDE_MODEL` picks its default model.

With `AVG_AGENT_BACKEND=codex` it is a Codex session (ADR-0076): the gateway
starts one `codex app-server` per unit, in the unit's folder, and drives it
over its JSON-RPC on stdin and stdout. It runs the `codex` named by
`AVG_CODEX_COMMAND`, else the one it finds in `~/.local/bin`, `~/.bun/bin`,
`/usr/local/bin` or `/opt/homebrew/bin`, else `codex` on PATH, and passes
over one older than 0.179.0 (the version verified, not a measured minimum);
install it with `npm install -g @openai/codex`. Codex uses its own login and
configuration: the operator's `CODEX_HOME` (`~/.codex`), or the folder
`AVG_CODEX_HOME` names. The gateway writes nothing there; Codex keeps its
threads and state there, so the gateway's threads show in that Codex's
history. Until `codex login` has been run, the session is unavailable and
says so; the login is read again on a later request. The studio's tools come
as the MCP server `pva`, approved without asking and never cut off by
Codex's own time-out, and the producer's skills from the repository; the
operator's other MCP servers load too. When `config.toml` undoes the `pva`
server (`enabled = false`, `disabled_tools`, `enabled_tools`, a tool's
`approval_mode`, or an `env` of its own for it), Codex is unavailable, saying
what and in which file. A session runs with no approvals asked
(`approvalPolicy` `never`); the model's own shell commands and edits write
only in the unit's folder, `/tmp` and `$TMPDIR`, without network, while
Sergio's tools and the operator's MCP servers run outside that sandbox, with
the network. An approval or a question Codex asks is refused at once and
said as `pi-stderr`. A message is a new turn, or a steer into the one in
progress; a new production or a rerun waits for the turn's end. A stop
interrupts the turn, or the turn about to start. Codex says no cost: `agent_end` has
`costUsd` 0 with `costKnown: false`, and the turn's and session's tokens.
The model and effort are Codex's defaults, unless the studio chose them.

### The agent's model and effort

A person chooses the model the gateway's agent runs, and how much effort it
spends, without restarting the gateway (ADR-0078). The choice is the
studio's, one per backend, and each part is optional: `null` runs the
default (`AVG_CLAUDE_MODEL` for Claude, else the backend's own).

- `GET /api/agent/models` lists what the agent can run and the levels each
  model takes, asked of the backend without a turn: nothing is billed.
- `PUT /api/agent/choice` with `{ "model": "sonnet", "effort": "high" }`
  sets it; `{ "model": null, "effort": null }` clears it. A model the
  backend does not offer, or a level the model does not take, is refused.
- The gateway keeps it in `agent-choice.json` beside the operator key (or
  where its `agentChoiceFile` says, never in a library), so it survives a
  restart.
- New sessions run it. A live Claude or Codex session takes it at its next
  turn, never during one; a live Pi session at the unit's next session, since
  changing Pi's model live would rewrite the operator's Pi settings.
- `GET /` and a unit's session page name the choice; the page's live session
  says the model and level it runs, and whether it runs the latest choice.

The routes and their answers: [the gateway's API](reference/gateway/docs/api.md#the-agent-s-model-and-effort-authenticated).

## 3. Agent as an RPC subprocess

How the gateway drives Pi: `pi --mode rpc`, one JSON command a line on its
stdin, its answers (`type: "response"`) and its events on stdout. The
protocol is `docs/rpc.md` of `@earendil-works/pi-coding-agent`. To look at it
by hand, ask Pi its state; this starts no model turn and needs no key:

```bash
printf '{"id":"1","type":"get_state"}\n' \
  | npx pi --mode rpc --offline --no-session
```

## 4. Driving stages by hand: `vpr run`, `complete`, `status`

The execution service owns what ran, when, and whether it counted. `vpr` is one
of its callers; the gateway and the agent are the others, and all three go
through the same service, so a stage claimed in one is visible to the rest.

Every command below takes `--library <path>` (see section 0) and `--json`.

**Which pipeline.** A command runs the pipeline the library declares for the
episode: the `pipeline:` key of `pipeline.yaml` in the episode, else its
series, else its channel (the files the gateway reads too). The key holds a
pipeline id, or a pipeline defined inline, which runs by its `id`. With no
declaration it runs `narrated-illustrated-video`; `--pipeline <name>` overrides
both. A `pipeline.yaml` that doesn't parse, or names something that isn't a
pipeline id, fails the command (exit 2) without claiming anything; the gateway
still passes over such a file. The built-in
pipelines are found through `@studio/pipelines`; `AVG_BUILTIN_PIPELINES`
points elsewhere.

**A series episode's stages follow its files.** An episode with an
`episode-spec.json` is made with the studio's tools (`pva_init_spec`,
`pva_generate_image`, `pva_register_take`, `pva_align_take`,
`pva_build_timeline`, `pva_layout_sheet`, `pva_compose_video`), which write
files, not the journal. So `vpr status`, the gateway's `/status`, Pi's
`pva_gather_context` and the web studio read its `series-production` stages
from those files (`"source": "files"`):
- the spec is done when it has no `__FILL__` left and loads;
- pictures when every asset it names is in `assets/`;
- takes when they are registered and aligned;
- the timeline when it matches what the compiler makes of them;
- the check when the series rules pass;
- the sheet when it pictures that timeline and the operator approved it (web
  Storyboard, or `vpr sheet approve`);
- the render when `output/current.json` names an audited render of that
  timeline.

**A spec a person sent back holds the building**
([ADR-0107](adr/0107-a-spec-sent-back-holds-the-building-of-its-episode.md)): `pva_build_timeline`,
`pva_layout_sheet`, `pva_compose_video` and `pva_compose_videos` are refused
`spec-sent-back`, and so are the stages from `timeline` on, for the agent and
for a person, until a person approves it (`vpr approve … spec`, or the
application). Mending the spec, asking for its review, naming another pipeline
or renaming the episode does not free them; what was built before stays. The
status says it as `hold`. An episode sent back before the update that brought
this, and not approved since, is held from the update on.

A changed file makes its stage stale by itself. Each stage's `stateReason`
says what is missing and which tool makes it. The stage panel offers no run,
approve or reject for such an episode: those go through the journal. Claims
still do, for the stages the gateway can perform itself, but a sheet approved
only at the journal's gate (`vpr review`) is not seen here: approve it in the
Storyboard or with `vpr sheet approve`.

**`vpr run`** claims the next runnable stage — or the one named by `--stage` —
and prints the command that closes it:

```bash
node studio/runtime/dist/src/cli.js run my-channel/my-series/ep001 \
  --library "$PWD/library"
# Claimed "brief" until 2026-09-21T10:35:00.000Z. Perform it, then:
#   vpr complete my-channel/my-series/ep001 brief --library … --lease l-7 --outputs PATH
```

It claims; it does not perform. The lease is what the claim is worth: hold it,
do the work, and close the stage before it expires (`AVG_CLAIM_TTL_MS`, default
fifteen minutes). An abandoned claim needs no cleanup command — the lease lapses
and the stage becomes runnable again.

`--dry-run` says which stage it *would* claim and takes no lease.

A stage named with `--stage` that has completed, or waits for its review, is
not claimed again unless `--rerun` says so (#235): without it the answer is
`blocked` with `reasonCode: "completed"` (`"stale"` for a stale stage, which
a rerun brings up to date), and nothing is written. A stage that depends on a
stale stage is held by it whatever its own state, rerun asked or not, and
taken or running too, whoever asks: `blocked` with `reasonCode:
"stale-upstream"` and a sentence naming the stale stage. A completion of a
stage a stage above it ran again after it was claimed (or whose source pin was
renewed) fails with the same code, and the stage can be taken again on the
inputs as they are now.
The status says the same of it, and gives a stale stage `holds`, the stages
it holds. A claim and
its dry run say what the claim is as `claimKind`: `first`, `retry` (the stage
failed, or its claim lapsed) or `rerun`. `vpr rerun` asks for its reruns
itself.

`--for-agent`, run with the operator key, takes a stage that declares
`autopilot: false` for the agent to perform (#216,
[ADR-0068](adr/0068-the-operator-takes-an-attended-stage-for-the-agent.md)):
the claim lasts two hours, or `--ttl <ms>` (a minute at least, never more than
`AVG_AGENT_CLAIM_MAX_TTL_MS`), and
the agent's own claim of the stage (`pva_claim_stage`, or `vpr run` as the
agent) is answered with it, so nobody copies an id to the agent. Without the
key it is refused, `reasonCode: "operator"`.

**`vpr complete`** closes a claimed stage. `--outputs` is required unless you
pass `--failed`: the performer is the only party that knows what it produced,
and a completion with no outputs named is a claim that a stage ran with nothing
to show for it.

```bash
node studio/runtime/dist/src/cli.js complete my-channel/my-series/ep001 brief \
  --library "$PWD/library" --lease l-7 --outputs artifacts/brief.md
node studio/runtime/dist/src/cli.js complete my-channel/my-series/ep001 brief \
  --library "$PWD/library" --failed --error "the model refused"
node studio/runtime/dist/src/cli.js complete my-channel/my-series/ep001 brief \
  --library "$PWD/library" --lease l-7 --release --reason "taking it myself"
```

`--release` gives the claim back when nothing failed (#237): the journal
records `stage-released`, the stage is left as it was before the claim
(pending, completed or failed), and the retry limit does not count it. A
claim given back with `--failed`, as before, counts as a failure. `--release`
needs the claim's `--lease`: a release that names none, or another claim's, is
refused and frees nothing. On a stage that declares `autopilot: false` the
operator closes a claim the operator took for themselves, and the agent closes
one only when it was taken for the agent (`--for-agent`); otherwise the answer
is `blocked`, `reasonCode: "holder"`, whatever id is given (#216). The refusal
of a wrong id names the open claim's only to the operator. On another stage the
id guards against a mistake, not against someone who means to give another's
claim back: it is in the journal.

Outputs must exist and must live inside the episode directory, and together
they must be what the stage's manifest declares: a file of the declared kind
for each declared file (a `.json` for `cut.json`, a video for `output.mp4`,
wherever the performer keeps it) and a file kept in a directory for each
declared directory. A `.json` output must parse, and `cut.json`,
`edit-timeline.json` and `takes.json` must meet their contracts. A completion
that does not is recorded as a failed attempt, with the reason. A stage whose
pipeline declares a review gate completes as `awaiting_review`, and exits 0 —
completion is what happened, acceptance is a separate decision.

**`vpr status`** replays the episode's journal and reports each stage's state:

```bash
node studio/runtime/dist/src/cli.js status my-channel/my-series/ep001 \
  --library "$PWD/library" --json
```

It reports what the journal records, not what is on disk. **An episode full of
artifacts but with no journal reports every stage `pending`** — that is
correct, not a bug: files in a directory are not evidence that a stage ran
under a lease, and the previous behaviour (inferring completion from file
existence) is what made the CLI's report disagree with everything else.

Its output carries the episode's budget, from the spend ledger described in
"Budget" below.

**`vpr approve`** and **`vpr reject`** (which requires `--note <text>`)
decide a stage that completed with `gates.review: human` — the same call the gateway's
`/approve` and `/reject` routes and the browser studio make
(avg-qr4.3). Whether either one actually grants anything depends on who is
running it: see "The operator key" below.
`--review-of <reviewOf>` says what the decision is about (#215): the
`reviewOf` that `vpr status --json` or `vpr takes --json` shows for the stage.
If the stage's take, or its files, changed since, nothing is recorded and the
answer is `blocked` with `reasonCode: "changed"` and the `reviewOf` of what is
there now. Without it the decision is recorded as made without it; the gateway's
routes require it of the operator (ADR-0099).

### Takes

A stage that runs again does not destroy the result it replaces (avg-qr4.6).
Every completed attempt is kept read-only, as a **candidate**, under
`attempts/<stage>/<attempt>/` in the episode. The journal records which
candidate the stage currently stands on, called its **take**. By default each
new completion becomes the take, which is how it always worked.

**`vpr takes`** lists the candidates of each stage, or of one stage. For each it
shows which one is selected, who selected it, and whether the files on disk
still match it. The last of these is reported as `drifted`.

**`vpr reference`** manages a series' golden references (ADR-0037). Pi can
only propose one (`pva_propose_reference`, which freezes the episode's spec,
timeline and render in `reviews/references/<id>/`); the operator approves it,
signed with the operator key, and can later withdraw it. `verify` exits 0 only
for a trusted reference.

```bash
node studio/runtime/dist/src/cli.js reference approve my-channel/my-series/ep001 ep001-v1 \
  --note "the series' standard" --library "$PWD/library"
node studio/runtime/dist/src/cli.js reference verify my-channel/my-series my-template ep001-v1 --library "$PWD/library"
node studio/runtime/dist/src/cli.js reference list my-channel/my-series --library "$PWD/library" --json
node studio/runtime/dist/src/cli.js reference withdraw my-channel/my-series my-template ep001-v1 \
  --reason "the recital was re-recorded" --library "$PWD/library"
```

**`vpr pairing`** is about the models a person's approvals have proven in a pipeline's
stage (ADR-0102). `list` says those of this library. `ship` is a maintainer's: in a
checkout of the code, it adds one to `studio/pipelines/model-pairings.json`, the list
Sergio ships, when its pipeline, its stage and its model are Sergio's own.

```bash
node studio/runtime/dist/src/cli.js pairing list --library "$PWD/library"
node studio/runtime/dist/src/cli.js pairing ship 0123456789abcdef --library "$PWD/library" --dry-run
```

**`vpr sheet`** records the operator's review of an episode's layout sheet
(avg-3th.2). A spec-driven episode renders only when its current sheet was
approved: making the sheet again clears the review, and an edit that changes
what the sheet would show makes it stale. `approve` and `reject` sign with the
operator key exactly the sheet on disk (`artifacts/layout-sheet/review.json`);
a rejection needs a note. `status` exits 0 only for an approval. Pi only makes
and reads the sheet. The web studio does the same from an episode's
**Storyboard** tab (avg-goz): the stills, their state, and Approve / Reject
when the browser holds the operator key; its **Narration** tab plays the
registered takes, their words lit as they are said.

```bash
node studio/runtime/dist/src/cli.js sheet approve my-channel/my-series/ep001 --library "$PWD/library"
node studio/runtime/dist/src/cli.js sheet reject my-channel/my-series/ep001 \
  --note "the verse bar covers the hand at 0:12" --library "$PWD/library"
node studio/runtime/dist/src/cli.js sheet status my-channel/my-series/ep001 --library "$PWD/library"
```

**`vpr theme seal`** and **`vpr template release`** change a channel's look
(ADR-0040, avg-dcf.6.10). `theme seal` writes each file a theme release names,
with its hash, into its `theme.json`, and prints the hash a template release
pins; it refuses a release already sealed or already pinned. `template release`
copies a template release to a new version, pinned to a sealed theme with
`--theme`, or naming another compiler or validator version with `--compiler` /
`--validator` (a new layout is a new compiler version and a new release).
Episodes then move onto it with Pi's `pva_upgrade_spec`.

```bash
node studio/runtime/dist/src/cli.js theme seal my-channel/my-theme/1.1.0 --library "$PWD/library"
node studio/runtime/dist/src/cli.js template release my-channel/my-series my-template 1.1.0 \
  --from 1.0.0 --theme my-theme@1.1.0 --library "$PWD/library"
```

**`vpr template seal`** and **`vpr template verify`** handle a series
release's own code (ADR-0041). A release may hold its compiler and validator
as source, `compiler/index.ts` and `validator/index.ts`, exporting `compiler`
and `validator`.
- **`template seal`** builds each into one self-contained file
  (`compiler/compiler.cjs`), names it with its hash in `series-template.json`,
  and rehashes the release's files. Episodes on that release then compile with
  it, not with the application's registered compiler. It refuses a release an
  episode pins: make a new one with `template release --from`, change its code,
  seal it.
- **`template verify`** checks:
  - that the bundles are the sealed ones;
  - that the source still builds to them (a warning only: the studio code it
    inlines may have changed since, and the sealed bundle is what runs);
  - that each `fixtures/<name>/input.json` compiles, and passes the
    validator, to its `expected-timeline.json`.

  `--update` writes the goldens; once an episode pins the release, only the
  goldens it lacks, never rewriting one. `--dry-run` writes nothing.
- **`template fixture`** keeps a real episode's compile input (spec, takes,
  timings, assets, named relative to the episode) as
  `fixtures/<name>/input.json` of its release, or of another release of the
  same template with `--to <version>`; `verify --update` then writes its
  golden.

```bash
node studio/runtime/dist/src/cli.js template seal my-channel/my-series my-template 1.1.0 --library "$PWD/library"
node studio/runtime/dist/src/cli.js template verify my-channel/my-series my-template 1.1.0 --library "$PWD/library"
node studio/runtime/dist/src/cli.js template fixture my-channel/my-series/ep001 ep001 --library "$PWD/library"
```

**Writing a new series** is Pi's `author-series` skill. It decides first
whether the product is a spec-driven series at all, then writes, seals and
verifies everything the series needs in its channel's library, ending with a
series-local skill for its episodes.

**`vpr kit seal`** and **`vpr kit verify`** handle a kit a channel or a
series carries (ADR-0042). The kit lives in `library/<channel>/kits/<name>/<version>/`
(or the series' own `kits/`). Its source is `kit/index.tsx`, exporting
`kit`, the same shape as the composer's kits.
- **`kit seal`** builds `kit.cjs`, with React, Remotion and zod left to the
  studio, and writes `kit.json`.
- **A series release draws with the kit** once its `series-template.json`
  lists it, as `"kits": [{"name": "…", "version": "…", "level": "channel"}]`,
  and `template seal` fills in the hash.
- **`kit verify`** checks the bundle, warns if the source no longer builds to
  it, and checks the examples' props.

```bash
node studio/runtime/dist/src/cli.js kit seal my-channel my-card 1.0.0 --library "$PWD/library"
node studio/runtime/dist/src/cli.js kit verify my-channel/my-series my-hall 1.0.0 --library "$PWD/library"
```

**The toolbox** (ADR-0043) is what library code imports and never copies:
- a compiler or validator imports `@studio/series/toolbox/1.0.0`. It holds
  `frames`, `round3`, `tokens`, `normalizeWord`, `noise`, `lanes`,
  `findWord`, `kitsOf` and more; `template seal` inlines it;
- a kit imports the composer's libraries by version,
  `@av/remotion-composer/kits/lib/fonts/1.1.0`, `…/stage-math/1.0.0` and the
  rest; `kit seal` leaves them to the studio, so the fonts load once.

**A channel is its own git repository** (ADR-0045). `vpr channel init` sets
it up: its text in git, its heavy media out, each named by hash and size in
`media.lock.jsonl`, one line a file. After a `git pull`, `vpr channel media
--check` lists the media this machine lacks or holds in another version
(`--verify` rehashes every byte); after new media, `vpr channel media` updates
the list, to commit with the work. The list never forgets a file only because
this machine lacks it: `--prune` forgets the files deleted on purpose. An
optional [media remote](#channel-media-backup-and-restore) backs up and restores
the named bytes with `channel media push` and `channel media pull`.

`vpr channel init` runs git (2.31 or later) with your name and settings, but
runs nothing the channel's own repository names: no hook, no filter, no signing.
Your own filters (git-lfs, line endings) and your signing do not run in its one
commit either: each file is in it as it is on the disk. Sign or amend it yourself if
you want them. The first commit of a repository holds everything: what you have
staged, as you staged it, and every file git does not ignore. What stays on your
machine (below) is not in it: had you staged some, it is taken off the index, is on
the disk as it was, and the run says which. Heavy media you have
not staged stay out of it even where your own `.gitignore` does not name them, and
the run says which: they stay files git does not know, so a `git clean` of yours
would delete them. A later one holds only the files Sergio keeps there
(`.gitignore`, `.gitattributes`, `media.lock.jsonl`), and what you have staged stays
staged. Each run says which of those files the last commit lacks. A channel is
refused, before anything is written and with what to do, when its repository is not
all inside its own `.git` (a link, a file, commits, branches or objects kept
elsewhere, as after `git clone --shared` or `--reference`), when it holds
another repository outside `.cache` and `node_modules`, or when one of the files
Sergio keeps there is a link.

```bash
node studio/runtime/dist/src/cli.js channel init my-channel --commit --library "$PWD/library"
node studio/runtime/dist/src/cli.js channel media my-channel --check --library "$PWD/library"
```

**What a colleague gets, and what stays on each machine.** With `git pull` they
get the work: specs, settings, cuts, takes, reviews, decisions, and the history of
what changed. The heavy media come by the media lock. These stay where they were
made, and `vpr channel init` writes the rules for it in the channel's
`.gitignore`, after your own lines:
- **undo:** the earlier contents of files and of the cut. You see a colleague's
  change in the history, and cannot take it back from there;
- **your conversation with Sergio** in each unit;
- **work in progress:** locks, the keys of requests, what a tool is making, caches.

**A channel made before may have some of these in git.** `vpr channel media <channel>
--check` says so. Taking them out needs everyone, because git deletes
them from the disk of whoever pulls that change:
1. Run `vpr channel init <channel> --untrack-local`. It changes nothing: it lists the
   files and says this again.
2. Tell everyone who has the channel to run it in their own copy, with
   `--everyone-told`, **before they pull**. Each keeps all their files. Where two
   copies have a `.gitignore` of their own each, git stops at that file on the pull:
   keep the lines of both, with Sergio's block last.
3. Run it yourself with `--everyone-told`: it makes one commit. Then push, and pull
   from each other as always.

**On your own disk too:** from then on git does not look after these files. When you
check out a commit or a branch from before and come back, revert that commit, or merge
or pull a branch that changed one of them, git deletes them or puts old content over
them, without asking. What changed in them since is in no commit:
copy them out of the channel before you go back that far. The command refuses
while a rebase, a merge or the like is under way, and where no branch is checked out.

Whoever pulls first loses those files from their disk, undo among them. They are
still in the commits before it: `git restore --source=<commit> -- <file>` brings one back.
So is all that was shared before, your conversations with Sergio included, in every
copy of the channel: this takes nothing out of the history.

**A channel's sources** (ADR-0035) are material made once and pinned by the
episodes that use it: a poem's text, recital, timing and pictures, shared by a
short and a long. Each lives in `library/<channel>/sources/<name>/`.
- **Structure:** its structure is free. Its `README.md` says what it holds,
  how it was made and how to use it, with `status: draft` or `ready` in its
  frontmatter.
- **Making one:** Pi creates a source with `pva_create_source`, and makes its
  contents with the usual tools, passing `source: "<name>"` in place of
  `series` and `episode`. It follows the channel's procedure: a channel skill
  in `library/<channel>/skills/`, found after the series' skills and before
  the studio's.
- **Using one:** episodes pin it
  (`vpr pin add <channel>/<series>/<episode> <id> --source channel:<name> --used-by timeline`).
  Its takes, timings and pictures then reach the series' compiler like those
  of a pinned episode.
- **Context:** `pva_gather_context` names the README of the channel, the
  series and every pinned source.
- **Paid calls:** a source has no budget, so a paid call runs in an episode.

**Archive and stock media** (ADR-0046) come from public collections, free,
each with a licence anyone can verify: the Art Institute of Chicago, the Met,
the Cleveland Museum of Art, Wikimedia Commons, NASA, the Internet Archive,
Openverse, Rijksmuseum, Wellcome, iNaturalist, ccMixter, Iconify, Fluent/Noto/
OpenMoji emoji and LottieFiles, none of which needs a key; with a key, Pexels,
Pixabay, Unsplash, Coverr, Smithsonian, Jamendo, Mapillary and Freesound.
- **Finding and fetching.** Pi finds them with `pva_search_media` and fetches
  the original with `pva_fetch_media` (pass `rendition` to pick a listed
  provider rendition). The `find-archive-media` skill says how to choose.
  From the application, the archives there are come from `GET /api/archives`, and
  each result's small picture from the gateway, which keeps up to 256 MiB of them
  for a week in `~/.cache/sergio/archive-previews`
  ([ADR-0109](adr/0109-what-a-search-found-is-shown-by-the-engine.md)). A key added
  is used by the next search.
- **Reuse before re-fetching.** `pva_search_local_media` finds an asset already
  licensed in the channel; `pva_reuse_local_media` copies its bytes, record and
  evidence without calling a provider, and never copies the same SHA-256 twice.
- **Vectors, emoji and animation.** Provider SVG is rasterized to an inert PNG
  (never saved as active XML); LottieFiles is fetched as its MP4 rendition.
- **Derivatives.** `pva_derive_media` trims and optionally centre-crops a
  fetched video or sound into a new recorded asset; the original is untouched.
- **Mapillary.** `pva_mapillary` (needs `MAPILLARY_TOKEN`) queries coverage,
  a sequence, photos, history, map features and detections, and produces into
  an episode: a still, a hyperlapse along a sequence, a pan inside a 360°
  image, or a tiny planet. Every output carries the CC BY-SA 4.0 credit and,
  for derivatives, the share-alike obligation.
- **What a file brings.** It arrives in `assets/` with `<name>.source.json`
  (its provider, licence and credit) and the provider's response as evidence
  in `artifacts/provenance/`. `ATTRIBUTIONS.md` is made from the records.
- **Freesound.** Its recorded effects and ambiences come in when
  `FREESOUND_API_KEY` is in Pi's environment. The key is free at
  freesound.org/apiv2/apply. The file is Freesound's high-quality preview,
  and its record says so.
- **Keys.** Besides Freesound: `PEXELS_API_KEY`, `PIXABAY_API_KEY`,
  `UNSPLASH_ACCESS_KEY`, `COVERR_KEY`, `SMITHSONIAN_KEY`, `JAMENDO_CLIENT_ID`,
  `MAPILLARY_TOKEN`. Platform licences (Pexels, Pixabay, Unsplash, Coverr,
  LottieFiles, icon sets) are opt-in, e.g. `provider:pexels`.
- **Policy.** A channel decides which licences it accepts in `settings.yaml`.
  The default is public domain, CC0, CC BY and CC BY-SA, with at least
  1600 px on an image's long side.
- **Checking.** `pva_check_provenance` checks that every file is still the one
  fetched. It also checks that each generated picture is still the one its
  `<sceneId>.provenance.json` describes; one changed by hand since is said, and
  stops no render.

```yaml
# library/<channel>/settings.yaml
archiveMedia:
  licences: [public-domain, CC0, CC-BY, CC-BY-SA]
  minImageLongSide: 1600
  minVideoHeight: 720
```

**`vpr select`** puts an earlier candidate back in place. The gateway offers
the same thing as `POST …/stages/:stage/select`, and `GET …/episodes/:episode/takes`
lists the candidates.

```bash
node studio/runtime/dist/src/cli.js takes my-channel/my-series/ep001 illustrations \
  --library "$PWD/library" --json
node studio/runtime/dist/src/cli.js select my-channel/my-series/ep001 illustrations 2 \
  --expect 3 --library "$PWD/library"
```

- **`--expect`** names the attempt you saw selected, or `none`. If someone else
  selected a different take in between, the command refuses instead of
  silently overwriting their choice.
- **The operator's selection is a lock.** It is signed with the operator key.
  From then on, a stage that runs again keeps its new result as a candidate and
  puts the operator's take back: neither an automatic run nor Pi replaces it.
  Only the operator can change it, by selecting another take.
- **A different take means downstream stages are out of date.** Selecting one
  marks the stages that depend on it stale. On a stage with a review gate it
  also records a new review request, because nobody has approved those bytes.
  A stage that runs again with other bytes does the same.
- **A stale stage holds the stages after it.** A stage that depends on a stale
  one cannot be claimed until the stale one has run again (or, when it has a
  review gate and was marked stale by a new take, been approved as it stands):
  the claim is `blocked` with `reasonCode: "stale-upstream"`, and the status
  says so of the held stage and lists under the stale one's `holds` what it
  holds. `pva_check_staleness` reads both from the status.
- **Candidates are never pruned.** An episode that runs a stage many times
  keeps every result.

### Channel media backup and restore

Version a `media.remote.json` in the channel repository, following the
[workspace contract](workspace.md#media-remote). It selects an S3-compatible
bucket/prefix and tiers; credentials stay in the environment or your AWS
profile. The runtime never creates buckets, deletes objects, changes the lock
while transferring, or grants an approval.

```bash
# After making media, update and commit the lock with the editorial changes.
vpr channel media my-channel --library "$PWD/library"

# Inspect selection and remote availability before paying for uploads.
vpr channel media push my-channel --dry-run --library "$PWD/library"
vpr channel media push my-channel --library "$PWD/library"

# On a collaborator's clone, fetch just one episode (and its locked link targets).
vpr channel media pull my-channel --episode my-series/ep001 --dry-run --library "$PWD/library"
vpr channel media pull my-channel --episode my-series/ep001 --library "$PWD/library"
vpr channel media my-channel --check --episode my-series/ep001 --verify --library "$PWD/library"
```

Use `node studio/runtime/dist/src/cli.js` instead of `vpr` if the CLI is not
on your PATH. Set `AWS_PROFILE` or the standard AWS credential environment
variables in the shell that runs it; do not commit them. Region comes from
`media.remote.json`. Only run transfers against a remote you trust: its endpoint
is a versioned configuration choice, not a server discovered by the application.

**Selection.** `--tier paid,approved` (or repeated `--tier`) overrides the
remote's `keep`; `--tier all` includes everything, including derived files and
long deliveries. `--episode` works on push, pull and check. It scopes paths to
that episode and, for remote operations, includes transitive locked symlink
targets. It does not discover references embedded in arbitrary specs, pins or
templates: pull broader scope when those name shared assets outside the episode.

Default `keep` excludes deliveries and explicitly classified derived media;
unknown files are `other` and included. Configure `rules` for your actual
receipt-backed loop/atlas/soundtrack directories to avoid uploading thousands
of rebuildable PNGs. These explicit labels do not confer approval or a licence.
Every report includes excluded counts and bytes by tier. Push deduplicates
object bytes; pull counts bytes restored to each local path.

**Safety and resuming.** Local changed files are never overwritten. A merged
lock naming multiple versions of one path is reported `ambiguous`, never
resolved automatically. Choose the intended bytes and deliberately refresh the
lock before retrying. Downloads are hash/size-checked before exclusive atomic
publication. The destination filesystem must support hard links. Symlinked
parent directories, escaping/cyclic links and targets absent from the lock are
refused. Fix the layout or lock rather than disabling these checks.

Workers are bounded (`--concurrency 4` by default, 1–16 allowed). Large uploads
use multipart. A remote that does not answer at all (refused, no route, no
connection within 10 s after three attempts) fails the whole run at once with
`is unreachable`: check the tunnel or the endpoint, then rerun. Interrupt with Ctrl-C and rerun: completed objects/files are
skipped, but an incomplete object starts again. SIGINT/SIGTERM trigger best-effort
cleanup; a hard kill may leave a private upload snapshot in the system temp
directory or a `.media-pull-*.tmp` beside its destination. These leftovers are
not locked media and may be removed once no transfer is running. Upload
snapshots need free temporary disk space up to the combined size of active
uploads, in addition to the originals. `--dry-run` reads local media and remote
HEAD metadata but creates no files and issues no GETs or PUTs.

**Checking.** With a remote configured, `--check` distinguishes `remote`
(restorable, but missing locally) from `missing` (not available remotely either).
A link is restorable from git when its target is available. Remote availability
still exits 2: it is not local readiness. Authentication/service failures are
reported as errors, not as missing objects. `--check --offline` makes no network
requests; without a configured remote, checks remain local automatically.
`--verify` bypasses the local size/mtime hash cache. Checks write nothing.

**Provider requirements.** The S3 endpoint must support conditional
`If-None-Match: *` writes on PUT and multipart completion; unsupported conditions
fail rather than silently allowing overwrites. Optional request checksums can
be disabled with `checksum: false` for compatible servers that lack them, but
local verification cannot. Test the chosen provider before relying on it as a
backup; the automated tests use a fake HTTP S3 server, not a certification of
R2, B2, Garage, SeaweedFS or MinIO.

Read-only users need object-read permission; writers additionally need object
write and multipart-abort permission. S3 may return 403 instead of 404 for
absent objects without bucket-list permission, so allow the required bucket
metadata access if you want missing objects distinguished from access failures.
No remote objects are listed or deleted by these commands. Configure bucket
lifecycle to abort abandoned multipart uploads; do not automatically expire
completed hash objects. Local lock `--prune` never deletes a remote object.

**Full fresh-clone acceptance.** The issue's stronger goal is *every locked
file matching*, not merely a successful selective backup. For that test:

```bash
# Source machine: include all media needed by the test, not only default tiers.
vpr channel media push my-channel --tier all --library "$PWD/library"

# After cloning the channel text into another library:
vpr channel media pull my-channel --episode my-series/ep001 --tier all --library "$PWD/library"
vpr channel media my-channel --check --episode my-series/ep001 --verify --library "$PWD/library"
```

Alternatively rebuild excluded derivatives/deliveries, then verify their hashes.
The test on a real channel and acceptance of its existing signed layout
sheet by `pva_compose_video` remain an operator-run production check. No transfer
creates an approval, and approval verification still requires the existing
shared operator HMAC key (ADR-0045). A render on another machine need not be
byte-identical. Do not claim a backup exists for a locked file missing both
locally and remotely: hashes cannot recreate lost paid generations.

### Budget

Paid calls are journal records (avg-91o). Before a paid tool calls a provider,
it **reserves** the call's estimated price. Afterwards it **settles** the
reservation with what the provider charged. If the call never reached the
provider, or the provider refused it, the tool **releases** the reservation
instead. The paid tools are the pictures and clips made through fal, avatar
speech, 3D models, rigs and motions, speech and alignment with ElevenLabs, a
location's 3D set, and work on a rented machine. The Codex image provider bills your
ChatGPT plan, not money, so it reserves nothing.

**Ask the price first.** `pva_estimate_cost` takes a tool's name and the
parameters you would give it, and answers what the ledger would reserve, that
it costs nothing (it runs here, or your plan covers it), that the cost is not
known and why, or that the tool would refuse the call and why. The amount comes from the same place as the tool's own
reservation, and asking reserves nothing, spends nothing and calls no provider:

```bash
npm run studio:tool -- pva_estimate_cost '{"tool":"pva_generate_minimax_h3_video","params":{"durationSeconds":8,"resolution":"768P"}}'
```

It is an estimate: the prices are the ones the studio keeps for each model,
not a quote from the provider. A fal model's price is a rule in its profile,
with the day it was read, and where something about it is not verified the
answer says so ([ADR-0089](adr/0089-a-fal-price-is-a-rule-in-the-models-profile.md)).

**A budget set before that change lets fewer pictures through.** The studio
counted a FLUX dev picture at $0.005 and a Nano Banana Pro one at $0.003, far
below what fal charges: $0.025 a megapixel, and $0.15 a picture. A $1 budget
now draws 40 FLUX dev pictures at 16:9 (20 square ones: the size is rounded up
to whole megapixels) and 6 of Nano Banana Pro, where it let 200 and 333
through. Raise `limitMicros` if you meant the number of pictures and not the
money. What was already spent stays on the ledger at the old price, so check a
unit that drew many pictures against fal's dashboard.

The limit is the nearest `budget:` in `settings.yaml`, looked up in the
episode first, then the series, then the channel:

```yaml
budget:
  currency: USD
  limitMicros: 5000000   # $5.00
  warnAtMicros: 4000000  # optional
```

- **The check is atomic.** A reservation is checked and written under the
  episode's budget lock, so two sessions cannot both spend the last dollar.
  A call that would take committed spend (spent plus reserved) past the limit
  is refused before fal is called, and the refusal states the figures.
- **A paid stage stops when the budget is used up.** Once the budget is spent,
  a stage that declares a paid capability (`image.generate`, `image.edit`,
  `video.generate`) is reported `blocked` and refuses to start. Stages that
  spend nothing still run.
- **A budget is a person's to set**, at any level: the agent's credential may edit
  a `settings.yaml`, but not its `budget`
  ([ADR-0115](adr/0115-what-a-person-pays-is-set-by-nothing-the-agent-can-write.md)).
  Settings that cannot be read, or a budget with no whole `limitMicros`, stop
  every paid call until they are mended. The refusal's code is
  `BUDGET_UNREADABLE`, from a route, a stage and a tool alike, and it says whose
  file it is and which: it may be the series' or the channel's, above an episode
  whose own is fine. `BUDGET_UNAVAILABLE` is another thing, a ledger that
  another writer holds for a moment: ask again.
- **No `budget:` means no cap, not no record.** Every call is still recorded.
- **A model with no known price** is refused under a budget, because there is
  nothing to check it against; the refusal says why it is not known. Without a budget it is recorded as unpriced.
- **A call your subscription covers is recorded at no cost.** Pictures through
  `openai-codex` draw on your ChatGPT plan, which charges nothing per picture:
  each is on the ledger at $0, named `(subscription)`, and is never held to
  the budget. What the plan itself allows is the plan's limit, not Sergio's.
- **An open reservation counts.** A process that died mid-call may still have
  been billed. `vpr budget` lists what is open. Check the provider's dashboard,
  then release the call yourself:

```bash
node studio/runtime/dist/src/cli.js budget my-channel/my-series/ep001 --library "$PWD/library"
node studio/runtime/dist/src/cli.js budget my-channel/my-series/ep001 release rsv_01J… \
  --note "no charge on the fal dashboard" --library "$PWD/library"
```

Only the operator can release a reservation, because releasing frees budget.
The gateway's `POST …/budget/reservations/:id/release` has the same rule.

### A journal that is full

A unit's journal is read up to 64 MiB, and work stops some 4 MiB before that.
`vpr status` and the gateway's `GET …/status` say so from three quarters of it
on, in `journals`: the unit's own, and in a film that of the level it pays from. Set it aside
([ADR-0142](adr/0142-a-units-full-journal-is-set-aside-by-a-person.md)):

```bash
node studio/runtime/dist/src/cli.js journal my-channel/my-series/ep001 aside --dry-run --library "$PWD/library"
node studio/runtime/dist/src/cli.js journal my-channel/my-series/ep001 aside --library "$PWD/library"
```

It is the operator's alone. The old journal stays beside the new one, as
`journal/events-<when>.jsonl`, and the new one begins with what is still in
force: what was spent, who is at work, the takes in use and what was decided.

- **Ask with `--dry-run` first.** It names the takes that could be chosen no
  more. Choose the one you want before. Their files stay under
  `attempts/<stage>/<attempt>/`; «Libera spazio» shows their earlier copies as
  kept, and you delete by hand those you do not want.
- **In a channel shared by git**, take in what the others did, set the journal
  aside, and send it at once. Where two copies went on all the same and were
  merged, see [below](#a-journal-that-two-copies-were-merged-in).
- **A kept journal is yours to delete**, and nobody else's. It frees its own
  length, and lets «Libera spazio» free the copies of the older takes. What it
  alone said is then lost: the history before it, and how older assets were made.

**A line that cannot be read** is mended by hand: the refusal says its number.
Stop the gateway and every tool on the unit, and copy the file first. Put the line
right if you can tell what it said, or take that one line out. Each line is one JSON
object, and a `spend-` line is money: take none of those out.

### A journal that two copies were merged in

A journal that took the place of one set aside, and that git then merged with
another copy's, may say `JOURNAL_MERGED`: its lines no longer tell which work came
last, so the unit is held, and its journal is not set aside. Nothing is lost, both
copies' journals are whole in git, and what was spent is counted whole meanwhile.
The engine does not make one journal of the two yet. You keep one copy's, and add
what the other one spent, and what was paid since the merge.

**What it costs:** everything else the other copy did on that unit is not in force.
Its takes are made again, or put in place by hand from `attempts/`; an approval is
given again, and **so is a rejection**: before you go on, look at what was sent
back in the other copy.

Stop the gateway and every tool on the channel first. Then, in the channel's folder:

```sh
J=series/my-series/episodes/ep001/journal/events.jsonl
KEEP=HEAD^1 OTHER=HEAD^2   # the two copies, when the last commit is the merge
git show "$KEEP:./$J" > keep.jsonl
git show "$OTHER:./$J" > other.jsonl
cp "$J" now.jsonl          # as it is now: what was paid since the merge is in it alone
grep '"type":"approval-rejected"' other.jsonl                       # what was sent back there
awk 'FILENAME == ARGV[1] { had[$0]; next } /"type":"spend-/ && !($0 in had) { had[$0]; print }' keep.jsonl other.jsonl now.jsonl > spent.jsonl
cat keep.jsonl spent.jsonl > "$J" && rm keep.jsonl other.jsonl now.jsonl spent.jsonl
```

Keep the copy whose journal begins with `journal-set-aside`; where both do, the one
in which more was decided. After a rebase there is no merge: `git log` and
`git reflog` say which commits the two copies were. Leave none of the
`spend-` lines out, of the other copy or of the journal as it is now, or money
that was paid is not counted. Start the gateway again,
see that `vpr status` says the unit's stages, and send the change to the others.

**What the budget does not stop:** the ledger keeps Pi's *tools* honest. Pi's
environment holds `FAL_KEY`, so a `curl` from its shell reaches fal with no
reservation, and spend lines are not signed. This is the same same-user
boundary as the operator key (avg-qr4.8).

## Handing a creative stage to the agent

`Run stage` invokes an automatic adapter; it cannot write a brief or script.
For creative work, sign in as operator in the browser, select the stage, and
choose **Claim for agent**. This leases the stage without executing it. The
button is offered for runnable stages and stages blocked solely by the
attendance requirement; the gateway still checks dependencies, budget and
reviews. File-driven episodes do not use this action.

Give the returned `leaseId` and expiry to the agent, not your operator key.
The agent performs the work and calls `pva_complete_stage` with that exact
lease and its output paths. An expired lease needs a new operator claim.
Completing the work does not approve it: any human review gate still applies.
Signing in does not turn the agent's own requests into operator requests.

## The agent's mode

Sergio's tools sit beside whatever else your agent can do: its shell, its
editor, its own skills. You choose what the studio does about work done
outside its tools, per channel, series or film, in `settings.yaml`
([ADR-0073](adr/0073-the-operator-chooses-how-far-the-agent-is-held-to-the-tools.md)):

```yaml
# library/<channel>/settings.yaml, a series' settings.yaml, or a film's
agent:
  mode: free        # guarded (the default) | free
```

| | `guarded` | `free` |
|---|---|---|
| A film's cut changed outside the tools, nothing locked touched | recorded, accepted | recorded, accepted |
| The same, against a lock | the cut is held until you keep it or it is put back | recorded with what it touched, accepted |
| An episode's archive media no longer match their records | the render is refused | the render goes ahead and reports them |

- **Guarded** holds what a person decided: the studio stops and asks you.
- **Free** lets the agent use the studio's tools together with its own and
  write the studio's files directly; the studio records what it finds and
  refuses nothing for it.
- Either way the tools themselves behave the same (an operation on a locked
  clip is refused), and so do gates, approvals, the operator's take,
  staleness and the budget.
- A series' setting wins over its channel's. An episode's, a scene's or a
  shot's own `settings.yaml` cannot set the mode. Settings that cannot be read,
  or another word, are `guarded`.
- What `free` leaves as it is: what you are asked, and [what Sergio does not
  move](#what-sergio-does-not-move).
- This is not a sandbox: the agent runs as your user. Guarded mode makes
  outside work visible and stops the studio building on it. To contain an
  agent, use your harness's permissions.

### What Sergio does not move

An episode, a shot or a scene where work is under way, and where you are asked at
some stage or read its layout sheet, stays where it is until you move it
([ADR-0141](adr/0141-a-unit-under-way-that-asks-a-person-is-a-persons-to-move.md)).
Sergio neither moves, renames nor deletes it, nor a folder that holds it, nor its
own record (`episode.yaml`, `shot.yaml`, …), whether it is in its place or set
aside. So Sergio does not renumber, regroup or tidy such units by itself: it
says what it would change, and you do it. What is in them it works on as always,
and the order scenes and shots are cut in is in the film's own files, with no
folder renamed. Where nothing is under way, or nobody is asked, it moves them itself.

To do it yourself:

- **Delete one**: in the studio, signed in with [your key](#the-operator-key), among the
  files of its series, its scene or its channel. With no key the studio asks as the agent does, and is refused.
- **Move or rename one**: no button of the studio does it yet. With Sergio and every run
  stopped, rename the folder on the disk; or ask the gateway with
  [your key](#the-operator-key): `POST …/move` with `{ "from": …, "to": … }`, which the
  history then says.

## The operator key

A human decision only counts when it is signed, and only the **operator** can
sign one. The operator is not a role anyone assigns — it is whoever can read
the operator key file, so treat that file the way you would treat a password.

- The gateway generates it the first time it starts, alongside the bearer
  token: `studio/gateway/.operator-key`, mode `0600`. Both files are 0600 for
  the same reason — either one readable by another user makes them the
  operator, not you.
- `vpr` reads it. The browser studio asks you for it once — paste the
  contents of the file into the operator-key field beside the gateway token —
  and keeps it in that browser's local storage. It is never built into the
  web bundle or served by the dev server.
- **What is closed for Pi, and what is not.** The API path is closed: Pi
  holds only the gateway token, which the gateway resolves to the `agent`
  principal, so `pva_request_approval` — or any call Pi makes to `/approve` —
  can only *request* a review, never grant one (avg-qr4.3, and the harness
  review's approval P0). Pi's own shell is guarded against accidents: the
  gateway spawns Pi with `AVG_HEADLESS=1`, and `vpr` run with that set is an
  `agent` without even reading the key file, so `vpr approve` from Pi's bash
  tool records a request. A Pi you start yourself with `pi -e …` inherits
  your shell's environment instead; export `AVG_HEADLESS=1` there to get the
  same guard. What this does **not** stop is a same-user process that
  deliberately reads the key file, or unsets `AVG_HEADLESS` first — that is
  outside this issue's boundary and is avg-qr4.8's OS-isolation work.
- Without it, `vpr approve` still runs: the decision is recorded as a
  **request** rather than a grant, and the command exits non-zero — the same
  downgrade an unauthenticated gateway caller gets. `vpr reject` of a stage
  under human review is refused (`reasonCode: "operator"`), records nothing
  and exits non-zero (#210): a rejection is not a request to approve.
- **Another key:** `vpr person replace-key --library <path>` makes a new one and
  carries over what you decided with the one before, in every channel and film,
  and says how many decisions that was (ADR-0127); `--dry-run` says it and writes
  nothing. Start the gateway again and paste the new key into the studio. The key
  before stays beside the new one, as `.operator-key.replaced-<when>`. Asked
  again, it replaces nothing and carries over what the key before signed since;
  `--again` replaces it once more. What could not be read is said by its file and
  line: mend it and ask again. An empty `.operator-key.replaced-…` says nothing;
  move it away. With more than 10,000 decisions of yours in one channel nothing is
  changed. What is carried over is all that the key
  before shows: if somebody else had it, look at what was approved.
- **A key that was deleted, or replaced by another program:** the gateway starts,
  makes one where there is none, and says how many decisions do not count any
  more, in its log and by `GET /api/person`: each reads `does not verify`, and a
  stage approved waits again. If you still have the key before, `vpr person
  replace-key --old-key-file <file> --library <path>` carries them over.
  (`unsigned` is a different reason: it is what pre-v2 legacy records, written
  before approvals were signed, read under any key.)
- **Who you are:** `vpr person` says your public key, made from the operator key,
  and `vpr person name <name>` what you are called. An operator key you typed
  yourself gives none, nor does a gateway run by Bun before 1.4.5; the studio
  works as before without it.
- **The limit this does not close:** the key is a file, not a hardware
  secret. Anything running as your own user — a script, another agent, a
  compromised dependency — can read it and sign as you (avg-qr4.8 tracks
  hardening this further). It stops Pi from minting its own approvals; it
  does not stop your own account from doing so.

`AVG_OPERATOR_KEY_FILE` points the gateway and `vpr` at **one** key file,
which matters once either runs from somewhere other than its usual directory.
Without it:

- the gateway writes and reads `.operator-key` in **its own working
  directory** (so start it from `studio/gateway/`, or set the variable);
- `vpr` defaults to `studio/gateway/.operator-key`.

The gateway refuses to start when its token file or operator key file lies
inside the library root it serves: `/library/` serves a file to whoever holds
the token (or a signature made with it, ADR-0071), the agent included, so the
operator's key there would be one GET away from the agent.

Those two defaults only agree when the gateway is started from
`studio/gateway/`. If you start it elsewhere, set `AVG_OPERATOR_KEY_FILE` to
the same absolute path for every process that needs to be the operator.

## Environment

| Variable | Default | Effect |
|---|---|---|
| `AVG_LIBRARY_ROOT` | `./library` | Where channels and episodes live. Read from the environment only: a `.env` that names it is refused ([how to move it](#moving-a-setting-out-of-env)) |
| `AVG_CLAIM_TTL_MS` | 900000 (15 min) | How long a `vpr run` claim holds its lease. Read from the environment only, as the next |
| `AVG_AGENT_CLAIM_MAX_TTL_MS` | 28800000 (8 h) | The longest a claim the operator takes for the agent may last (gateway and `vpr`); such a claim lasts two hours unless it says, at least a minute. A value that is not a whole number of milliseconds between 60000 and 2147483647 (about 24.8 days) is said once, at the start, and the default used |
| `AVG_GATEWAY_URL` | `http://127.0.0.1:5198` | Gateway to stream events to. Read from the environment only: one in a `.env` is refused (ADR-0114) |
| `AVG_AGENT_UNIT` | unset (the gateway sets it for each Pi it starts) | The unit whose events alone, a person's reviews among them, the Pi package acts on, as `channel/series/episode`, `film/scene/shot` or `film/_/_`. Unset, as in a Pi you start yourself, it acts on every unit's |
| `AVG_GATEWAY_EVENTS` | unset (the gateway sets `off` for each Claude Code and Codex it starts) | `off`: Sergio's tools do not listen to the gateway's events, since the gateway wakes that agent itself |
| `AVG_GATEWAY_TOKEN` | `library/.gateway-token` | Gateway auth |
| `AVG_OPERATOR_KEY_FILE` | gateway: `.operator-key` in its cwd; `vpr`: `studio/gateway/.operator-key` | Which file makes a caller the operator — see "The operator key" above |
| `AVG_BUILTIN_PIPELINES` | `@studio/pipelines`' `pipelines/` | Where `vpr` finds the built-in pipelines |
| `AVG_HEADLESS` | unset (the gateway sets `1` for Pi) | Any value but empty or `0` makes `vpr` an agent without reading the operator key |
| `FAL_KEY` | — | Required for `image.generate` / `image.edit` |
| `WLT_API_KEY` | — | World Labs Atlas, for a film location's 3D set (`world.reconstruct`, `world.mesh`, `world.render`). See [A location's 3D set](#a-location-s-3d-set) |
| `WLT_API_BASE_URL` | `https://api.atlas.worldlabs.ai/api/v2` | Another Atlas API root, with its `/api/v2`. Read from the environment only: one in a `.env` is refused ([ADR-0114](adr/0114-a-credential-goes-only-to-a-host-the-engine-or-a-person-names.md)) |
| `RUNPOD_API_BASE_URL` | `https://api.runpod.io/v2` | Another base URL for RunPod's API. The RunPod key is sent to RunPod's own or to this one, whole, and to no other a machines file or a lease names. Read from the environment only: one a `.env` names is not followed (ADR-0114) |
| `FAL_BASE_URL` | `https://fal.run` | Another API root for fal. Read from the environment only, as the two above |
| `AVG_TTS_WORKER_URL` | local worker | Speech synthesis endpoint. Read from the environment only: a `.env` that names it is refused ([how to move it](#moving-a-setting-out-of-env)) |
| `AVG_MACHINES` | `library/.render/machines.json` | The machines file ([Your other machines](#your-other-machines)); a file named here must exist |
| `SERGIO_BROWSER_DIR` | the engine's folder; `~/.cache/sergio/browser` where that cannot be written | Where the Chrome videos are drawn with is kept and downloaded, by its whole path. The one in your cache is used only while the folder is yours alone (0700). A render, a layout sheet or a section that has none to draw with fails with `no-browser` and says what to do. Read from the environment only |
| `FFMPEG_PATH`, `FFPROBE_PATH` | `ffmpeg` and `ffprobe` on the PATH | The FFmpeg and the FFprobe the engine starts ([which FFmpeg](install.md#which-ffmpeg), with the older names). Read from the environment only |
| `STRUDEL_CHROME_PATH` | the engine's Chrome, else Playwright's or the machine's | The Chrome music is rendered with |
| `AVG_AGENT_BACKEND` | `pi` | Which agent the gateway runs per episode: `pi`, `claude` or `codex` |
| `AVG_CODEX_COMMAND` | the install folders, else PATH | The `codex` the gateway runs for a Codex session |
| `AVG_CODEX_HOME` | `CODEX_HOME`, else `~/.codex` | The Codex login and configuration those sessions use; the gateway writes nothing there, Codex keeps their threads there |
| `AVG_CLAUDE_MODEL` | Claude Code's default | Default model of the gateway's Claude sessions, when the studio chose none ([The agent's model and effort](#the-agent-s-model-and-effort)) |
| `AVG_CLAUDE_PERMISSION_MODE` | `dontAsk` | Permission mode of the gateway's Claude sessions |
| `AVG_CLAUDE_ALLOWED_TOOLS` | `mcp__pva,Skill,Read,Write,Edit,Glob,Grep,Bash,WebSearch,WebFetch` | Tools those sessions use without asking |
| `AVG_CLAUDE_CHANNEL` | unset (`bun run studio:claude` sets `1`) | The MCP server pushes review activity as channel events |
| `AVG_CLAUDE_STATE_DIR` | `.claude/pva` | Where the MCP server leaves status and inbox for Claude Code's hooks |
| `AVG_CODEX_TOKEN` | — | OpenAI Codex token for the image route outside Pi |

Secrets are environment-only (ADR-0030). Put them in your shell profile or an
untracked `.env`, never in a committed file. A `.env` in the folder you start in
may name [keys and a few settings](packages/start-environment.md) and nothing
else; an address, a folder or a program goes in the environment. The tools read
each of them from there, whichever runtime runs them, and the environment comes
first. A name is written as it is there: in other letters (`fal_key`) nothing takes it, and `sergio init`, `doctor` and `pva_config` say so. `OPENAI_API_KEY` and `ANTHROPIC_API_KEY` may be there too, and nothing of
Sergio's takes them: the harness reads its key from the environment. It is plain text:
no `$`, no backtick and no `\` anywhere in it, in a comment neither ("it costs $5"
counts), since programs do not read them alike. And it is a plain file of at most
64 KB, never a link: if yours is a link to a file kept elsewhere (dotfiles, a
secrets tool), copy the keys into a plain file, or set them in the environment.
With another name or one of those signs in it, or where it is no such file,
nothing is sent, to a provider or to the gateway, and no program is
run: the tools say the file, what is wrong and what to do. Those that read
only what is on this machine still answer. The gateway starts no agent in a folder
that holds a `bunfig.toml` or such a `.env`, nor Codex while the library does; and a tool
you run from the studio that has a process of its own is not started while the library
does. What `pi`, `claude` or `codex` started by hand
loads of the folder you start it in is yours to trust: look at it first.
The engine's own programs take no settings, no package and no browser from the
folder they start in: on bun, neither its `bunfig.toml` nor the one in your home.
A Codex block that an earlier `sergio init`, run by bun, wrote keeps its command until you
run `sergio init` again.
`sergio init <folder>` and `bun run doctor -- <folder>` warn of either file (without
a folder, `doctor` looks at `$SERGIO_STUDIO_DIR`, else `~/sergio-studio`). A
program compiled by bun 1.2.0 also looks for packages in the `node_modules` of
the folder it starts in and of those above; bun 1.4.5 does not.

### Moving a setting out of `.env`

The engine and its agents take such a setting from the environment they are
started with: `bin/sergio`, `claude`, `pi`, `codex` and the gateway each hand on
what the shell you start them from has. So the line goes in your shell's profile
(`~/.profile`, or `~/.zshrc` where your shell is zsh), and you write it there
yourself. For `AVG_TTS_WORKER_URL`, where your voice worker is on another machine:

1. Open the studio's `.env` and read the line. An agent can write that file: if the
   value is not one you know, it is not yours, and you only delete it.
2. Delete the line.
3. In your profile, write the address you know, in single quotes, which keep the
   shell from reading anything in it:

   ```bash
   export AVG_TTS_WORKER_URL='http://voice.example:5197'
   ```

Then open a new shell and start again. It is the same for any other name, and for
a key that has a `$`, a backtick or a `\` in it.

## If something is wrong

**The studio says `Failed to fetch`, and the gateway exits with
`ERR_MODULE_NOT_FOUND … @studio/…`** — usually right after switching branches.
The branch added or changed a workspace, and `node_modules` has neither its link
nor its `dist/`. Run `bun install` at the repository root: it links every
workspace and its postinstall builds the ones imported from `dist/`. Then
restart the gateway. The studio's error is only the symptom; the gateway's own
output names the missing package.

**`No packages installed` from `pi list`** — expected unless you ran
`pi install ./studio/agent`. The `-e` flag works without installing.

**Gateway: `Library root ... does not exist`** — `libraryRoots` in
`studio/gateway/config.json` resolves relative to the gateway directory, so the
repository root is `../../library`.

**`vpr exited with code 1`** — run it by hand with `--library` to see the real
error. Pass the flag rather than relying on `AVG_LIBRARY_ROOT`: the fallback
exists, but a command that journals into a library you did not mean is worse
than one that refuses.

**A Bash call of the agent prints nothing until it times out** — under Claude
Code it ran with your shell's aliases, and an `ls` that is really another
program (`eza`) can wait for input that never comes. `bun run doctor` names such
an alias of `ls` or `cat` in bash or zsh. To read them it starts your shell once, as
Claude Code does, so whatever your start file does is done once more: it says so
as it does it, gives the shell your environment and nothing else, shows nothing
the shell prints, and gives it up after five seconds. `bun run doctor --no-shell`
starts none and reads the start files as text, which misses an alias set by a
framework or another file. Set it only in a terminal
(`[ -t 0 ] && alias ls=…`), then start the agent again.

**A capability fails mid-session** — check `bun run doctor`. The agent is
designed to fail rather than substitute a provider, so an unmet requirement
surfaces as an error, not a quietly worse video.

**`gateway:unauthorized … Gateway rejected the token (4001)`** — the agent and
the gateway disagree about the token. Almost always a gateway from an older
checkout still holding port 5198 with its own token:

```bash
lsof -ti:5198 | xargs -r ps -o pid=,command=   # see who owns the port
lsof -ti:5198 | xargs -r kill                  # stop it
```

Then start the gateway from this repository. It writes
`studio/gateway/.gateway-token`, which is the first place the agent looks. To
be explicit:

```bash
export AVG_GATEWAY_TOKEN="$(cat studio/gateway/.gateway-token)"
```

The agent no longer retries after a 4001 — a rejected token will not fix itself
— and it keeps working without the event stream, so this is a degraded mode
rather than a stopped one.
