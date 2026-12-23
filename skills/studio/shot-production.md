---
name: shot-production
version: "0.1.0"
description: Make one shot of a film — plan it against the film's bible, make or bring in its takes (footage, stock, generated, animation, graphics, screen), look at each, and propose the one for the cut
inputs:
  - name: film
    type: string
    description: The film's slug
  - name: scene
    type: string
    description: The scene's slug
  - name: shot
    type: string
    description: The shot's slug; its shot.yaml is the plan's starting point
outputs:
  - artifacts/shot-plan.md:
      kind: text/markdown
      description: How the shot is made — source, what it must show, framing, length, references to match, and what would make a take wrong
  - assets/:
      kind: directory
      description: The shot's takes — assets/video/, assets/images/, assets/audio/ — each with its provenance
  - artifacts/shot-takes.json:
      kind: file
      description: The candidates looked at, what is right and wrong with each, and the one proposed for the cut
capabilities:
  - llm
---

# Make a Shot

A shot is the smallest thing a film is made of, and the only place picture
is *made*. Two stages on the shot's unit — to every tool but the film
tools, `channel: <film>, series: <scene>, episode: <shot>`:

- **plan** → `artifacts/shot-plan.md`
- **media** → takes under `assets/`, and `artifacts/shot-takes.json`

The shot's cut and render come after, with the `film-editing` skill.

## Plan

Read `shot.yaml`; the style the shot reads, if any (`pva_style { channel:
film, series: scene, episode: shot }` — its brief, written for this shot, and
where shots in it come from); the scene's `scene.yaml` and
`artifacts/scene-direction.md`; the film's `artifacts/bible.md` with the
`characters/` and `locations/` entries this shot names — and, when the
location has a 3D set (`pva_location_sets { film, location }`), what the
set holds; and the shots on
either side of it (`pva_film { film, scene }`) — a shot is judged by how it
cuts with its neighbours.

`pva_film { film, scene }` also gives the approach the shot is made under:
the film's (*Approach*) and what the scene says otherwise (*its own
approach*), the scene's read first, part by part and its sound field by
field. It is a preference, not a rule: make the shot from the
sources it names (`picture.mostly` first) and with the sound it names,
unless the shot cannot be made that way or the scene's direction already
said why not; hold the take to the person's `direction` notes. When the plan
departs from it, its **From** line says so and why. Nothing refuses the shot
for it, so the plan is the one place the departure is said.

`artifacts/shot-plan.md`:

```markdown
# 020-close-mara — Mara looks up

**Shows.** Mara, close, lit from above by the sodium lamp; she looks up from
her watch to the clock over the entrance. Her expression changes: puzzled,
not afraid.

**Frame.** Close, eye-level, static. 4 s in the cut; make 6 for handles.

**From.** generated — still with motion. Departs from the film's approach
(mostly footage): no take of her face reading the clock exists.

**Holds to.** characters/mara.md (grey parka, hair tied back, the watch on
her left wrist); locations/car-park.md at night, and the view of its set
from her side (locations/car-park/sets/a/views/east/000003.png); the light
of 010-wide.

**Cuts from / to.** From 010-wide (she is screen-left, walking right) to
030-insert-clock. Her eyeline must rise to screen-right.

**Wrong if.** Her face is not the face of the character sheet. The watch is
on the other wrist. Any lettering in frame. Daylight.
```

**Wrong if** is the part that matters: it is the list a take is checked
against, written before there is a take to be fond of.

Make the take longer than the shot holds — a second of handle at each end —
so the cut has room to trim and to dissolve.

## Media, by source

Check `pva_budget_status` before anything paid, and try the cheapest thing
that can be right first.

| `source` | how | cost |
| --- | --- | --- |
| `footage` | `pva_footage { film, scene, query }` finds what was shot for it by the log's words; `pva_find_by_meaning { channel: film, description }`, with the shot's description, finds by what the picture shows. The take stays in `footage/`; the cut names it as `project:footage/media/<file>`. | free |
| `stock` | The `find-archive-media` skill: `pva_search_local_media` or `pva_find_by_meaning` with `scope: "held"` (already licensed in this film?), then `pva_search_media` / `pva_fetch_media`. The licence and its evidence come with the file. | free |
| `generated` | A still: `pva_generate_image`, or `pva_generate_images` for several candidates in one call. Motion: ask first whether the unit chose a model for it (`pva_list_models { role, channel, series, episode }`, with `clip-from-first-frame`, `clip-between-frames` or `clip-from-prompt`) and call that model's tool; with none chosen, `pva_generate_wan_video` from a still (cheap; small movement, loops), `pva_generate_minimax_h3_video` (performance, dialogue, references), `pva_generate_flux3_max_video`. Load the prompting skill of the model you use. | paid |
| `animation` | The `blender-scene` skill (`pva_blender_create_scene`, `pva_blender_render`) or `pva_render_vector_animation`. Characters staged in a place: `pva_stage_shot`, in a `.blend` or in a location's 3D set (`locationSet`). A character with a face says its lines there: an act `says` the take, `feels` and `looks` as the scene's direction gives them; its sound comes back as `<shot>.speech.wav` (the `character-forms` skill). | free |
| `graphics` | `pva_render_graphics`: titles, lower thirds, diagrams, motion graphics. | free |
| `screen` | `pva_render_terminal` (the `vhs-terminal-recording` skill). | free |
| `mixed` | Several of these, each a take, composited as layers in the shot's cut. | — |

Rules that hold whatever the source:

- **Where it runs is the tools' business.** Heavy work goes to the operator's
  other machines only through the tools, which read the library's machines
  file (`pva_capability_status` shows it). Never ssh to a machine to render,
  run Blender or run a model by hand. The Blender tools (`pva_stage_shot`,
  `pva_rig_shot`, `pva_rig_sheet`, `pva_blender_render`) go to the machine
  `prefer.blender` names by themselves, and say where they ran; a machine that
  cannot is passed over, with the reason. When no place can do the job, tell
  the operator.

- **A generated prompt is assembled, not improvised**: what the shot shows
  (the plan), who is in it (the character entries, verbatim), where (the
  location entry), and the look (the bible). The same words every time is
  what makes shot 140 match shot 3.
- **A still says what made it.** `assets/images/<sceneId>.provenance.json`
  holds the prompt as sent, the model, the settings, the references and the
  cost. To correct a still, send the record's `again` under the same
  `sceneId`, with only what is wrong changed in its prompt; the record then
  describes the new one. A still with no record is older, or came from
  elsewhere.
- **Ask before a paid take.** `pva_estimate_cost` says what a call would
  reserve, for any tool and its parameters, and spends nothing.
- **Continuity comes from references.** When a model takes reference
  images, give it the character sheet and the previous shot's last frame
  (`pva_cut_frame` on that shot's cut writes one). A picture kept as
  `reference-only` (`pva_reference_pictures`) is refused as a frame to
  animate, a picture to edit or the source of a model. It may guide a still's
  style or subject, by its id in `referenceIds`, the scene's and the film's
  too: say in the prompt what you take
  from it, its light or its framing, not its people or its scene.
- **Still plus motion before video.** A still that is right, animated with
  a small move — by a video model, or by a `zoom` in the shot's cut — is
  cheaper and far more controllable than asking a video model for the
  whole shot. Ask for generated performance only when the shot is a
  performance.
- **Format.** The film's frame is in `film.yaml`. Generate at its aspect.
  A take of another shape is fitted in the cut (`fit: cover | contain`) and
  loses what is cropped.
- **Sound.** `sound: sync` — the take's own sound is the shot's.
  `silent` — mute it in the cut. `generated` — the picture is silent and
  the scene's sound stage makes what is heard.

## A shot in a location that has a set

When the shot's location has a 3D set (`locations/<name>/sets/<set>/`, made
in the bible stage — the `film-breakdown` skill says how, and when it is
worth making), the place is no longer described to a model: it is *taken
from the set*.

- **A reference from this shot's side.** If no existing view is from where
  this camera stands, render one: `pva_location_views { film, location,
  set, viewsId, path }` — an `orbit` or a `push` from a posed frame, or
  `cameras` placed where the shot's camera is. Paid per view; a few views,
  not a sweep. Name the still in the plan's **Holds to**, and give it to
  the generator as a reference image with the character sheet.
- **A plate.** `plate: true` joins a path's views into a clip: a moving
  background for a composite, or a previsualisation of a camera move to
  show the operator before the shot is generated for real. One view per
  frame, each paid: seconds × the film's frame rate, so price it first
  (`pva_location_sets`) and keep it short. A plate's views carry no depth
  and do not join the splat.
- **Staged in the place.** `pva_stage_shot { locationSet: { location, set
  }, setScale, players: [...] }` puts the cast's rigs in the set's mesh
  (`pva_location_mesh` makes it). A set has no marks: places are "x, y" in
  metres. `pva_location_mesh` and `pva_location_sets` say where its floor
  is and the floor its pictures were taken from, on the stage: that floor is
  open, so choose places there (0, 0 is its middle, often a table). The box
  the set fills also holds stray pieces where no camera looked closely,
  through doors and windows: it is not the room, and not a reason to scale.
  Its units are the reconstruction's: about metres, by estimate. Check them
  in a first shot against something whose size you know — a door is about
  2 m high, a table about 75 cm — and give `setScale` only when they are
  off. The stage lights it: match the bible's light in the cut, or build the
  light in a `.blend`.

**720p is the ceiling of everything a set gives.** A view is a reference;
a plate is a background to build on or a previs. Neither is the take of a
shot in a film whose frame is larger: the take is generated at the film's
frame and *held to* the view, or rendered in Blender at the film's frame in
the set's mesh. Put a set's still or plate in the cut only as a layer under
something, or when the plan says the shot is deliberately soft — and say so
in **Wrong if**.

What a set invents, it invents in every view the same way, which is the
point: but check each still against the location's entry before a shot is
held to it. A set does not get a refined pass, or a new one, because one
shot wants it: that is the bible's decision and the operator's.

## Look at every take

You cannot use what you have not looked at.

- A still: open it.
- A clip: `pva_inspect_media { film, scene, shot, path }` writes a stamped
  contact sheet under `artifacts/inspect/`. Open *that*. It also measures
  the take's size, rate, length and loudness — check them against the
  film's format.

Go down the plan's **Wrong if** list for each take, and write what you find.
A take that fails the list is not a candidate, however good it looks
otherwise. Two honest attempts that both fail mean the plan is asking for
something this source cannot give: change the approach — another model, a
still with motion, a different framing — and say so, rather than spending a
third time on the same prompt.

## The record

`artifacts/shot-takes.json`:

```json
{
  "takes": [
    { "path": "assets/video/take-01.mp4", "source": "generated", "seconds": 6.0,
      "right": "Face and parka match the sheet; eyeline rises to screen-right.",
      "wrong": "Watch is on the right wrist.", "usable": false },
    { "path": "assets/video/take-02.mp4", "source": "generated", "seconds": 6.0,
      "right": "Matches the sheet; watch correct; light matches 010-wide.",
      "wrong": "Slight shimmer in the hair in the last second: trim before 5.0 s.", "usable": true }
  ],
  "proposed": "assets/video/take-02.mp4",
  "in": 0.5,
  "seconds": 4,
  "spentUsd": 0.2
}
```

For footage, `path` is `project:footage/media/<file>`, with the `in` and
`seconds` of the part that is the take.

In `film-shot` and `film-shot-directed` the choice of take is a person's:
ask with `pva_request_approval`, naming the takes by path so they can be
opened, and saying which you propose and why. In `film-shot-auto` it is
yours: choose the proposed take and go on.

## Into the cut

Once the take is chosen, the shot's cut is one call:

`pva_assemble_cut { film, scene, shot, media: "<proposed>", in, seconds }`

and from there it is the `film-editing` skill: trim, grade to the bible,
render.
