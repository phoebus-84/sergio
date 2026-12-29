# @studio/film

A film on disk, produced: its scenes and shots, its footage, and its cut at
each level — assembled, checked, edited and rendered (ADR-0050).

A film is the other kind of project a library holds, beside its channels: one
self-contained work, short or feature length. It is produced at three levels,
each a production unit with its own manifest, journal, cut and renders:

```text
<film>/                        film.yaml · bible/ characters/ locations/ footage/ music/ …
  artifacts/cut.json           the whole film: its scenes in running order, its music
  output/                      the film's renders
  scenes/<scene>/              scene.yaml · references/ skills/ sources/
    artifacts/cut.json         the scene: its shots in cutting order, its dialogue and sound
    output/
    shots/<shot>/              shot.yaml
      assets/                  the shot's takes: footage, stock, generated or programmed
      artifacts/cut.json       the shot: its take, trimmed and treated
      output/
```

Units are addressed with the three positions every tool of the studio takes —
`channel` is the film, `series` the scene, `episode` the shot — and `_` names
the level itself: `tide/010-shore/_` is the scene's own unit, `tide/_/_` the
film's.

## What is here

| Module | |
|---|---|
| `units` | References, directories, manifests as they are on disk, scenes and shots in running order |
| `authoring` | `createFilm`, `createScene`, `createShot` (idempotent, never overwriting); `newFilm`, `newScene`, `newShot`, what each is made with, for whoever makes it whole; `updateManifest` and `setOrder`, which write only a manifest that holds and keep the file's comments |
| `cut-store` | `readCut`, `writeCut` (revision counted, a stale writer refused), `editCut` with a list of operations applied together or not at all; a clip or track a person locked is left alone by the agent |
| `episode-cut` | What a series' episode's cut takes from its series, its format and loudness, and which files of its channel it may be cut from (ADR-0116) |
| `cut-assemble` | `assembleCut`: a shot from its media, a scene from its shots, the film from its scenes — touching only the picture track's unit clips. An episode's is `@studio/episode`'s `assembleEpisodeCut` |
| `cut-sources` | What the files of an assembled episode's cut were when it was laid, by hash, kept in the cut; the check's `source-changed` |
| `held-hash` | `hashHeld`: a file's hash from the one that was opened, waiting on no pipe and up to a size |
| `cut-render` | `resolveCut` (sources to files, units to their renders), `cutStatus`, `checkUnitCut`, `renderUnit` (cascading to the units below that are not fresh), `renderUnitFrame` |
| `render-audit` | `auditCutRender`: the file a render made, read back and held to what its cut promised before it becomes the unit's; its defects, reported |
| `footage` | `ingestFootage` into `footage/` (named by content, probed, with a contact sheet, its cuts, a proxy and its loudness), `searchFootage`, `inspectMedia` |
| `tree` | `filmTree`: every scene and shot in order with where each stands; `nextSteps` |

A picture kept as a reference only (ADR-0095) is no footage and no clip:
`ingestFootage`, `assembleCut`, `writeCut` and `editCut` throw `reference-only`,
and `resolveCut` has it as a problem, so the check, the status and the render
of a cut that names one refuse it too.

## Renders

A render is immutable: `output/<render-id>.mp4`, the cut it rendered
(`<render-id>.cut.json`), a report (`<render-id>.report.json`) and, for a final
render, its mix (`<render-id>.mix.wav`). `output/current.json` points at the
unit's final render and `output/preview.json` at its latest preview.

A unit's render is **fresh** while its cut and every file it read are as they
were. A scene reads its shots' renders and the film its scenes', so changing a
shot makes the shot stale and the scene and film above it blocked until it is
rendered again; `renderUnit` with `cascade` (the default) does exactly that
work and nothing else. A final render reads final renders only; a preview
reads whatever is fresh.

A render is **audited** before a pointer moves to it. The file is read back
and held to what its cut promised: it decodes without an error, it is H.264
`yuv420p` at the cut's size and frame rate, it lasts the cut's frames (± 1),
and when the cut has sound it carries AAC at 48 kHz as long as the picture.
The film, which alone is brought to a delivery loudness, is also held to that
level (± 1 LU); a shot and a scene keep the levels they were mixed at and may
be silent, and a range of the film, or a film under 400 ms, is held to none.
A render that fails is kept with its report, `renderUnit` throws
`FilmError` `render-audit` with the findings, no pointer moves and nothing
above is rendered from it. An audit that cannot run fails the same way.

What else is measured is in the report (`audit.reported`, `defects`) and in
the render's `warnings`, and stops nothing: a true peak over its ceiling
with the level on target (the renderer limits the encoded sound under it,
unless that would take the level off its target: the level comes before the
peaks, and the warning says the peak, the ceiling and why), and the file's defects with their times (black, a
picture that does not change while the sound goes on, a hole in the sound,
samples at full scale).

A render is kept while its cut and the files it reads are the same. An engine
that renders the same cut otherwise (a limiter mended, a better key) changes
nothing of it: the unit answers "kept" until its cut changes, or it is rendered
with `force`.

The rendering itself — effects, transitions, mixing, loudness — is
`@av/video-composer`'s cut renderer, which knows nothing of films; the
measures are `@av/media-measure`'s, which knows nothing of them either.
