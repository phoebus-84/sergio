# ADR-0113: A clip is turned off or linked, and a track is moved, in the cut itself

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0050](0050-a-film-is-produced-at-three-levels.md) (the cut and
its operations),
[ADR-0073](0073-the-operator-chooses-how-far-the-agent-is-held-to-the-tools.md)
(a person's locks) and
[ADR-0112](0112-a-cuts-history-is-its-own.md) (a step is taken back).
Supersedes nothing.

## Context

The cut's document holds what an edit needs: a clip's place, its trim, its
speed, its transitions, its sound, a track's mute, lock and gain. An editor
a person works in by hand asks three things more of it, and each was missing
where it has to be: in the document, so that the agent and a person see the
same cut, and a render does what the timeline shows.

- **Trying a cut without a clip.** A clip removed loses its place, its trim
  and its effects; putting it back is making it again.
- **A picture and the sound that came with it.** Once the sound is on a
  track of its own, nothing says the two clips are one take. An editor that
  moves one and not the other has lost sync without a word.
- **The order of the tracks.** Picture tracks stack in the order they are
  listed. A track could be added at a place, never moved to one: reordering
  was removing it and adding it again, clips and all.

What is how a person looks and aims is not the cut's: which track is soloed,
which is a target, the marks, the selection, the zoom. The agent does not
see them, and a render does not read them.

## Decision

1. **A clip has `enabled`.** False: the clip is turned off. It keeps its
   place on its track, and a render draws and plays none of it: what is under
   it shows, and its sound is not in the mix. Left out or true, it plays. A
   clip turned off is held to every rule of the cut as any clip is: nothing
   overlaps it more than its transition, its source is one source. So turning
   it on again never makes a cut that does not hold. The cut is as long as
   it was: a clip turned off at its end still ends it. Its source is not
   looked for: a file that is not there, a unit that is missing or not
   rendered yet, stops neither the check nor the render, and no unit is
   rendered for it. A person turns a clip off because it is not ready as often
   as to try the cut without it. Turned on, it is held to its source as any
   clip is.
2. **A clip has `link`**, a local id: the clips that carry the same word
   belong together. The engine keeps it and does nothing with it: no
   operation moves, trims or removes a clip for another's link. Moving them
   as one is the editor's, which sends an operation for each, in one request,
   applied together or not at all. `split-clip` gives both halves the link:
   cut at the same frame, a picture and its sound are four clips of one
   take, and an editor pairs them by where they are. A rule that named the
   halves apart would be the engine's guess at an editor's intent. A word that
   one clip alone has is a warning (`link-alone`) and refuses nothing: two
   clips are linked one after the other, and a partner may be removed.
3. **`move-track { track, index }`** puts a track at a place among the
   tracks, counted from 0 once it is taken out, with its clips. Nothing else
   of the cut changes: a duck names tracks by their ids. A
   person's lock holds the place too: of a locked track, and of one with a
   locked clip on it, against each of the others. Moving another track past it
   makes the same order as moving it, so the agent does neither, nor sends a
   whole cut in another order; and a cut found on disk so is held as for any
   change against a lock. A track added or removed beside it changes no order.
4. **Once, for both.** The schema, `applyCutOps` and the renderer: `PUT
   {unit}/cut` and `pva_edit_cut` take the same operations and fields. A
   person's lock holds each: the agent turns off, links or moves nothing
   locked.

## Consequences

- A cut with a clip turned off, or a link, is refused by a reader of the
  contracts before 0.37.0: the schema is closed.
- The cut's history (ADR-0112, point 8) is a third write, after the cut and its
  record, and may fail alone, which is said: what stands or falls together is
  the cut and its record.
- A render is not stale for what became of the source of a clip turned off.
- The web studio's own editor shows neither a clip turned off nor a link: it
  draws the clip as any other, and keeps both as they are when it saves the
  cut.
- An unlocked track removed in one edit and added at another place in a second
  changes the order against a locked track, which each edit alone does not:
  both are the agent's steps, and a person takes them back.
- An editor that asks for the proxy of a file never measured holds its
  connection until the file is measured (40 asked at once: 2.7 s in the median
  and 4.6 s at worst in one measure, 6.9 and 12.9 s in ADR-0111's): it asks for
  a few at a time.
- What an editor draws its clips small by is kept too: some 180 kB for a clip of
  a minute (its poster, sheet and drawing of sound), counted in the unit's space
  and freed by a person (`mediaMeasures`), and made again when next shown.
- A render of a cut whose clips are all turned off is the cut's length of
  black and no sound.
- Solo is not in the cut. An editor that solos a track mutes the others in
  what it plays, and writes nothing.
- A link is as good as the editor that keeps it: a clip the agent adds with
  no link is alone, and one it moves leaves its partner where it was. The
  tool's description and the editing skill say so.
