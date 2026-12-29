# ADR-0131: An episode's cut is laid from its sections and its sounds

## Status

Proposed; accepted when the change that implements it is merged. The third step
that [ADR-0116](0116-an-episode-has-a-cut.md) and
[ADR-0117](0117-a-section-of-an-episode-is-rendered-to-a-file-of-its-own.md)
name. Replaces what point 9 of ADR-0116 said (`assemble` answered no). Builds on
[ADR-0073](0073-the-operator-chooses-how-far-the-agent-is-held-to-the-tools.md)
(a person's locks) and [ADR-0112](0112-a-cuts-history-is-its-own.md).

## Context

An episode has a cut that a person edits, and each of its sections can be
rendered to a file. Those files are picture alone. The narration, the music and
the effects are items of the compiled timeline's sound tracks, and nothing the
engine offered put them in the cut: `assemble` refused, so a cut began empty, and
one laid by hand from the sections was silent.

## Decision

1. **`assemble` lays an episode's cut** from the timeline a render of the episode
   would use, decided by the function that decides it for a render and for the
   sections. When that is not the stored one, the answer says so and why.
   - *Picture*: each part of the episode (ADR-0117: its sections, `before-<id>`,
     `after-<id>`, or `whole` for a timeline with no sections), by its file, end to
     end on the picture track, in the timeline's order and at its lengths.
   - *Sound*: each sound track of the timeline is one of the cut, with its items
     where they play, from where in their file, as long and as loud as the timeline
     has them; its fades, its being muted, and the tracks it goes down under.
     Nothing in a timeline says which track is the voice and which the music, and
     the cut's says no more.
2. **One function, `assembleEpisodeCut` of `@studio/episode`**, which knows the
   sections, the takes and the sounds. The route and the agent's tool both call
   it, as both call `@studio/film`'s for a film. The cut is written by
   `@studio/film`'s store, which does not know episodes' insides.
3. **The whole, or nothing.** Before anything is written each part must be
   `current` by its own record, and each sound the file the timeline names, by its
   hash. Otherwise it is refused, and each is named with its state and why: 409
   `sections-not-current`, 409 `sounds-not-current`. `no-sections` is of an episode
   with no timeline, or with one that cannot be compiled, and says which. It
   renders nothing, and starts nothing. What is asked of the cut itself, its locks,
   its clips and its format, is asked before any section is looked at, so that
   nobody renders sections to hear then that the cut is locked.
   - **The assembly answers in a time that has an end**, whatever is at a file's name. A file is
     opened once, without waiting, and its hash is of what was opened; a pipe, a
     folder or a device is refused. A sound over **2 GiB** is refused unread, by its
     size and that number: it is the most the engine takes of a file from a provider
     or an archive, and that it compiles an episode from. A section of another
     length than the engine's records of it is not current, and is not read.
     `GET {unit}/sections` reads a section's file as it did, and says its hash; one
     over 2 GiB it reads only if a record says that the engine made one as long.
4. **Over a cut that is there, by a shot's rule**, on the tracks it lays: the
   sections' picture track, and for each sound track of the timeline the cut's of the
   same id. The sections' is, of the tracks for the picture and never of the overlays,
   the one with the most clips of sections; of two with as many, the first; and so the
   first where none has any. A cut of overlays alone is given one. Where another
   picture track has sections and is locked, the assembly is refused as for the one
   it lays. With clips on them it is refused, 409 `cut-exists`, unless `replace` is
   asked; then their clips are laid again, with the timeline's `muted` and `duck`,
   and a note names each track where one of the two was otherwise.
   Where a person locked one of these tracks, or a clip of one, it is refused, 409
   `locked`, whoever asks: nothing is laid around a lock. Every other track, the
   markers, the master and a track's own level and effects stay, and `notes` says
   so. A voice laid by hand on another track is then heard twice, and the note
   says that.
5. **An id is made the same way each time**, so that a second assembly finds the
   tracks of the first. It is the timeline's own, where a cut can have it. A cut's
   has 80 characters at most, and a section's 128: a longer one is its first 63
   characters, a hyphen, and the first 16 digits of the SHA-256 of the whole, so
   that two that begin alike stay two. One that is taken in the cut, by a clip of
   another track, or for a track by a picture track, has a number after it.
6. **One step.** The write is one step of the cut's history, which undo takes back
   whole, guarded by `expectedRevision`; a `cut-changed` line of the episode's
   journal says who asked, a person by the operator's key, or the agent.
7. **What the cut cannot say is said**, in the answer (`notLaid`) and in the tool's
   words: each with a code, a sentence and, where it is of some items, their
   names. The list is empty when there is nothing.

   | Code | What |
   |---|---|
   | `own-sound` | A kit plays a sound of its own, which is on no track: it is missing |
   | `fade-curve` | A fade that is heard is as long, by another curve |
   | `duck-curve` | A track that is heard goes down under others by as much, by another curve |
   | `loudness-range` | The pipeline's render is brought to a range too |
   | `level-limited` | A level, a ramp or two fades are more than a cut holds: as near as can be; or a sound has no level at all, and is laid as silence |
   | `in-picture` | Captions and transitions are drawn in the sections' files, and are no clips |
   | `loop` | Nothing checks of a cut that its end meets its beginning |

8. **What each file was is kept in the cut**, its hash and its length, by the name the clips
   have it by (`metadata.assembled`), so that a clip cut in two or moved is told as
   before, and a step taken back takes it back too. The check compares, and reads
   none of these files that has another length than it was laid with; one that is
   another now is a warning, `source-changed`, which names it. It stops no render, and the cut is not laid again by itself. What is kept has an end, 4000
   files and 1 MiB: past it the assembly is refused, 409 `too-many-sources`.
9. **Sources are the episode's or the channel's, by ADR-0116's rule**: a file of the
   episode by `path`; one of the channel's theme, or of a source the episode pins, by
   `project`. One that is neither is named as `outside`, and is not read.
10. **The format is the cut's own.** A first cut takes the timeline's. One that has
    other frames a second is refused, 409 `format-differs`, since every clip would
    be at another place; one of another size is laid, and the note says it. The
    timeline's loudness is written in the cut's master only when the cut would
    otherwise be rendered at another, and the note says that.
11. **It takes `replace` and `expectedRevision` alone.** What a film's takes besides
    is 400 `bad-input`, named: a transition would shorten the picture under the
    voice.
12. **For a series' episode this is all of it; for a film's shot, nothing but its
    lock.** A film's assemble answers, writes and journals what it did, with one
    exception: a shot whose picture track a person locked is refused, 409 `locked`,
    as a scene and the film are.

## How its sound differs from the pipeline's render

Every take, every music and every effect of the timeline's tracks is in its place,
from the same instant of the same file, at the same level. What is not the same:

- *Fades*: over the same frames, by another curve. The pipeline's level falls in a
  straight line; the cut's is louder in the middle of the fade.
- *Music under the voice*: down by as much, in the same time. The pipeline's ramp
  is straight in level, the cut's in decibels. Between two phrases closer than its
  two ramps together the cut's stays down, and the pipeline's comes part of the way
  up.
- *Loudness*: brought to the same level and the same peak. The pipeline's also asks
  a range.
- *A sound that a kit plays by itself* is missing, and named. No kit of the
  application plays any.

## Alternatives considered

- **Replace every track.** Nothing would be heard twice, and what a person laid
  beside the timeline's sounds would go.
- **Lay what can be laid, and say what is missing.** A cut with a hole in it looks
  whole on the timeline, and is found out in its render.
- **Keep the hashes in the cut's record.** No client could drop them, and undo would
  leave those of the step taken back.
- **`@studio/film` asks `@studio/episode`.** A film would then need the composer of
  episodes to be cut.

## Consequences

- A cut made in the application is heard as well as seen.
- A crossfade over a join is half in each section: it is whole while the two are
  side by side, and is seen as two halves once they are moved apart.
- What a person put by hand in a stored timeline goes when a render would build the
  timeline again, here as there: the note says why it was.
- In a channel that is shared, the cut travels, with what is kept of its files, and the
  records of the sections do not (ADR-0130): on another machine the sections are
  rendered there before the cut is laid again, and until then the check may say of one
  that was rendered there that it is not the file the cut was laid from.
- A track that the timeline has no more stays in the cut when it is laid again, and
  is named among those that are not the timeline's.

## Limits

- The cut is not a stage of the pipeline, and its render is not the episode's
  deliverable.
- A client that writes a whole cut without its `metadata` loses the warnings of
  files that changed. A clip laid by hand has none.
- A changed file cannot be taken as it is now, but by laying the cut again.
- A file changed while the cut is laid may be laid as it was: the check then says so.
- `in-picture` counts as captions those of the kit named `captions` alone: a
  series' own kit that writes words is not counted.
- A cut has 24, 25, 30, 48, 50 or 60 frames a second. An episode with another has no
  cut, 409 `no-format`.
- When the engine is killed as it writes, a temporary file may stay beside the cut,
  and the next assembly may answer 409 `cut-busy` for some seconds.
- The runs of tools that a person asks for do not offer it for an episode.
