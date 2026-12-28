---
name: character-forms
version: "0.1.0"
description: Give a character a form — choose the medium that suits the job (rigged 3D, cut-out puppet, sprites, code-drawn vector, reference pictures, a photograph, a dot, a sound, a voice alone), make it with the right tools, say what it can do, check it, and record it as a release that productions pin
inputs:
  - name: owner
    type: string
    description: The channel or the film the character belongs to
  - name: id
    type: string
    description: The character's id
outputs:
  - characters/<id>/forms/<form>/<release>/:
      kind: directory
      description: The form's files as released, recorded in character.yaml with the hash of their tree
capabilities:
  - llm
---

# Character forms

A *form* is one way a character appears. A character can have several — a
puppet for the sketches, a pixel figure for the explainers, a voice alone for
the radio cut — and a production says which it wears (`pva_cast`).

The character exists first (`character-development`). Read its three
documents before you make anything: a form that contradicts `character.md` is
wrong however good it looks.

## Choose the medium for the job, not the other way round

| Medium | It is | Good for | Costs |
|---|---|---|---|
| `voice` | a voice and nothing to look at | narrators, guides, anyone heard and not seen | nothing to draw |
| `sound` | a sound that is the character | a presence, a running gag, an object that reacts | a second of audio |
| `graphic` | a shape and how it behaves: a dot, a cursor, a line | abstract explainers, a pointer with moods | code |
| `vector` | a drawing made by code, with poses and palettes | a recurring host that must be the same in every frame | a component to write once |
| `sprites` | drawn poses on a sheet, played as actions | comic gestures, pixel figures, reactions over footage | one sheet per set of gestures |
| `puppet-2d` | a flat figure cut into parts and rigged | sketches with dialogue, repeatable acting | a rig to build once |
| `rig-3d` | a 3D model with a skeleton | movement in space, camera freedom, many actions | a model, a rig and motion |
| `model-3d` | a 3D model with no skeleton | objects, props that matter, statues | a model |
| `images` | reference pictures for a generator | generated shots that must keep a face | drifts: check every shot |
| `photo` | a photograph, still or made to speak | a real presenter | needs `likeness` |
| `other` | anything else | say what in `mediumNote` | |

Take the **cheapest medium that can do what the scripts ask**. A voice and a
dot have carried whole series. A rig is worth its cost only when the
character must move in ways you cannot list in advance.

Two questions decide it:

1. *Must it be exactly the same in every episode?* Then it is drawn or built
   once (`vector`, `sprites`, `puppet-2d`, `rig-3d`), not generated per shot.
   A generated character is a new guess each time.
2. *Can you list what it does?* If yes — twelve gestures, five expressions —
   draw those (`sprites`, `vector`). If no, it needs a rig.

## Say what it can do

`pva_update_character { owner, id, form: { id, medium, title, description,
can: { actions, expressions, mouths, views } } }`

`can` is the contract between writing and animation. List **only what is in
the files**, by the names a script will use:

- `actions`: `idle`, `walk`, `wave`, `type`, `facepalm`;
- `expressions`: `neutral`, `puzzled`, `proud`;
- `mouths`: the mouth shapes it has for speech; leave it out if it has none;
- `views`: `front`, `three-quarter`, `side`.

A script that asks for an action not listed is caught before anything is
animated (`pva_cast { asks }`). So do not list what you hope to add: add it,
release it, then list it.

## Make it — by medium

**A voice.** `pva_voices` for the registry; `pva_synthesize_speech` to hear
the profile on the character's own lines. Set it on the character with
`voiceProfile`. A clone of a real voice is a likeness: the character needs
`likeness`.

**A sound.** `pva_synthesize_nonverbal_audio` or `pva_synthesize_sound` for a
motif; keep it short and in one key, so it sits under speech. Release the
audio file; `voice.motif` can name it.

**A graphic.** It is a kit's props or a few lines of composition code: what
the dot is, and how it shows each state (`blink`, `hesitate`, `dart`). Release
the file that defines it, and list the states as `actions`.

**A vector figure.** A component drawn by code: variants, palettes,
expressions and poses as inputs, nothing random inside. Rigged SVG can be
rendered with `pva_render_vector_animation`. Release the component with a
picture of every pose and expression side by side (a *sheet*), and look at it.
It is the channel's own kit, never the application's. To speak, it takes a
face as its `face` prop, `{fps, from, frames}`: the `FaceTimeline` of
`pva_face_timeline`, sampled one frame per video frame by `kitFace` of
`@av/face`. `kitFace` runs in Node, never in the kit: `@av/face` reads files,
and a kit is drawn in a browser. Nothing makes those frames for a timeline
yet (a sealed series compiler cannot import `@av/face` either), so a vector
figure cannot speak with a face timeline yet: say so before the person plans
one that does.

**Sprites.**
1. Generate or draw one **pose sheet** on a plain ground: every pose of every
   gesture, same size, feet on the same line (`pva_generate_image`, with the
   character's identity in the prompt and a first approved pose as
   reference).
2. Cut it into poses on a common canvas, feet aligned.
3. Write the actions: for each, which poses, in which order, held for how
   many frames, and whether it loops. That manifest is the entry file.
4. Render every action once and watch it. A pose that changes the
   character's proportions is dropped, not kept "for variety".

**A cut-out puppet.** Part sheets (head, torso, limbs, mouths) generated or
drawn, then cut, pivoted and weighted in Blender by script
(`pva_blender_create_scene`, the `blender-scene` skill). The master file is
never saved over: an episode appends the rig and animates a copy.

**A 3D rig.** Seven steps, each checked before the next is paid for:
1. **A picture.** One approved image of the character, plain ground, the view
   the model will be built from. This is where identity is decided.
   - **Draw it to be rigged.** Arms held away from the body with ground
     showing between each arm and the torso, legs apart with ground showing
     between them, nothing worn across two limbs. A model is one skin: where
     a sleeve rests on a coat they are joined, and no rig separates them —
     raise the arm and the coat comes with it, lift the leg and the hem
     does. A long coat, a cape, a skirt to the ground are the hard cases;
     decide here whether the character needs them. The same figure drawn
     both ways and rigged by the same engine: in a long coat with its arms
     at its sides, raising the arms tore 800 edges of the surface; in a
     short jacket and an A-pose, three.
   - **Ask for a tall picture.** A standing figure on a square canvas loses
     its cap and its boots: `outputWidth: 1024, outputHeight: 1536`.
   - **Draw it to have a face**, when it will speak. By default the picture
     the model is made from is the approved one with its face left off —
     skin where the eyes, brows and mouth go — and the face is drawn on the
     head afterwards (`pva_make_face`), placed by `landmarks` read off the
     approved picture. A model made from a painted face carries it sculpted
     (bumps for eyes, a groove for a mouth) and painted into its normal map:
     the drawn face covers it, but a groove shows in a close-up. The
     operator may want the face painted on the model all the same: then
     make it so. A character that is not a person — a lamp, a fish — says
     in its `character.md` whether it speaks and with what ("it does not
     speak", "it speaks without a mouth") and where its front is.
2. **A model** from that picture: `pva_generate_model { channel, series,
   episode, modelId, imagePath, texture }`. It is paid per model and goes
   through the episode's budget, so approve the picture first. It answers
   in a minute or two with what the model holds — triangles, materials,
   textures, its size — and a preview render: look at the preview and open
   the model from every side before going on.
   - **Say how heavy.** Left to itself the model comes back with more than a
     million triangles and forty megabytes: fine for a still, useless for a
     rig. For a figure that will be rigged or animated ask for
     `quad: true, faceLimit: 20000`: the same figure at a fiftieth of the
     weight, as an FBX with its textures inside. Rig the FBX as it is, with
     `faces: "+x"`: `pva_rig_model` writes it again as a GLB in Blender, on
     this machine, before it turns it.
   - **Do not place it by hand.** It is one unit tall with its origin at its
     middle, and it faces +x where glTF puts the front at +z. Releasing it
     (step 5) stands it once, in the file: no scene lifts, turns or sizes it
     again.
   - `alignToImage` only straightens it by a degree or two; it does not turn
     it to the front.
   Building a creature from primitives by code gives a blocky body and a
   wrong face; image-to-3D gives the look in a minute and no skeleton. A
   model with no skeleton is already a form (`model-3d`): release it as one
   if the character only has to be placed, turned and lit.
3. **A skeleton and weights**: `pva_rig_model { channel, series, episode,
   rigId, modelPath, engine, skeleton, faces }`. Paid per rig, on the
   episode's budget.
   - **Choose the engine by the body.** `hyper3d` rigs a human, a quadruped,
     a bird, a dragon, a kaiju, or — `skeleton: "custom"` with
     `skeletonDescription` — a body you describe in words; it takes a GLB or
     an FBX, and a picture of the character (`imagePath`) helps it choose.
     `meshy` rigs humanoids with clear limbs only (an FBX is sent to it as a
     GLB, written again in Blender), on a skeleton
     animation tools already know (`mixamo`, `blender_rigify_basic_human`,
     …), and adds a walk and a run to every rig.
   - **What each gives back**, on two figures of 17,000 vertices, each
     through both: `hyper3d` answers in twenty seconds with 52 joints,
     fingers among them, up to ten bones a vertex, and leaves the model
     where it was (its origin at its middle). `meshy` answers in fifty with
     24 joints, four bones a vertex, the feet on y 0, an FBX beside the GLB,
     a walk and a run. Every one of those rigs passed the exam.
   - **Textures come through.** A textured model was rigged by both: the
     three texture files came back byte for byte, and the material with
     them. Rig the model you mean to show.
   - **A call can stall.** One rig did not come back in fifteen minutes and
     the same request, sent again, took thirty seconds. The ledger keeps the
     price of a call whose end it did not see; the error names the request,
     which may still finish.
   - **Leave Hyper3D's skinning at `core`**, which is what the tool asks for.
     The service's own default, `shell`, tore the surface ten times as often
     in the same poses on both figures: a seam under the chin when the head
     turned, the coat's hem carried off by the leg as a slab. With `core`,
     Hyper3D and Meshy were as clean as each other on the figure drawn for
     a rig; on the one in a long coat Hyper3D was far the cleaner, and
     Meshy pulled the coat up with the arms like wings.
   - **Send it facing +z.** Say which way the model faces with `faces`; a
     GLB is turned before it is sent. A model from `pva_generate_model`
     faces +x. Send the light model, not the million-triangle one.
   - **Read the exam.** The tool examines what comes back before it answers:
     vertices no bone moves, bones outside the body, a body that stands on
     nothing, a left with no right, clips that move nothing. A rig that
     fails is kept on disk and must not be released. It also says where the
     body stands (on y 0, or with its origin elsewhere) and whether vertices
     follow more than four bones: Blender reads them all, a renderer that
     reads four drops the rest.
   - **Pose it and look**: `pva_rig_sheet { channel, series, episode,
     rigPath }`, local and free. The exam reads the rest pose: it can say a
     rig is broken, never that it is good, and a rig that is right at rest
     and wrong the moment it moves is the usual failure. The sheet puts a
     two-legged body in seven poses — arms up, arms down, reach, step, wide,
     head turn, bow — each from the front, three-quarter and the side, and
     plays the clips that came with the rig over six moments. For any other
     body it swings each of the largest limbs; give `poses` of your own to
     see more, as turns of named bones about the body's axes (`front`, `up`,
     `side`), never about a bone's own: two rigs' bones point different
     ways, and the same numbers would give two different poses.
   - **Read the sheet, then the numbers.** For each pose the tool says how
     much of the surface was strained and how many edges were torn, and
     marks the poses that went further than a sound rig does (ten hand-made
     two-legged rigs stay under 1% strained and tear almost nothing). For a
     two-legged body it also finds a part that goes into another it is not
     joined to — a hand into the head, the body or the other hand, a leg
     through the other — in each pose and through each clip, with when.
     Under 5% of the body's height that is a brush, said and not marked;
     above it, a hand is in a face. The numbers say where to look and let
     two attempts be compared pose for pose; they do not see a face that no
     longer looks like the character. Look at the shoulders, the hips, the
     neck and whatever the character wears.
   - **Automatic rigging is good and not reliable.** Make more than one
     attempt — the other engine, another skeleton — and keep one by what the
     sheet shows, not by which came first. When every attempt fails in the
     same place, the fault is in the model or the picture: go back a step.
   - A rig is a `rig-3d` form. The clips that came with it are its first
     `can.actions`; a form lists only what it has a clip or a pose for.
4. **Motion.** A rig moves as far as its clips go. Each clip is a file
   beside the rig, `<rig>.clip.<name>.glb`: the rig's own body with one
   motion in it. In rising order of cost:
   - **A stock clip, asked for with the rig.** `pva_stock_clips { category,
     search }` lists what Hyper3D has, free: a hundred and more for a human
     body (walks, runs, jumps, gestures, sports, reactions) and clips for
     dogs, birds, fish, hoofed animals, lizards, rodents and turtles, each
     with how long it lasts and whether it can be repeated. Name up to ten
     by id in `clips` on `pva_rig_model` (engine `hyper3d`): they arrive
     with the rig, filed under their names, at no price beyond the rig's.
     `meshy` adds a walk and a run to every rig and nothing by name.
   - **A clip carried from another skeleton**: `pva_retarget_clip { rigPath,
     sourcePath, name }`, local and free. The source is any `.glb` or `.fbx`
     of the episode that holds a skeleton and a motion: a clip one service
     made for another rig, a motion from a library. Bones are paired by the
     part they play, read from their names and from which side of the body
     they are on, and each turn is copied in the world from the rest pose —
     never joint by joint — so the two skeletons may name, point and size
     their bones differently and rest in different poses. Say `sourceFaces`
     when the source faces another way, `inPlace` for a walk the scene will
     move itself, `map` for bones the names did not pair.
   - **A motion from a sentence**: `pva_generate_motion { rigPath, name,
     prompt, seconds }`, $0.08 a motion on the episode's budget. A person's
     motion only. Say who does what, in order, in one English sentence:
     "A person waves hello with the right hand, then bows." What comes back
     is kept in `assets/motion/` and carried to the rig. It may not be all
     that was asked: of "waves, then bows" the wave came, and in the six
     moments of the sheet no bow could be seen. Ask again with another
     `seed`, or ask for one thing a clip.
   - **Play every clip before it is used**: `pva_rig_sheet` shows six moments
     of each from two sides, and says when a part of the body goes into
     another. A motion made for a person's proportions puts the hand of a
     character with a large head inside its face: the lamplighter's wave,
     made from a sentence, put his hand 9% of his height into his head for
     two and a half seconds. Feet that slide and a limb bent the wrong way
     are seen on the sheet and are not measured.
   - Only two-legged bodies are carried by name. The fingers and the face
     are not carried at all.
   - For anything stranger — a creature, a monster, a thing with wings — and
     no stock clip that fits, **film it instead of animating it**: render
     the model from a known camera on a plain ground, have a video model
     move *that picture*, and copy the video onto the skeleton frame by
     frame. This is not a tool of the studio; do it with what the machine
     has, and keep every intermediate file.

   What makes that last one work, learned the hard way:
   - **Know the camera.** The picture given to the video model is your own
     render, so every pixel's place on the body is known.
   - **One view cannot see depth.** A side view hides which leg is nearer; an
     arm reaching to camera is a guess. Put **two cameras in one picture**
     (front and side): generated separately the two videos never match, and
     with two a joint can only be in one place.
   - **Check the video before you use it.** Do both halves show the same
     move? Does the frame rate in the file match the motion in it? It is
     quicker to generate another than to repair one.
   - **Give the reader of joints an exam.** Make up a motion yourself, render
     it with the same cameras, and compare what the reader finds with what
     you know, bone by bone — before paying for a single generated video, and
     again after every change to the method.
   - **A match of outlines is not a match.** "84% of frames pass" hid mostly
     broken frames. Look at the frames: model under video, one above the
     other.

A form lists a clip as an action only when the clip has been played and
looked at.

**A face, for a character that speaks.** A face is drawn by code on the
head, not sculpted: eyes as beads, brows, a mouth that makes the shape of
each sound (the studio-9 mouths), feelings (neutral, happy, sad, angry,
surprised, asking), a look, a blink — the same face for every form, moved by
one face timeline (ADR-0059).
- `pva_make_face { channel, series, episode, rigPath | role }`: local, free.
  It finds the eyes, brows and mouth painted on the head (or places them by
  a toy's proportions on a head with nothing painted, and says so), keeps
  the face in `artifacts/face/<name>/` and renders its sheet: every mouth
  from the front and three quarters, every feeling, nine looks, four views,
  and the front picture with what was found marked.
- **Read the sheet.** The numbers say where to look: whether the face was
  found or placed, whether both brows were found, whether the skin's mask
  spills onto hair or clothes, how far the head can turn from the camera
  before its mouth is seen at less than half its size (`holdsTo`: keep a
  speaking face within it — the shot tools warn of a line said past it; a set
  of profile features is not made yet), how
  far the painted eyes stand out
  of the head. A face placed wrong is made again with `landmarks`: the eyes
  (and the mouth) as `[x, y]` shares of the front picture from its top left.
- **Release it with the rig.** `pva_release_model { …, modelPath, face }`
  for a rig of the episode, or `pva_release_model { channel, series,
  episode, character, face }` for a rig already released: a new release,
  copied from the one the face was made on, with the face. The form then
  lists its `mouths`, its feelings in `expressions`, and `gaze`.

5. **A release, in one step.** `pva_release_model { channel, series,
   episode, modelPath, character, height }` takes the rig — or a model with
   no skeleton — from the episode that made it and makes it the
   character's. Local, free, a fraction of a second.
   - **It stands the figure once, in its file**: facing +z, its feet on
     y 0, its middle over the origin, as tall as `height` says. One node
     above the scene's roots carries the turn, the size and the move; the
     body, its textures and its clips stay the bytes the services returned.
     A rig from `pva_rig_model` faces +z already. A model with no skeleton
     must be told which way it `faces`: look at its preview (those from
     `pva_generate_model` have faced +x).
   - **Give it its height**, in metres. A generated figure is one unit tall
     whatever it is: a child is 1.2, a grown person 1.7, a cat 0.3. Two
     characters in one picture are in proportion only if each was released
     at its own height.
   - **What it will not release.** A rig that failed its exam. A rig with no
     sheet, or one posed before its file last changed: run `pva_rig_sheet`
     and look at the sheet first. A sheet plays eight clips: play the
     others on another sheet of the same rig (`clips`), and the release
     takes what every sheet of it played. A clip no sheet of the rig played
     is left out and named; asked for in `clips`, it is refused. So is a
     clip whose skeleton is not the rig's: carry it with
     `pva_retarget_clip`.
   - **What lands** in `characters/<id>/forms/<form>/<release>/`:
     `rig.glb` (or `model.glb`), `clips/<name>.glb`, the sheets, the picture
     and the preview it was made from, the provenance of the model, the rig
     and each clip, and `form.json`, which says what every file was made
     from, hash by hash, and how the figure was stood.
   - **What goes on record.** The form is `rig-3d` (`model-3d` with no
     skeleton); its actions are the released clips by name, its views all
     four; the release names what made it, read from the provenance. Say
     the `licence`: whose it is, and whether it may be published.
   - **A change is another release.** The id is the next of `v1`, `v2`, …
     Another clip, a better rig: release again. Roles keep the release they
     pinned until they are cast again.
   - The character is found as a cast finds one: in the episode's series,
     then in its channel; another owner's as `owner/id`.
   - It warns of poses that pulled the surface on the sheet and releases
     all the same: whether the rig is good enough was decided by whoever
     looked.

   Then give it a role: `pva_cast { channel, series, role, character }`.

6. **A shot.** `pva_rig_shot { channel, series, episode, shotId, role,
   clip, camera, framing }` films the character playing one of its clips.
   A character with a face wears it, at rest and blinking; `says: <take>`
   makes it say an aligned take (the shot lasts as long, the take is kept
   beside the clip as `<shotId>.speech.wav`, and the tool says how the mouth
   followed the voice), `feels` and `looks` give it a feeling and a look. It is
   local, free, a couple of dozen seconds for a few seconds of film. It
   lands in `assets/video/<shotId>.mp4` with no sound, as generated clips
   do, and goes on a timeline or in a cut like any other. Like
   `pva_stage_shot` and `pva_rig_sheet`, it runs where the machines file's
   `prefer.blender` says (a stronger machine when there is one) and keeps the
   result as a local one, with `machine` in its provenance. Never run them on
   another machine by hand.
   - **Film a role.** `role` names a role of the series' cast (in a film, the
     scene's, then the film's; the answer says which): the release it pins is read back against its record and filmed as it was released,
     and the shot's provenance says who played it. `rigPath` in its place
     films a rig still in the episode: a test shot, before a release.
   - **Ask for the shot in a shot's words.** `camera`: front, three-quarter,
     side, back. `framing`: full (the whole body), medium (waist up), close
     (head and shoulders). Give the film's own `width`, `height` and `fps`;
     a tall frame is not let cut the shoulders.
   - **How long.** The clip once, or `loops` times, or `seconds`. A clip
     that travels jumps back when it repeats: loop one that plays on the
     spot, and let the edit move the picture.
   - **The camera follows the body** unless `follow` is false; then a walk
     crosses the frame and leaves it.
   - **What is behind.** `background` is one colour; `ground: false` takes
     the floor and its shadow away, for a character laid over something
     else in the edit.
   - **It is one character on an empty stage.** Two characters in one
     picture, or a character in a place, is the next step.
   - Look at what was filmed before it is used. A body that sinks into the
     floor and a walk that slides are seen, not measured; a hand that goes
     into the head is said on the clip's sheet before it is filmed.

7. **A scene.** `pva_stage_shot { channel, series, episode, shotId, set,
   players }` films several characters in one picture, on a set or on an
   empty stage. Local, free; it lands in `assets/video/` as a shot does.
   - **Who.** Each player is a `role` of the cast, or a `rigPath` still in
     the episode. Release each at its own `height` first: a child of 0.95
     beside a man of 1.7 is in proportion only then.
   - **What they say.** An act `says` an aligned take; `feels` and `looks`
     (the camera, a direction, or another player by name: the eyes go 25°,
     the head turns for the rest) hold from that act on. Each mouth is
     measured apart; the takes are laid on one `<shotId>.speech.wav` at the
     moments their acts begin. On a `.blend` set give `fps`.
   - **Where.** A stage is laid out as it is seen from the front: x to the
     right, y away from the audience, in metres. A place is a mark of the
     set by name, or `"x, y"`. `turn` is in degrees — 0 faces the audience,
     90 the right of the picture, -90 the left, 180 away — and `towards`
     names another player to face, wherever it goes.
   - **What each does**, one thing after another, in `does`: play a `clip`
     (once, `loops` times, for `seconds`); go `to` a place while a clip
     plays; turn; wait `seconds`. `loops: 0` on the last act goes on for as
     long as the shot. One clip gives way to the next over a quarter of a
     second, the short way round.
   - **Between clips it stands.** A two-legged body with nothing to play —
     before its first clip, between two, after its last — stands with its
     arms beside it, not in its rig's A- or T-pose: hung 75° below the
     horizontal, or less low where a hand would go into the body, and that
     is said. A skeleton whose names were not read as a biped's stays in
     its rest pose, and that is said too.
   - **A walk goes at its clip's pace.** The pace is read from the foot that
     carries the body, and the way takes as long as that says: the same
     walk measured 0.70 m/s on a figure one metre tall and 0.83 on the same
     figure at 1.2. Give `seconds` to a way only when the shot needs it
     sooner, and expect to be told the feet slide. A clip that carries the
     body by itself is kept on the way.
   - **A walk finds its way.** It goes straight when nothing stands there;
     otherwise round what does: a thing of the set from knee height up, and
     a player who goes nowhere in the shot. It steps onto what is no higher
     than 18% of its own height (a kerb, a stair) and keeps off the edge of
     a step when there is room beside. The act's line says what it went
     round and how long the way was. With no way round within four metres,
     or with someone standing where it is sent, the shot is refused and
     what stands there is named: send it by a place first, one act for
     each, or move the thing. A player that moves is in nobody's way: two
     that cross are still told they stood in one place.
   - **A hand on something: `reach`.** `reach: { with: "right hand", mark:
     "handle" }` in an act brings the middle of that hand to a mark of the
     set and keeps it there while the act lasts, over what the clip does;
     `object: "door"` goes for the nearest of a thing of the set, by its
     object's name; `player: "child", part: "right shoulder"` for a part of
     another player — a hand or a foot, a shoulder (on top of it), or the
     nearest of its head, body, an upper arm or a leg. It comes in 0.4 s
     and goes back in 0.4 s; `after` and `seconds` place it inside the act;
     the same reach in the next act stays on, so two walk hand in hand.
     Two hands that reach for each other meet between the two, at the
     height of a hanging elbow: a handshake. Feet reach too (`left foot`).
     One of `reach`, `take` and `put` in an act.
   - **A thing carried: `take` and `put`.** `take: { object: "can", with:
     "right hand" }` brings the hand to a thing of the set, which from then
     goes where the hand goes, through every act that follows, a walk
     among them. `put: { object: "can", at: "shelf" }` puts it down by its
     lowest point on a mark, or on the floor at `"x, y"`, and it stays. One
     player takes a thing from another's hand: the one who has it reaches
     for the other's hand, and the other takes it in an act that starts
     once that reach is on.
   - **An arm is as long as it is.** Nothing stretches: a hand stops as far
     short as the arm is short, and the line says how far, how far the
     thing was from the shoulder and how long the arm is (a toy-like figure
     1.2 m tall has an arm of 33 cm). Stand the player within reach — send
     it to a place in metres beside the thing — and film again. A hand
     that stays more than a twentieth of the body's height from a thing
     does not take it: the thing is left where it was, and that is said.
   - **The set** is a `.blend` of the episode, made as any Blender scene is
     (`blender-scene`): in metres, z up, its front towards -y, with no
     character in it. An object named `mark.<name>` is a place called
     `<name>`, and its own -y is the way a player stands on it. The set
     brings its world and its lights; with none, a sun is added and that is
     said. Its Python is never run.
   - **The camera** is the set's own (`setCamera: true`), moved as the set
     moves it; or one asked for in words: `view` front, three-quarter, side,
     back, seen from the audience's side; `framing` wide, full, medium,
     close; `on` the players it is about. It goes with them and keeps the
     framing asked for, so it comes nearer as two walk towards each other
     and draws back as they part. With `follow: false` it stays where it
     is and holds everywhere they go: a wide of the whole way.
   - **Read what it measured.** For each player, the share of the shot its
     chest was in the picture and the share something of the set was
     between it and the camera; pairs that came to stand in one place; a
     body moved faster or slower than its feet step; a part of a body that
     went into another of it, how many centimetres and when, marked from 5%
     of its height; its skin through a thing of the set (an arm through a
     post it passes, a body stood in a wall), the same way; for each reach,
     take and put, how far the middle of the hand stayed from where it was
     to be; and what was carried, by whom, from when, and where it was
     left. A reach that bends an arm through its own body shows among the
     parts gone into each other: move the player so the thing is before
     it, not behind. Then look at the film: fingers that do not close on
     what they hold, a hand in someone else's body, a look that misses the
     other's face, a light that flatters nobody are seen, not measured.
   - **What it does not do.** Hands do not close: a thing held lies against
     the middle of the hand, and the fingers stay as the clip has them. The
     body does not lean or step to reach, and the hand keeps its clip's
     turn at the wrist. Nothing is pushed, opened or thrown: a door that
     opens is moved by the set. A way is found once, before the shot: it
     does not avoid a player that moves. No face moves. For those, the
     scene is still built by hand in Blender.

A model is made in an episode, where the budget is, and lands in
`assets/models/`. `pva_release_model` (step 5) makes it the character's: do
not copy a model's files by hand.

**Reference pictures.** A front, a three-quarter and an expression sheet,
approved by a person, on a plain ground. Every generated shot is then checked
against them; the form's `can` lists the views the pictures cover and nothing
else.

**A photograph.** Needs `likeness` on the character. A photo made to speak is
a picture of a real person saying words: the permission must cover that use.

## Check it before you release it

- **Look at it**, all of it: a sheet with every pose, expression and view; a
  clip of every action. Compare with `character.md`, feature by feature.
- **Same character?** Proportions, palette and the recognising feature are
  the same in every pose. If a pose drifts, drop it.
- **Does it do what `can` says?** Play each listed action and expression by
  name. One that is missing is taken off the list.
- **Does it sit in a frame?** Feet on the ground, readable at the size the
  series shows it, mouth visible when it speaks.

## Release it

A 3D model or a rig is released by `pva_release_model`, which does all of
this. For any other medium, put the files in
`characters/<id>/forms/<form>/<release>/` — the entry file, what it needs,
the sheet and the proofs — then:

`pva_update_character { owner, id, release: { form, release: "v1", entry,
madeWith: [{ tool, provider?, model?, note? }], licence: { id,
redistributable, attribution? } } }`

- The folder is recorded with the hash of every file. **It is never edited
  again.** A fix is `v2`.
- `madeWith` says what made it: the model, the program, the hand. It is how
  the next release is made the same way.
- `licence` matters for anything you did not make: a free model's licence
  decides whether the channel may publish it. `redistributable: false` keeps
  it out of what is shared.
- A folder a channel already kept elsewhere in the character's own can be
  recorded where it is, with `path`.

`pva_characters { owner, id }` then reads every released file back and says
whether each is still what was recorded.

A production that cast the character keeps the release it pinned. To move it
to the new one, cast the role again (`pva_cast`).
