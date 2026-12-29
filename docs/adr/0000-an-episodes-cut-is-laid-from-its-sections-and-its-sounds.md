# ADR-0000: An episode's cut is laid from its sections and its sounds

## Status

Proposed; accepted when the change that implements it is merged. The third step
that [ADR-0116](0116-an-episode-has-a-cut.md) and
[ADR-0117](0117-a-section-of-an-episode-is-rendered-to-a-file-of-its-own.md)
name. Replaces point 9 of ADR-0116 (`assemble` answers no). Builds on
[ADR-0073](0073-the-operator-chooses-how-far-the-agent-is-held-to-the-tools.md)
(a person's locks) and [ADR-0112](0112-a-cuts-history-is-its-own.md).

## Context

An episode has a cut that a person edits, and each of its sections can be
rendered to a file. Those files are picture alone. The narration, the music and
the effects are items of the compiled timeline's sound tracks, and nothing the
engine offers put them in the cut: `assemble` refused, so a cut began empty, and
one laid by hand from the sections was silent.

## Decision

1. **`assemble` lays an episode's cut** from the timeline a render of the episode
   would use, decided by the function that decides it for a render and for the
   sections. By the same function of `@studio/film`, route and tool as a film's.
   - *Picture*: each part of the episode (ADR-0117), by its file, end to end on
     the picture track, in the timeline's order and at its lengths.
   - *Sound*: each sound track of the timeline is a sound track of the cut, with
     its items where they play, from where in their file, as long and as loud as
     the timeline has them; its fades, its being muted, and the track it goes
     down under.
2. **The whole, or nothing.** Before anything is written each part must be
   `current` by its own record, and each sound the file the timeline names, by
   its hash. Otherwise it is refused and names them: 409 `sections-not-current`,
   409 `sounds-not-current`. `no-sections` stays for an episode with no timeline,
   or one that cannot be compiled. It renders nothing, and starts nothing.
3. **Over a cut that is there, as a shot's.** One with clips is refused, 409
   `cut-exists`, unless `replace` is asked. Then the picture track and the sound
   tracks it lays are laid again, whole; other tracks, the markers and the master
   stay, and are said. One where a person locked a track that would be laid
   again, or a clip of one, is refused, 409 `locked`, whoever asks: nothing is
   laid around a lock. The write is one step of the cut's history, guarded by
   `expectedRevision`, and a `cut-changed` line of the journal that says who asked.
4. **What the cut cannot say is said** in the answer, `notLaid`: each with a code,
   a sentence and, where it is of some items, their names. Empty when there is
   nothing.
5. **What each file was is kept in the cut**, by its hash, for the clips that were
   laid, and the check compares: a take recorded again, a section rendered again
   or a music file replaced is a warning, `source-changed`, which names it. The
   cut is not laid again by itself.
6. **Sources are the episode's or the channel's, by ADR-0116's rule**: a file of the
   episode by `path`; one of the channel's theme, of the series, or of a source the
   episode pins by `project`. One that is neither is refused, and is not read.
7. **For a series' episode this is all of it; for a film's shot, nothing changes.**

## How its sound differs from the pipeline's render

Every take, every music and every effect is in its place, from the same instant of
the same file, at the same level. What is not the same:

- *Fades*: the same length, by another curve. The pipeline's falls in a straight
  line; the cut's holds the level longer and falls faster at the end.
- *Music under the voice*: down by as much, in the same time. The pipeline's goes
  down in a straight line of level, the cut's of decibels. Between two phrases
  closer than its two ramps together the cut's stays down, and the pipeline's
  comes part of the way up.
- *Loudness*: brought to the same level and the same peak. The pipeline's also
  asks a range; the cut's does not.
- *A sound that a kit plays by itself* is on no track: it is missing, and named.

## Consequences

- A cut made in the application is heard as well as seen.
- What the picture has drawn in it, such as captions and crossfades, stays in the
  sections' files. A crossfade over a join is half in each: it is whole while the
  two are side by side, and is seen as two halves once they are moved apart.

## Limits

- The cut is not a stage of the pipeline, and its render is not the episode's
  deliverable.
- A clip laid by hand has no hash kept, so a change of its file is not said by the
  check; a render of the cut still turns stale.
- The runs of tools that a person asks for do not offer it for an episode.
