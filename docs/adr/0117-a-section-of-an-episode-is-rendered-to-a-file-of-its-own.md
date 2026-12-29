# ADR-0117: A section of an episode is rendered to a file of its own

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0036](0036-the-studio-renders-episodes-through-the-edit-timeline.md) (an
episode is rendered from its edit timeline),
[ADR-0088](0088-what-a-tool-makes-is-in-the-history-like-an-edit.md) (a tool
makes elsewhere and puts in place at the end),
[ADR-0094](0094-a-person-frees-the-space-of-what-is-kept.md) (a person frees
space) and
[ADR-0104](0104-a-tool-writes-and-probes-only-inside-its-unit.md) (a tool writes
only inside its unit). Supersedes nothing: the render of the whole episode is
what it was, and remains the episode's deliverable.

## Context

A film's cut is edited by a person and by Sergio: it lays the renders of what is
under it. An episode has none. Its timeline is compiled from its spec and drawn
whole, so a person who wants a section shorter, or a take moved, has nothing to
take hold of. For its cut, an episode is to be what a scene is to its shots, and
its sections are the shots. A shot has a render, and the engine can say whether
that render still is what the shot would give. A section had neither.

## Decision

1. **Each section of an episode's timeline can be rendered alone, to
   `output/sections/<section>.mp4`** in the episode's folder. The name is the
   section's id and does not change from one render to the next, so a cut that
   cites it goes on citing it: a clip turns stale, and never moves.
   - The timeline is the one a render of the episode would use, decided by the
     same function: the stored one, a person's edits included, or a fresh one
     when the material changed. Rendering a section writes no timeline.
   - **Every frame of the episode is in exactly one part.** Frames before,
     between or after the sections are parts too, named `before-<section>` (the
     section that follows) and `after-<section>` (the last one). A timeline with
     no sections is one part, `whole`. Two parts whose names are one name on a
     disk that folds case are refused, both named, and so is one whose name is
     longer than 128 characters: each says so in its own place, and the other
     parts are answered and rendered. A file that is at such a name from before is
     said, and is not made again until the id is another.
2. **The parts laid end to end are the episode, frame for frame.** A part is
   drawn in the episode's own timeline, never in one cut down to it: an item that
   began before the part, or goes on after it, is at the same frame of its own
   clock, and a crossfade over a join is half in each part. It is cut where the
   episode's render cuts its segments: the whole segments inside a part are the
   render's own, taken from its cache where it has them, and the ends, shorter
   than a segment, are drawn for the part. What is drawn for a part is kept in a
   cache of the sections' own (`.cache/remotion-sections/`): the render's is read,
   and left as it is. The file is refused unless it holds the part's frames,
   counted.
3. **The file is picture alone.** The narration, the music and the effects are
   items of the timeline's audio tracks, each with its file, its start and its
   gain: they are what a cut lays on its sound tracks. A sound that a kit plays
   itself is on no track. The record names the items that do (`ownSound`), and
   whoever lays the parts must bring that sound or say that it is missing. No kit
   of the application plays any.
4. **What each file was made from is recorded, by the file's own bytes**, in
   `.cut/sections/<section>~<hash>.json`: the file's size and
   hash, when it was made and by whom, and what it was made from, kept part by
   part:
   - `picture`: the size, frame rate and safe zone;
   - `items`: what is drawn under the part, in drawing order, each at its place
     from the part's start, with its props, by their hash (or, of a kit that says
     what a stretch of it reads, of that alone);
   - `media`: each file those props name, by its content's hash;
   - `narration`: the takes heard under it, by their content's hash and place;
   - `kits`: each kit and version, with its code's hash;
   - `engine`: the hash of the code that draws.

   Places are counted from the part's start, and an item's id and a part's place
   in the episode are not among them: a section made longer does not make the
   ones after it stale.
   What reaches no frame is not an input, but for the narration, by which the
   picture was timed: a new release of the series' template that draws a section
   as before leaves it current, and a take made again does not, though its words
   fall where they fell.
5. **A section is `current`, `stale`, `failed` or `missing`**, and for each but
   the first says why, as codes and as sentences a person reads: `spec`, `style`,
   `picture`, `narration`, `kit`, `format`, `engine`, `file` (the file is not the
   one that was made, or is no file of its own), `record` (nothing whole says what
   it was made from), `timeline` (the episode cannot be compiled as it is, so
   nothing can be said to be current), `interrupted`, `error`. `rendering` says
   that one is being made now.
   - It is read from the bytes. A file counts as the same without being read
     again only while the disk says it is the same file, unchanged since; one
     replaced by another of the same name, size and date is read.
   - What is not known is never called current: a record that cannot be read, a
     link, a folder, a file that cannot be opened.
   - `failed` is said of the last attempt, while what it was asked to make is
     still what the section would be. A file that is current is `current` whatever
     was tried after it.
6. **Reading changes nothing. Only a render replaces a file, once its own is
   whole**: made in the episode's `.making/`, counted, decoded, then moved into
   place. The record of the new bytes is written before the bytes are put there, so
   whichever file is there is told by its own record: a render stopped at any point
   leaves a file and a record that agree. The attempt is written before the work
   begins (`<section>~attempt.json`), so that one cut short, by a crash or a full
   disk, is told as `failed`.
7. **The file is the episode's, as any other a tool makes** (ADR-0088): the journal
   says who asked for it, what it replaces is kept, and a person may put that back.
   Then its own record says what it was made from, and whether that is what would be
   drawn now. A file changed by hand has no record, and is not current.
   **The records are the engine's** (`sections`, an engine's record): no route of
   files and no tool of the agent's writes, links, moves or deletes one, whoever
   asks. The engine writes them, and the file, through no link; what is at a
   section's name and is no file of its own is neither written nor replaced, and
   the render says so.
   **What is kept of a render is the engine's too** (`render-cache`): the
   `segments/`, `video/`, `audio/`, `loudness/` and `stills/` of `.cache/remotion/`,
   where the episode's render and its layout sheet keep all they keep, and of
   `.cache/remotion-sections/`. The composer writes them; no route of files writes, moves or deletes there, and
   no tool of the agent's. None of these folders is written through a link: a
   render, a layout sheet or a section whose own is one is refused, and says
   which, before anything is drawn and before a machine is paid for. A section
   does not read the render's through one either. The folders are looked at again
   once it is drawn: when one became a link meanwhile, what was drawn is not put in
   place, and the refusal names it. No route moves a link to one of them, or on
   the way to one, whatever it leads to. The agent does not make a unit that has
   one, by whatever moves, nor put a file where the folders are, by itself or in a
   folder it moves there; a person may do both, but for bringing in a unit whose link is
   at one of the ten themselves, which is refused to anyone, as for every record; and a
   unit so kept is not rendered until the link, or the file, is gone. The pieces of a
   cut are not held so: its render looks for a link itself (ADR-0116).
   A link is taken away on the disk: the application does not take away every one.
   **What was there before these folders were kept is not believed.** The first
   render, layout sheet or section made in an episode's folder by an engine that
   keeps them empties the ten, and `.cut/sections/`, and then leaves a mark in the
   episode's `.locks/`, `render-cache.json`, which says by which guard: a later
   guard asks for one more emptying. It is done under a lock of the library, so
   once, whoever asks at the same time; before a machine is paid for; through no
   link; and up to a number of files and of seconds. What could not all be taken
   away leaves no mark, is said, and nothing is drawn: the next goes on from there.
   **Nor is a mark left while one of the eleven, a name on the way to one, or
   `.locks` is a link or a file**: what is behind it was not taken away. The render,
   the sheet or the section is refused, whichever of the folders it would use,
   and names the one (`ENGINE_FOLDER`). A person then takes the link, or the file,
   away on the disk, and asks again; the episode has no mark yet, so a folder put
   back in its place is emptied with the others. An estimate for a rented machine
   is refused for the same folders. **To keep an episode on another disk, link
   the episode or a level above it, not a folder within it.**
   Reading takes nothing away: with no mark, no section's record is believed, by
   the answers (`stale`, for `record`: what its file was made from is not known)
   nor by the freeing of space, which then leaves its file and names it, asked at the
   episode or at its series or its channel: each episode is told by its own. A mark
   that is a link, a folder, or cannot be read is none. It is in the folder of the
   episode and goes where that goes: moved, renamed or set aside, it keeps it. An
   episode made by this engine has none until its first render, which finds nothing
   to take away.
   **The agent's own editor is kept off them too**, in the harnesses the studio
   starts and, for Pi and Claude, in a studio's folder: the episode's `.locks/`,
   the folders of what is kept, and `.cut/sections/`. For Pi it is the guard of
   Sergio's extension; for Claude, permission rules; for Codex, a permission profile
   under which its commands only read them, its shell's included, with all of `.cut/`
   ([ADR-0076](0076-the-gateway-drives-codex-over-its-app-server.md)).
8. **It is drawn on this machine and costs no money.** It takes no host and no
   rented machine, whatever the library prefers for a render, and its tool says so
   where the library names another. A section on a rented machine is another
   decision, with the budget and the approval a render there has today.
9. **Who asks, and by which door.** `pva_render_sections` renders the parts named,
   or every one that is not current, for Sergio; a person runs the same tool
   through the gateway (ADR-0085), with its request key, its line in the journal
   as a person's and its stop. What holds a render of the episode holds this one:
   a spec sent back, the series' rules, the approved layout sheet, the archive
   media's records. It takes the turn the episode's render takes, and holds the
   episode's sections against every other process. One that was killed holds them
   until its lease runs out, half a minute, and the answer says that long that one
   is being made; where the system tells that the process is surely gone, as Linux
   does of its own processes, the next render begins at once. A part that is
   current is not made again, so a request made twice makes one render.
10. **They are read** with `GET {unit}/sections`, and by Sergio with
    `pva_episode_sections`: the parts in order, each with its place, its length,
    its state, its reasons and its file, and the files left of sections the episode
    no longer has. `pipeline` `sections.changed` says which parts are no longer as
    they were last said, whether a render or a changed file did it.
11. **They are counted in the unit's space, and a person may free them**
    (`sections`): each can be made again, for no money and for the time its render
    takes. **Those the episode's cut cites stay**, since a clip has no picture for one
    that went until it is rendered again: the space says how many they are
    (`citedByCut`) and which (`cited`), and a freeing, its dry run too, which it left
    (`kept`). A person has them go by asking for them as well (`citedSections`)
    ([ADR-0116](0116-an-episode-has-a-cut.md)). The records stay, some kilobytes each: by
    them a section is `missing` because its file was freed, and is said to be.
    Files of sections that are gone go with the others. **Only a file whose bytes a
    record names goes**: one put there by hand, or written over since it was
    rendered, is a person's, which no render makes again: it is left, and named
    among the files the engine did not make, in the dry run too. What is made again
    is the section as the episode is then: a stale file is not made again as it
    was. The files a render replaced are kept versions, freed by the rule those
    have (ADR-0094).
12. **What a cut that cites a section sees when it is rendered again.** The name
    stays and the bytes are others. The file is moved into place whole, so who has
    the old one open reads it to its end, and nobody ever reads a half. The new
    record says which file it replaced, by its hash, and how many frames that had
    (`replaces`), beside its own hash and length; `GET {unit}/sections` gives the
    hash and the frames of the file that is there and the length the section has
    now; `sections.changed` says when a state moved, and the journal's
    `file-changed` line that the file did. A clip is trimmed against a length: a
    cut compares the frames of the file with those it was trimmed to.

## Alternatives considered

- **Cut the episode's render at its sections.** Cheap, but the episode must be
  rendered whole first, a cut inside a segment is encoded a second time, and a
  changed section still costs the whole.
- **Draw a section as an episode of its own.** An item that crosses the join
  starts again from its first frame, and a crossfade there has nothing under it.
- **Keep the record beside the file, by the section's name.** The two are then moved
  one after the other, and a stop between them, or an earlier file put back, leaves
  a record of another file.
- **Name each file by its content.** A render would never replace anything, and
  every clip that cites a section would have to be moved to the new name.
- **Keep the sound of the section in the file.** The takes would be in the picture
  and on the sound tracks, and a take moved in the cut would be heard twice.

## Consequences

- A picture changed while a section is drawn is seen when it is still another at
  the end, and the file is not put in place. One changed and put back in
  between is not seen.
- What is kept of an episode's renders is no longer deleted from the application,
  nor is a folder of the episode that holds it; the episode is still moved and
  deleted whole. To have its room back the folder is taken away on the disk, and
  what it held is made again.
- The first render of each episode after the update that brings the mark draws it
  again whole, once: time on this machine, and no money. Until its sections are
  rendered again, what they were made from is not known.
- What the mark does not tell: what an agent wrote on an older version with its own
  editor or a shell, not through the engine's doors; a library opened by an older
  version after it was marked, which is taken as marked when it comes back; and a
  layout sheet or an episode that was already rendered, whose approval stands.
- A person's shell, and the agent's under Pi and Claude, are held by none of this.
  Nor is Codex's editor when a person starts it in a studio's folder by themselves.
- The mark is of the episode, and not of each folder. In an episode that has one,
  a folder that was a link and is put back is believed, whatever was written in it
  meanwhile where it was.
- The folders are looked at again just before the mark is written, which leaves
  less time for one to be replaced, and still some. Who can write the disk at that
  moment can write the mark itself.
- An episode with no mark yet is refused where its render went on before: a render
  of the whole where `.cache/remotion-sections` or a folder in it, `.cut`,
  `.cut/sections` or `.locks` is a link, and its sections where
  `.cache/remotion`, a folder in it, or `.locks` is.
- The two looks tell that a folder became a link, and do not keep one from
  becoming it between them.
- Where each of the five folders is a link, each is asked of the disk at every look
  at the library: some fifteen questions for the unit, where one with no link has
  two.
- An episode whose `.cache` or `.cache/remotion` was made a link, to keep it on
  another disk, is not rendered until the link is taken away.
- Which sections an episode's cut cites is read from the cut
  ([ADR-0116](0116-an-episode-has-a-cut.md)) by one function (the contracts'
  `cited-by-cut.mjs`), for the space and for the list of the sections. Of a cut
  that is there and cannot be read, `citedByCut` is null: it is not known, and
  each of the episode's sections is kept as if it were cited.
- The sections have a cache of their own beside the render's. Pieces drawn apart
  count their time otherwise; the episode's render evens them as it joins them
  (ADR-0034's amendment), so the two caches can become one, and the sections'
  join, one function in `section-draw.ts`, the render's.
- A change to the code that joins and encodes segments, and draws none, has them
  drawn again once, for the next section that is rendered as for the next episode:
  time on this machine, and no money. The files that are there stay current.
- An item under several sections, such as a progress bar over the whole episode,
  is under each of them: a section that changes its length changes that item's
  clock, and all it is under turn stale unless its kit says what a stretch reads.
- A picture that comes in over a join, by a crossfade, is under the section
  before the join too: a change of how long it stays makes both stale, since a
  kit may draw by its item's length, and the application's pictures do.
- A section rendered often keeps as many earlier files, until a person frees them.
- An update of Sergio that changes the drawing code turns every section stale, as
  it does a layout sheet.
- What an effect or the music plays does not turn a section stale: it is not in
  the file.
- Two processes can still render the whole episode and its sections at once, as
  two could render the episode before: they write different files, and the
  sections read the render's cache, whose entries are published whole.
