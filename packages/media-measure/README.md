# @av/media-measure

What can be said of a delivered video or sound file by measuring it. Every
measure reads the files it is given and nothing else: not a timeline, not a
script, not what whoever made the file says about it. The same file gives the
same numbers.

It knows nothing about episodes, films or any studio. It needs `ffmpeg` and
`ffprobe` (`FFMPEG_PATH`, `FFPROBE_PATH`, else on the PATH); `ffmpegOf()` and
`ffprobeOf()` of `@av/media-input/programs`, handed on here, say which, for
who runs them beside it.

Every measure takes a `signal` among its options: on it, the FFmpeg and
FFprobe it started are killed and the measure is refused as `aborted` once
they are gone. A time-out is a signal too: `{ signal: AbortSignal.timeout(60_000) }`.
An audit whose file does not decode ends its other passes before it answers.

```ts
import { auditDelivery, measureDefects, measureLocality, referenceConsistency, wordErrorRate, captionSync } from "@av/media-measure";

// Is the file what was promised?
const audit = await auditDelivery("out.mp4", { width: 1920, height: 1080, fps: 30, frames: 2250, audio: {}, loudness: { integrated: -14, truePeak: -1 } });

// What is wrong in it, and where?
const defects = await measureDefects("out.mp4");
// defects.black, defects.frozen, defects.silence: [{ start, end, duration }]; defects.clipping.samples

// What changed between two versions, outside the sentence that was replaced?
const locality = await measureLocality("before.mp4", "after.mp4", { window: { before: { start: 12.4, end: 16.1 }, after: { start: 12.4, end: 18.0 } } });
// locality.video.share, locality.audio.share, .changed: where

// Do these frames still look like what they were made from?
const consistency = await referenceConsistency({ video: "shot.mp4", every: 1 }, { references: ["form/front.png", "form/side.png"], unrelated: othersForms });
// consistency.summary.median, .minimum, .dipSpans
```

## The measures

| Measure | Function | Definition | Default threshold |
|---|---|---|---|
| delivery | `auditDelivery` | the file decodes without an error; H.264 `yuv420p` at the promised size and frame rate; AAC at 48 kHz when sound is promised; the promised frames ± 1; sound as long as the picture | ± 0.2 s |
| loudness | `auditDelivery` | integrated loudness and true peak (EBU R128, FFmpeg's `loudnorm` measurement) against a target | ± 1 LU; peak ≤ ceiling + 0.3 dB |
| `defects.black` | `measureDefects` | runs of black, less the stretches passed as `allowBlack` | ≥ 0.5 s |
| `defects.frozen` | `measureDefects` | runs where the picture does not change while speech goes on | ≥ 2 s |
| `defects.silence` | `measureDefects` | runs of silence between the first sound and the last | ≥ 1.5 s under −50 dBFS |
| `defects.clipping` | `measureDefects` | sample frames at full scale, counted over the whole file | the last step of 16 bits |
| `locality.video` | `measureLocality` | share of frames outside the window whose SSIM against the matching frame of `before` is under the threshold | SSIM 0.98; share ≤ 0.01 |
| `locality.audio` | `measureLocality` | share of 100 ms windows outside the window whose correlation with `before` is under the threshold | 0.95; share ≤ 0.01 |
| `speech.wer` | `wordErrorRate` | word substitutions, deletions and insertions over the script's words | — |
| `captions.sync` | `captionSync` | median distance between a caption's start and the start of its sentence | — |
| consistency | `referenceConsistency` | see [below](#consistency-with-references) | dip under 0.5 |

Every threshold is an option. The defaults are the ones a correction or a
delivery is usually held to; the SSIM and correlation thresholds are
provisional until the same timeline has been rendered twice on one machine and
the difference measured.

`defectFindings(defects)` gives the same defects as findings, one line each
with its time ("the picture is black for 1.2 s from 0:12.4"), in the order
they happen: what a report carries.

A file with defects is a result, never an error. `MeasureError` (with a
`code`) is for a measure that could not be taken: a file FFmpeg cannot read,
two versions of different sizes, an index with nothing to calibrate it.

### What the caller knows and the file does not

- **Black the script asks for.** `measureDefects` cannot tell a fade to black
  from a hole. Pass the stretches the script wants as `allowBlack`.
- **Speech.** A held picture is a defect only *under continuing speech*. By
  default "speech" is wherever the sound is not silent, which also counts
  music; pass the narration's own spans as `speech` to be exact, or
  `"always"` to count every frozen run. An illustrated video holds stills
  under its narration by design: there, read `frozen` as a list of what is
  held, not of faults.
- **The window.** `measureLocality` compares whole files frame for frame
  unless it is told which stretch was replaced. With a window, what follows it
  in `after` is carried back by the difference in the stretch's length, to
  the frame for the picture and to the sample for the sound.

### What is not here

- **No speech recogniser.** `wordErrorRate` compares two texts and
  `captionSync` compares two lists of timed text. The transcript and the
  sentence timings come from whatever recogniser or aligner the caller trusts,
  and the result is only as good as that. `parseSrt` reads captions.
- **No text-overflow measure.** Whether text crosses the title-safe area or is
  cut by the frame cannot be measured honestly from pixels: it needs to know
  what on screen is text and where its box ends. That is the renderer's
  knowledge, and a measure of it belongs where the layout is known.
- **No judgement.** A measure says how much and where. Whether a render with
  findings is delivered is the caller's decision.

## Consistency with references

`referenceConsistency` answers: do these pictures still look like the
references they were made from? A raw similarity cannot answer that, because
its scale depends on what compares the pictures: two unrelated photographs
score 0.8 with one embedder and 0.2 with another. The index is calibrated, so
that the number means the same thing whatever the embedder:

```text
near(frame)  = mean over references of cosine(embed(frame), embed(reference))
floor        = mean over unrelated pictures of near(unrelated)
ceiling      = mean cosine between every two references      (1 with a single reference)
index(frame) = (near(frame) − floor) / (ceiling − floor)
```

- **0**: no closer to the references than unrelated pictures are.
- **1**: as close to the references as the references are to one another.
- It can pass 1 (a frame that is nearly one of the references) and go under 0.

The caller supplies both ends of the scale: the **references** (a character's
released form, views of a location, frames of the series' earlier episodes)
and pictures **known to be unrelated** (other characters, other places, other
productions). Without unrelated pictures there is no 0, and the function
refuses.

The result carries what is needed to read it:

- `embedder`: the name and version of what compared the pictures. Two indices
  are comparable only when these match.
- `calibration.separation`: ceiling − floor, how far apart the embedder holds
  "like the references" and "unrelated". Under `minSeparation` (0.02) the
  calibration is not `usable`, every index is `null` and there is no summary:
  the embedder cannot tell these references from anything.
- `calibration.noise`: how much the unrelated pictures scatter around 0, on
  the index's own scale. An index within this of 0 is not told apart from
  unrelated.
- `frames`: the index of each picture, or of each sampled frame with its time.
- `summary`: median, mean, the minimum and where it is, and for a video the
  stretches under `dipBelow`.

### The embedder that ships: `palette-structure` 1

No model, no weights, the same vector for the same pixels on any machine. Each
picture is scaled to 64×64 and described by three parts, each normalised, so
the cosine of two pictures is a weighted mean of three likenesses:

| Part | Weight | What it is |
|---|---|---|
| palette | 0.5 | a histogram of the picture's colours in CIELAB (5×7×7 bins, each pixel shared between neighbouring bins), compared by overlap |
| layout | 0.2 | the mean colour of each cell of a 4×4 grid, less the picture's own mean |
| structure | 0.3 | the directions of lightness edges in each cell of the same grid (8 directions, weighted by strength) |

It measures **look and composition**: whether a shot keeps a form's colours, a
location's light, a series' palette and framing. It does **not** measure
identity. Two different faces in the same light against the same wall are
alike to it; the same face repainted in another palette is not. An index made
with it supports "this shot left the series' look at 00:12", never "this is
the same character".

### Binding a learned embedder

An `Embedder` is a name, a version, the size it wants pictures at, and a
function from RGB pixels to a vector. Identity (the same face, the same
object) needs a learned one. None ships, and none has been run here: the
weights are not in this repository and were not reachable from where this
package was written. The one to bind first is DINOv2 small (the ONNX export of
`facebook/dinov2-small`, about 85 MB), through `onnxruntime-node` on the CPU,
which is deterministic:

```ts
import * as ort from "onnxruntime-node";
import type { Embedder } from "@av/media-measure";

const session = await ort.InferenceSession.create("models/dinov2-small.onnx");
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225];

export const dinov2Small: Embedder = {
  name: "dinov2-small",
  version: "onnx-1",                 // change it whenever the weights or the preprocessing change
  input: { width: 224, height: 224 },
  async embed({ rgb, width, height }) {
    const plane = width * height;
    const pixels = new Float32Array(3 * plane);                    // CHW, normalised
    for (let i = 0; i < plane; i++) for (let c = 0; c < 3; c++) pixels[c * plane + i] = (rgb[i * 3 + c]! / 255 - MEAN[c]!) / STD[c]!;
    const out = await session.run({ pixel_values: new ort.Tensor("float32", pixels, [1, 3, height, width]) });
    const tokens = out.last_hidden_state!;                         // [1, 257, 384]
    return (tokens.data as Float32Array).slice(0, tokens.dims[2]); // the class token
  },
};
```

The index, its calibration and its report stay the same; only `embedder`
changes in the result. For faces alone, an embedder of a face-recognition
model over a detected face crop is the stricter choice; the plug point is the
same.

## Errors

| Code | When |
|---|---|
| `unreadable` | FFmpeg or FFprobe cannot read the file, or it has neither picture nor sound |
| `differs` | two versions do not share a picture size or a frame rate, or only one has a picture or sound |
| `bad-options` | a window or an option that makes no sense |
| `uncalibrated` | a consistency index with no references or no unrelated pictures |
| `aborted` | the caller's signal ended the measure: cancelled, or timed out |

`locality.audio` holds each version's sound whole, as mono at 16 kHz: 64 kB a
second of each. It is meant for videos of minutes.
