# ADR-0072: What is measured in a delivered file is written once, in `@av/media-measure`

## Status

Accepted. Supersedes nothing: it adds to the episode's audit (ADR-0036) and
to a film's renders (ADR-0050). Implemented in the same change:
- `@av/media-measure`, a reusable package (Apache-2.0, FFmpeg and FFprobe,
  nothing of the studio): `auditDelivery`, `measureDefects` and
  `defectFindings`, `measureLocality`, `wordErrorRate`, `captionSync`,
  `parseSrt`, `referenceConsistency` with the embedder `palette-structure` 1;
- an episode's render reports its file's defects (`defects` in the render's
  report); what its audit blocks on is unchanged;
- a film's render, at every level, is audited before it becomes the unit's
  (`auditCutRender` in `@studio/film`), and reports the same defects.

Not done, and said here so that it is not taken for done:
- **No learned embedder has been run.** The consistency index was exercised
  with `palette-structure` only, on synthetic pictures: the same subject in
  another framing scored about 1.2, unrelated pictures between −0.5 and 0.2,
  with a separation of 0.43 and a noise of 0.13. The weights of a learned
  embedder could not be fetched where this was written, so none is in the
  package; its README names the one to bind first (DINOv2 small, ONNX, on
  the CPU) and shows the binding.
- **The index has not been tried on a production's own forms and shots.** The
  numbers above say the arithmetic discriminates; they do not say where a
  series' threshold is.
- **`@av/remotion-composer`'s `auditRender` still carries its own copy** of
  the delivery checks `auditDelivery` makes (the same code, the same
  messages). See *Consequences*.
- The SSIM and correlation thresholds of `measureLocality` are provisional
  until one timeline has been rendered twice on one machine and the
  difference measured.

## Context

The studio could say of a render whether it was what its timeline promised:
it decodes, its streams, its length, its loudness (the episode's audit,
ADR-0036). It could say nothing else by measuring. Black, a picture frozen
under speech, a hole in the sound and clipping were found by whoever opened
the file. How much a correction changed outside the sentence it corrected,
and whether a shot still looked like the character's form it was made from,
were judged by eye, or defined in a benchmark's specification with no code
behind them.

A film's render was not read back at all. `renderUnit` pointed
`output/current.json` at whatever the renderer returned, the level above was
rendered from it, and the journal recorded it as the deliverable.

Two things follow from leaving it so. A measure written inside a benchmark
measures the benchmark's idea of the product, and drifts from what the
product checks. And a measure written inside the studio cannot be run by
anyone who has only the files.

## Decision

**One package measures delivered files, and everything that measures uses
it.** `@av/media-measure` reads the files it is given and nothing else: not a
timeline, not a script, not what the maker of the file says about it. It
knows no episode, film or pipeline. The studio's audits call it; a benchmark
calls it; a person with two mp4s calls it. A measure that is needed and is
not there is added there, never beside its caller.

**A measure says how much and where; its caller decides what that means.** A
file with defects is a result. Every threshold is an option with a default;
the package blocks nothing.

**What the file cannot know is the caller's to pass.** Black the script asks
for (`allowBlack`), where speech is (`speech`), which stretch a correction
replaced (`window`), the transcript and the timings of what was said. There
is no speech recogniser in the package: word error rate and caption timing
are functions over what the caller supplies, and are only as good as that.
Text overflow is not measured: it cannot be told honestly from pixels, and
belongs where the layout is known.

**Consistency with references is a calibrated index.** A raw similarity means
nothing across embedders. The caller gives the references and pictures known
to be unrelated; the index of a frame is

```text
near(frame)  = mean over references of cosine(embed(frame), embed(reference))
floor        = mean over unrelated pictures of near(unrelated)
ceiling      = mean cosine between every two references   (1 with one reference)
index(frame) = (near(frame) − floor) / (ceiling − floor)
```

so that 0 is "no closer to the references than unrelated pictures" and 1 is
"as close as the references are to one another", whatever compares the
pictures. A result names its embedder and version, the calibration's
separation and noise, the index of every frame, and the median, the minimum
and the stretches under a threshold. Where the embedder cannot tell the
references from the unrelated pictures (a separation under 0.02) there is no
index, only that fact.

**The embedder is a plug.** The one that ships needs no model and gives the
same vector for the same pixels on any machine: `palette-structure` describes
a picture by its colours in CIELAB, the layout of colour on a 4×4 grid and
the directions of its edges. It measures look and composition, and does not
measure identity: two faces in the same light are alike to it. An index made
with it supports "this shot left the series' look", never "this is the same
character". Identity needs a learned embedder, bound at the same point.

**The studio's audits block on promises and report measurements.**

| | Blocks the render from becoming current | Reported |
|---|---|---|
| episode | as before: decode, streams, size, frame rate, frames ± 1, sound as long as the picture, loudness and true peak on target, a loop that closes | black, frozen under sound, silence inside the sound, clipping, each with its time; or that they could not be measured |
| film, scene, shot | decode; H.264 `yuv420p` at the cut's size and frame rate; frames ± 1; AAC at 48 kHz as long as the picture when the cut has sound; an audit that cannot run | the same defects; a true peak over its ceiling with the level on target |
| film only | integrated loudness within 1 LU of the film's delivery loudness; a silent mix where a loudness is promised | |

A shot and a scene are held to no loudness: they keep the levels they were
mixed at, and a shot may be silent. Neither is a range of a film, which is
a look at part of it and never its render, nor a film shorter than the
400 ms an integrated loudness is read over (it gets the warning
`loudness-not-held`): there is no level to read, and the file is not
silent. A film's true peak is reported and not
held, because the cut renderer's limiter holds sample peaks and an encoded
film can pass its ceiling by design of that limiter (#117); when that is
fixed the report becomes a block by deleting one condition. (Since then the
renderer limits between the samples and measures the encoded sound, so an
ordinary film is under its ceiling. A final render over it is made quieter at
its peaks and encoded again up to three times, about 27 s each for five minutes
of film. It stays a report: a mix whose level can
only be reached past the ceiling keeps its level, and the render says the peak,
the ceiling and why.)

A defect never blocks, in an episode or in a film. A held still, a second of
black and a silence can each be what the script asked for, and the audit is
not told the script.

## Consequences

- A render that became current before becomes current now, with one
  exception that is the point of the change: a film's render that does not
  decode, is not the size or length of its cut, or is more than 1 LU off the
  film's loudness no longer becomes the film's render. A mix of sparse sharp
  peaks over a quiet bed cannot reach its level under its ceiling with a gain
  and a limiter; such a film rendered 6 LU low and was delivered, and is now
  refused with the finding and what to do (tame the peaks in the mix, or
  lower the film's loudness).
- Every render is decoded once more for its defects, beside the audit's own
  decode. On a film that is one more pass per unit rendered.
- An illustrated episode holds stills under its narration by design, so its
  report lists them as `frozen`. They are a list of what is held, not of
  faults; the skills say so.
- The delivery checks exist twice until `auditRender` is rebased on
  `auditDelivery`. It was left alone because the composer is what a render
  engine builds: an engine rebuilds only `packages/remotion-composer` when
  its sources change (`syncEngine`), so a composer that imports a second
  built package can meet a stale one there, and that path has no test and
  could not be exercised here. The rebase goes with teaching the engine's
  sync to build what the composer imports.
- A benchmark of the studio measures with this package. A threshold it wants
  different is an option it passes, not a second implementation.
- No media is in git for any of this (ADR-0021): every test makes its clips
  and pictures with FFmpeg's generators.
