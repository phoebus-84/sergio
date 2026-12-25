# ADR-0111: A cut's draft is played by the page, from proxies the engine makes

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0081](0081-a-files-measures-are-kept-by-its-hash-in-its-projects-cache.md)
(what is made of a file to draw it is kept by its hash in its project's
`.cache`) and on
[ADR-0063](0063-the-answers-a-client-of-the-gateway-reads-are-schemas.md)
(the answer is a schema). Amends
[ADR-0071](0071-a-library-file-is-served-to-a-signed-address.md): one more
file of the engine's own folders is served under `/library/`, by its exact
name. Supersedes nothing.

## Context

A person who edits a cut moves the playhead and wants the frame under it now,
and presses play and wants the cut as it stands, before any render. The
engine renders a cut with FFmpeg: exact, and seconds to minutes long. A
client had the unit's last render to play, never the cut as it was being
changed.

Three ways to show the draft were weighed.

- **The engine renders the draft in pieces as it changes**, and the page
  plays the pieces. Exact, but every edit waits for FFmpeg before it is seen,
  and a scrub is a seek in a file that is being replaced.
- **The page decodes the files itself** (WebCodecs) and draws them. Fast and
  exact, but the files' bytes are fetched into the page and demuxed by code a
  client would own, on the least tried decoder of the web views.
- **The page lays one media element a source over another and drives them
  from one clock.** Nothing waits, and each web view decodes with what it
  already plays renders with. Only what an element can do is shown: a
  dissolve and a fade as an opacity, a gain as a volume.

The third is what a client builds. It asks one thing of the files: that an
element seeks in them within a frame. Measured on one machine (4 cores, no
GPU), 960×540 H.264 with AAC, 120 seeks a file, the frame shown read back and
compared with the frame asked:

| A key frame | Chromium 159, median / worst | WebKitGTK 2.52, median / worst |
|---|---|---|
| every frame | 5 / 15 ms | 12 / 33 ms |
| every 12 frames, no B-frame | 6 / 10 ms | 8 / 16 ms |
| every 250 frames (an encoder's default) | 52 / 108 ms | 60 / 120 ms |

The frame shown was the frame asked in every seek of every file. So a file
with a key frame every 12 frames answers a scrub within a frame at 25 frames a
second in both; a
camera original or an encoder's default does not, and some originals no
browser decodes at all. Footage had a 540-pixel copy, made when it was
brought in, with a key frame every 24 frames; a generated clip, a take, a
child unit's render had none.

## Decision

1. **The engine makes a proxy of any file a cut can name**: the same film at
   540 pixels high at most (a smaller one keeps its size, an odd size is made
   even), H.264 (`libx264`, `veryfast`, CRF 26, `yuv420p`), a key frame every
   12 frames exactly and no B-frame, the source's frame rate held constant,
   AAC stereo at 128 kb/s when the film has sound, its index first
   (`+faststart`). `makeProxy` of `@av/video-composer` makes it, as it makes
   the footage's.
2. **None of what a page shows as it is.** A picture has none. A sound has
   none when a page plays its container (by the file's name: MP3, WAV, M4A,
   AAC, Ogg, Opus, FLAC, WebM); any other sound gets one, sound alone.
3. **Kept by the file's content hash, beside its measure**:
   `<project>/.cache/media/<sha256>/proxy.mp4` (ADR-0081). A changed file is
   another hash and gets another; the same bytes anywhere in the project have
   one. Never beside the file. Written under a name of its own in the store
   and renamed into place whole; a file that changed while its proxy was made
   keeps none under the old hash. Beside it `proxy.json` says what was made, by
   its hash: a proxy is said `ready` only while the file at its name is that
   one, and another is made in the place of any other. The folder is one of
   the engine's records (`media-copies`): no route of files writes, moves or
   deletes what is in it, whoever asks. What the engine writes there, a proxy as
   a measure, is its own whoever's request it is for: each write is one go with
   its own look at the library (ADR-0073), by the one function that writes in
   the engine's own name (`enginesOwn`, contracts `doors.mjs`): it takes that
   look, refuses any place that is not, on the disk, in the store it names, or
   that a link stands at or on the way to, puts there only what comes from
   there, takes for a store only a folder of the engine's own records, and is
   called by the sources of a list a test holds. Its limit: in a process that
   is the agent's own (`agentsProcess`) such a write is the agent's all the
   same, and a person's file is refused to it; the gateway is no such process.
   FFmpeg writes only at a place asked for in one before, and what it made is
   given its name in another; a link that stands at a name is taken away or
   replaced, never written through. One that is refused, or whose project was
   moved meanwhile, is not kept, and is tried again at the next ask. A `.cache`
   or `.cache/media` that is a link has neither.
   A project whose `.cache`
   was a link to another of its own folders had posters and measures before
   this decision and has neither now: a person puts a folder in the link's
   place, on the disk, or takes the link away and the engine makes one.
   What is read there is read as it was opened: a part of the store that is a
   link, or another file's second name, is never served. It is made again, and
   the other file stays as it is. A proxy is sent from the file so opened. This
   costs a remake, and nothing else, where the second name is an honest one: a
   backup, or a tool that joins equal files, that links the cache has its
   measures and proxies made again when they are next asked for.
   What is being made has a random part in its name, told to no client.
4. **Asked for, never made by a measure.** `GET {level}/media/*?part=proxy`
   asks for it and answers where it stands, waiting for no proxy (`MediaProxy`: `absent`,
   `queued`, `making` with how far, `ready`, `failed` with why, or `none`
   with why), `202` while it waits or is made. The file's measure
   (`MediaMeasure.proxy`) says the same and starts nothing, so a grid of a
   thousand files starts no FFmpeg. The route is the measure's: its
   credential, its place checks, its refusals. And its wait: a proxy is known
   by the file's hash and made by its measure, so the first ask of a file
   never measured is answered when it has been read and measured, behind the
   others that are (two at once). Measured on 4 cores with clips of 10
   seconds at 1080p: 0.5 s for one alone; for 39 asked together, 6.9 s in the
   median and 12.9 s at worst; and 0.1 s at worst for 40 asked together once
   they were measured.
5. **One at a time, in the background.** One FFmpeg makes proxies for the
   whole gateway; the others wait in a queue. No request waits for one. Each
   has a time-out (10 minutes and 4 seconds for each second of the film). The
   gateway's stop ends the one being made and leaves nothing half-made. A
   gateway that is killed takes its FFmpeg with it where there is `/bin/sh`
   (macOS, Linux): FFmpeg is run by a watcher whose input closes with the
   gateway. On Windows FFmpeg may run on to its end. What was left half-made
   is removed when a gateway starts, of every project, but for what a live
   process is making.
6. **Said on the event stream**: `workspace` `proxy-ready` and
   `proxy-failed`, with the project and the file's hash. A client that does
   not follow the stream asks the measure again, which costs a read of what
   is kept.
7. **Played from a signed address.** A media element sends no header, so the
   proxy is served where a library file is (ADR-0071): its `url` is a path
   under `/library/`, signed as any other. The mount serves it by its exact
   name, `<project>/.cache/media/<64 hex digits>/proxy.mp4`, through no link,
   and nothing else of that folder. It gives no credential anything it could
   not read: who can ask for a file's measure can read the file.
8. **A film FFmpeg cannot decode has none**, said `failed` with FFmpeg's last
   words, by the file's name and no place on the machine. It is not tried again
   while the gateway runs: the same bytes fail the same way. That is said only
   when FFmpeg ended by itself with an error, the file is still the one asked
   about, and the disk had room. Any other failure is of the moment, says which
   it was, and is tried again at the next ask: a time-out, the file moved or
   changed meanwhile, FFmpeg ended by another, a full disk, another change of
   the library at work, an FFmpeg that is not there or wrote nothing.

9. **A file of the library, the engine's own.** A proxy is under a folder
   whose name begins with a dot: no listing of a level's files shows it, and
   no cut names it. A clip's source is the file; a client plays the proxy in
   its place and the cut's document does not change. A cut that comes to
   name a file of one of the engine's own folders is refused when it is
   written (400 `bad-edit`), and so is one that comes to name any file whose
   path has a name beginning with a dot. It is wider than the engine's
   folders on purpose: no route lists, serves, measures or makes a proxy of a
   file so named, so no editor could show the clip, and the engine may make
   another folder of its own by such a name. Only what an edit adds is
   refused: a cut that names such a file already is read, checked, rendered
   and edited as before, and a step of its history may lead back to it.
10. **Its space is counted, and freed by a person.** A unit's space
    (`GET {unit}/space`) has `proxies`: those of its channel's or its film's
    files, one count for all the units, since a proxy is kept by a file's
    bytes and not by where the file is. `POST {unit}/space/free` with
    `proxies: true` drops them, a person's act as every drop is; each is made
    again when it is next asked for. `halfMade` beside it counts those being
    made and those left by a gateway that was killed; freeing takes neither.
    What is measured of the files is kept in the same folder and counted and
    freed the same way, by itself (`mediaMeasures`): a proxy stands without its
    measure, and is kept when the file is measured again. What a killed gateway
    left half-made of a measure or a sheet is counted there and removed at the
    next start, as a proxy's is.
11. **No provider, no money.** A proxy is made by FFmpeg on the engine's
    machine, when a client asks. No tool that pays a provider makes one, and
    making one calls none.

The footage's own copy (`footage/proxies/<id>.mp4`) stays as it is. A child
unit's render and a footage clip are files like any other here.

## Consequences

- The draft is not the render. Effects, wipes, a gain above 0 dB, ducking and
  the master's loudness are the render's alone; a client says which of the two
  it shows. `Preview` and the final render stay the engine's.
- Until a proxy is ready a client plays the original, which may scrub slowly
  or not play.
- A proxy takes time: 3.7 seconds for 10 seconds of a 1080p test picture on
  the machine above, while it was busy with other work; a camera original
  takes longer, and a queue of long ones a long time. They are made in the
  order asked, and nothing puts one ahead.
- What it costs, from the one measure above (10 seconds of 1920×1080 at 25
  frames a second: 3.7 seconds and 856 kB): an hour of such originals is
  about 22 minutes of the queue and some 300 MB. A test pattern is hard to
  compress; camera footage is usually smaller.
- `.cache/media/` grows by a proxy for every version of every film asked for;
  nothing removes one by itself, not even one whose file is gone. A person
  frees them (point 10); removing `.cache/` loses nothing but the time to
  make them again (ADR-0081).
- A proxy is the machine's: another machine makes its own.
- Which proxies failed is the running gateway's memory: after a restart the
  first ask tries once more.
- Two tracks of a draft may be a frame apart while they play: the elements
  are driven, not composited. Paused, each shows the frame asked.

**Left open:**

- **What FFmpeg writes is held by its name.** The engine asks for the place,
  takes away what stands there, and FFmpeg opens it by itself: from then on the
  engine does not hold which file it is. The name is random and told to no
  client. To hold the file itself, FFmpeg would write in one the engine has opened,
  which a film with its index first, written and read back, may not allow: to be
  tried.
- **A folder on the way is held as it was looked at.** A write done in one go
  is held against this process, not against another that changes the folders of
  the library in the same instant. It was seen, once in some thousands of tries
  made for it (1 in 7,421). What it can reach is a name the engine itself writes
  there, never a person's file beside it.
- **Whether a part has one name is certain on Linux**, where the kernel says what
  the open file's name is now. On macOS and Windows the name is looked at again,
  which is not one act: a second name given and taken in that instant may pass.
