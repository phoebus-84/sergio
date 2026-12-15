# @av/face

A face that speaks, as data. Given the words of a voice with their times (from
any forced aligner) and the voice's loudness over time, it says which mouth
shape is made when, how open the mouth is, and how the face moves around it —
expressions, gaze, blinks — and samples all of it into one frame of drawing
parameters per video frame, for anything that draws a face: a layer on a 3D
head, a vector puppet, a sprite with replacement mouths.

It knows nothing about Blender, episodes or any studio.

```ts
import { faceTrack, parseFeels, parseLooks, sampleFace, measureSync } from "@av/face";

const track = faceTrack({
  words,                        // [{ text, start, end }] in seconds of the audio
  energy,                       // { rate: 30, values: [0..1, …] } from the audio's start
  audioSeconds: 4.64,
  language: "it",               // "en", "en-US"; any other: the mouth follows the loudness
  offset: 0.5, tail: 0.6,       // face before and after the voice
  fps: 24,                      // m b p and u w are held two frames where there is room
  feels: parseFeels("happy@0:0.8,asking@1.6", 4.64),
  looks: parseLooks("camera@0,up-left@1.2,camera@1.6"),
  seed: 41,                     // the same seed blinks and glances at the same moments
});
const frames = sampleFace(track, 24); // one FaceFrame per video frame
const prop = kitFace(track, 30, 1.5);  // { fps, from, frames }: a vector kit's `face`, starting 1.5 s into its item
```

Who draws the frames is not this package's business: `@av/blender` draws them
on a rigged head; a vector figure is a channel's own kit, which takes them as
its `face` prop. This package runs in Node (English is read from a
dictionary file with `node:fs`), so `kitFace` is called where the timeline is
written, never inside a kit: a kit is drawn in a browser.

## What it holds

- **Sounds of words.**
  - Italian by rule: its spelling is close to its sound.
  - English from CMUdict, with rules for the words it does not have; those words are counted in `checks.unknownWords`.
  - Any other language: the mouth follows the voice's loudness (`rules: "energy@1"`).
- **Mouths.** The studio-9 set (Preston Blair's, as Rhubarb Lip Sync names it): `A` closed (m b p), `B` teeth together, `C` open, `D` wide, `E` rounded, `F` puckered (u w), `G` lip under the teeth (f v), `H` tongue (l, th), `X` rest. `MOUTHS` gives each as numbers: width, open, round, teeth, tongue, press.
- **Rules of timing.**
  - The mouth moves 40 ms ahead of the sound.
  - No mouth is held under 60 ms; m b p and u w get two frames where their neighbours have room.
  - A closing is shut by the instant its sound is made.
  - A silence of 0.3 s or more rests the mouth.
  - A word the aligner gave too little time borrows it from the silence beside it, on the side where the voice is.
- **Feelings.** `neutral`, `happy`, `sad`, `angry`, `surprised`, `asking`, each as brows, mouth corners and lids (`FACES`), easing into one another over 0.25 s.
- **Eyes.**
  - Gaze is `camera`, a direction (`up-left`…) or someone; reaching a new direction takes 80 ms.
  - The eyes make small seeded saccades.
  - A blink comes at every shift of more than 20°, and otherwise every 2–4.5 s, never two within a second. The lids take 60 ms to close, stay shut 40 ms and take 90 ms to open.
- **Measure.** `measureSync` compares the opening of a drawn mouth, measured in rendered frames, with the voice. It gives:
  - the correlation, and the shift that fits best (the mouth should lead by about half a frame to a frame);
  - the m b p shut, and those shut for two frames;
  - the share of silences shut;
  - or says the face was not seen.

Apache-2.0. The dictionary in `data/` is CMUdict, under its own licence (`data/CMUDICT-NOTICE`).
