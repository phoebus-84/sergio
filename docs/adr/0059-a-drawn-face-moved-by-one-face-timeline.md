# ADR-0059: A character's face is drawn, and one face timeline moves it in every form

## Status

Accepted; amended by [ADR-0061](0061-the-application-keeps-only-generic-kits) (the application ships no vector figure). Implemented in the same change, after a trial on two released rigs
on 2026-12-02 (frontal, three quarters and 60°: the mouth followed the voice
with a correlation of 0.55–0.57, every m b p shut, every silence shut). What
was implemented:
- `@av/face`: visemes from words aligned to a voice (Italian by rule, English
  from CMUdict, other languages from the voice's loudness), how open the
  mouth is, feelings, gaze and blinks over time, sampled into one frame of
  drawing parameters per video frame, and `measureSync`, how well a drawn
  mouth followed the voice;
- the `FaceTimeline` contract (`studio/contracts`), and `gaze` among what a
  form `can` do;
- in `@av/blender`: `makeFace`, a face found on a rig's head (or placed) and
  written as a layer, with its sheet; `rigShot` and `stageShot` drawing it,
  each frame rendered a second time flat to measure the mouth; the job kind
  `face-make` for a remote Blender;
- the tools `pva_face_timeline` and `pva_make_face`; `face` on
  `pva_release_model`; `says`, `feels`, `looks` and `face` on `pva_rig_shot`
  and `pva_stage_shot`, with `<shot>.speech.wav` and the sync said in words;
- the kit `interprete@1.2.0`, whose SVG figure drew a face's frames (retired
  from the application by [ADR-0061](0061-the-application-keeps-only-generic-kits):
  a vector figure is a channel's own kit, and takes `kitFace`'s frames as its `face`);
- the face in the skills `character-forms`, `shot-production`, `film-sound`
  and `film-breakdown`.

## Context

A rigged character (ADR-0052) could walk, reach, take and put, and could not
speak: its face was what the model generator had painted and sculpted, still.
A generated model has no facial bones and no blend shapes, and none can be
made for it automatically today: the research systems that rig a face from a
mesh (OmniFaceRig, RigAnyFace) have published no code, and the services that
rig a body rig only the body.

Characters are also drawn in other forms (an SVG figure, sprites, a cut-out
puppet), and each moved its mouth its own way, from the voice's loudness at
best. The same line should move the same face, whatever draws it.

## Decision

**A face is drawn, not sculpted.** Eyes as beads, brows as strokes and a
mouth that makes the shape of each sound are drawn by code on a layer
projected from the front of the head, mixed over the model's own colour.
Where the layer draws, the painted relief is faded out of the normal map and
a painted mouth's groove is flattened (a quadratic fitted to the skin around
it); the eyes keep their relief, and the layer's inks come from the colours
painted on the model, a little darker, so the character stays itself.

**One face timeline moves it.** From an aligned take (its words' timing,
ADR-0038, and its voice's energy), `@av/face` makes a `FaceTimeline`: the studio-9 mouths, timed by
rules (the mouth leads the voice by 40 ms; no mouth under 60 ms; m b p and
u w held two frames where their neighbours have room; a closing shut by the
instant of its sound; silences of 0.3 s at rest), how open each is from the
voice, feelings (neutral, happy, sad, angry, surprised, asking), a look and
blinks. Sampled at the shot's frame rate it is one `FaceFrame` per video
frame, which any form draws: Blender on a rig's head, the `interprete` kit
on its SVG figure. Whatever draws it can be measured against the voice the
same way.

**Defaults the operator can change** (taken on 2026-12-02):
- A new 3D character that will speak is generated from its approved picture
  with the face left off; the face lives on the layer. The operator may ask
  for another flow (a model from the painted face, kept as it is).
- No set of profile features: a speaking face stays within the angle its
  sheet says it holds to (50° on the rigs measured: past it the mouth is
  seen at less than half its size; the trial still read a line at 60°).
  The operator may have a second set made for the profile.
- A character that is not a person says in its `character.md` where its
  front is and whether it speaks, and with what.

**Not now**, each tracked: paid lip-sync for realistic close-ups (#147); a
geometric face, rigged from the mesh, when such a system publishes its code
(#148); the operator's own performance from a webcam (#149).

## Consequences

- A rigged character speaks in the shot tools at no cost, and the tool says
  how its mouth followed the voice and whether it was seen; its sound comes
  back beside the clip, as long as the shot.
- A face is released with the rig and pinned with it, so a cast keeps the
  face it was cast with.
- The face is a drawing on a round head: a strong three-quarter view holds,
  a profile does not. A realistic human close-up is not what this is for.
- The timeline is as good as the aligner's word times: a short word the
  aligner squeezed is stretched from the silence beside it, not corrected.
  Timing inside words (a phone aligner) would improve it.
- Sprites and cut-out puppets do not draw the timeline yet: their mouths and
  feelings from it are an issue of their own (#150).
