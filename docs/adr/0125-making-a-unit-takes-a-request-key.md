# ADR-0125: Making a unit takes a request's key, and is made once

## Status

Proposed; accepted when the change that implements it is merged. Extends
[ADR-0103](0103-a-request-that-starts-paid-work-is-made-once.md) (a request's key) to the routes
that make a unit, which it had left out, with what
[ADR-0124](0124-an-error-says-whether-its-requests-key-is-still-held.md) says of a key let go. Ends the inconsistency
[ADR-0083](0083-a-route-makes-a-unit-once-a-tool-ensures-one.md) left for a film. Builds on
[ADR-0098](0098-a-series-and-its-episodes-from-the-application.md) (a unit is built whole and given
its name in one rename), [ADR-0079](0079-the-gateway-refuses-in-one-shape.md) (its refusals) and
[ADR-0097](0097-a-unit-is-addressed-by-names-held-in-one-place.md) (a unit's names).

## Context

ADR-0103 left the makings of units without a key: "ADR-0083 makes it once". That is true of what is
on the disk, and not of what a client knows. A client whose answer was lost, or was a `500`, asked
again and was told `name-taken`: by its own unit, or by somebody else's? So an application said "not
created" of a unit that was there, made two after a `500`, and did not see one that came after its
form was closed. All it could do was look at the library afterwards and guess.

A film, a scene and a shot were not made once either. Their routes ensured them, as the agent's
tools do: a film that was there, with a file missing, was answered `201` with that one file in
`createdFiles`, as if this call had made it. And they were made file by file: a disk that refused
the third left a film with two.

## Decision

1. **The seven routes that make a unit take ADR-0103's key**: a channel, a series, an episode, a
   film, a scene, a shot, and the episode the runtime begins (`…/episodes/:episode/init`). The
   contracts name them, `UNIT_MAKING_ROUTES`, and they are among `REQUEST_KEY_ROUTES`.

   *The same rule*: the header, a key's shape, whose it is, the wait for a first request at work, the
   answer given again to the letter with `Idempotency-Replayed: true`, `422 REQUEST_KEY_REUSED` for
   another request, what bounds the store. *New* is what follows.
2. **Their keys are at the library's top, `.requests/`**, not in a level's. ADR-0103 looks a key up
   where it was sent: the same key sent for another series would have been another key, and made a
   second unit. Here one key is one making's in the whole library, so another name, another parent or
   another kind is refused; and there is a place for it when the parent is not there.
3. **After a refusal its key makes nothing.** The first request can come after its repeat: the repeat was
   refused, the person was told so and went on; the name was freed meanwhile; then the first arrives,
   and would make a unit nobody waits for. ADR-0124 closes this for every route: the key is let go,
   marked, and a request that comes with it is `409 REQUEST_KEY_LET_GO`. The makings add nothing to it.
   After a refusal a client makes a new key.
4. **A film, a scene and a shot are made as the others are**: whole, in a hidden folder given its name
   in one rename, or not at all; and refused, `409 name-taken` with `details.takenBy` and
   `details.unit`, wherever something has the name, whatever the unit there lacks. **To fill in what a
   unit lacks is not to make it.** What each is made of is still decided once, in `@studio/film`. A
   scene that joins a sequence is taken back when its film cannot be told of it.
5. **What a failure left is known, and said.**
   - *Before the unit has its name*, nothing of it is there. The key is let go (`freed`), and a new one
     makes the unit. Nothing is finished file by file: a unit half made is a state that does not exist,
     so nothing has to tell it from one that a person emptied.
   - *After it, the disk is looked at*, and not the failure believed, nor the attempt to take the unit
     back: a disk can refuse both, and one on a network can give a name and say that it did not.
     It has three answers: every file of the unit is there, or one is not, or the disk does not say.
     Where the folder that was built is, is known by the disk's own number for it, which a rename keeps.
     Where they all are, the unit is there, whole, and something beside it failed. That is `500
     made-unfinished`, with `details.unit`, `details.kind` and `details.made: true`: it says to open
     the unit, and is given again, its key `kept`. It is a refusal that names the unit rather than a second try at the
     rest, because a person may be at work in it by then.

     Where they are not, but something stays at its place (what somebody wrote there meanwhile, or
     files the disk would not give up), it is `write-failed`, or the refusal it was taken back for, with
     `details.left`: what is at the unit's own place, never the folder the unit was to be in, which
     can hold another's. The message says what the listing shows there, as `name-taken` would to the
     next request. What it shows as a unit may be somebody's work, and nobody is told to remove it: the
     way out is another name. Only what it shows as none is to be moved away or removed.

     *What is taken back is what this making wrote*: a file is taken away only while it has the bytes it
     was written with, and only while the folder at the place is the one that was made. A file that
     somebody wrote in meanwhile stays, and is in `details.left`. Where somebody's own folder is at the
     place, moved or made there, nothing in it is looked at or changed: it is `409 name-taken`, with
     `details.left` too, and so is a unit whose place another's has by the time it is answered. The same
     holds of a style's copies, by the template's bytes, and of its binding, by the words it was written
     with; and a style is copied only into the folder that was made. The folder and the bytes are asked
     for just before each file and each empty folder goes, after the library was looked at and with nothing waited for between:
     no other request of this gateway comes in there. Another process can still come between the asking
     and the taking of one of them, which is not seen. `vpr init`, which makes its episode file by file,
     takes back its own two files by the same rule. It holds a file cut short by the disk to be its own, so an
     empty `contract.json` or `metadata.json` somebody put there as it failed counts as one, and is taken.

     *A style somebody else applied first is theirs.* A unit has its name before its style, so another request can
     apply the same template to it in between. Ours is then answered `201`, with `styleNotApplied.code`
     `style-exists`, for a channel and a series as for a film: nothing of a style is taken back that this making had
     not begun to copy, and the unit is not taken from under a style just applied to it. The note of the style a unit
     reads (its pin) is likewise written only into the folder that was made.

     One case is not held. Our copying fails on the disk as the binding is written, and before we take the copies
     back, somebody else applies the same style to the unit with `replace: true`. Ours is set aside, and theirs has
     the same bytes as ours, so the copies we take back are theirs: of their style only its `style.yaml` stays,
     though they were answered `201`. Our answer names `style/` and `style.yaml` as what stayed, and does not say
     that the other files are gone. It takes a failed write, a `replace: true` and a few milliseconds together. The
     way out is to apply the style again with `replace: true`.

     Where a rename failed and it cannot be told whether it was done, what was built is left as it is: if
     the rename was not done, a hidden folder stays beside the place, whole. No answer and no listing
     shows it, and a gateway that starts removes it once it is an hour old (`sweepUnfinished`).
     So it does with the hidden folder of a making still alive after an hour, in another process: that making is then
     answered `write-failed`, with nothing kept and its key `freed`, which is true.

     Where the disk does not say, it is `500 making-not-known`, with no `details.made`: look in the
     library first. The key is `kept` in all three: a person looks before asking again.
   - *A gateway killed at it* had noted the unit beside the key before making it (`workStarts`). A
     repeat is `409 REQUEST_KEY_UNANSWERED`, and `details.started` has `{ what: "unit", id, state }`:
     `completed` when the unit is in the library, by the file that says what it is, made by this request
     or by another; `not-started` when it is not, where a new key is safe (`details.work: "not-begun"`),
     though the message names what has its name now, if something does, as `name-taken` does. `completed` is of the
     unit alone: what comes after its making, a scene's place in a sequence, a style, a line in a
     journal, is not known, and the message says that.
6. **`init` keeps ensuring.** The runtime finds an episode that is there and changes nothing of it. It
   answers `200 { ok, data }` and never the `201` of a unit made, so a client can tell; `data.path` is
   the episode's place in the library, no longer on the machine. It writes the
   episode file by file, not whole. After a gateway killed at it, `details.started` has `{ what: "unit",
   id: "channel/series/episode", state }`: `not-started` when no folder has the episode's name, where a
   new key is safe, and `not-known` when one has, since it may lack a file; never `completed`. A new key
   then finds the episode, or is refused by the runtime where the folder is not yet an episode's. For the
   same reason any error once the runtime was asked leaves the key `kept` (`workBegins`): what it
   refused, or ran out of time at, may be there in part. The same key gives that error again, and a new
   one asks the runtime anew.
7. **The agent's tools and the commands have no key.** `pva_create_film`, `pva_create_channel` and the
   like, and `vpr init`, write in their own process through their own code, and ensure a unit: a second
   call finds the first's. They share with the routes what a film's unit or an episode is made of, not
   how it is written. A key means nothing there.

### Two gateways on one library

The store is on the library's disk, so a key taken in one holds in the other, as ADR-0103 has it:
while the first is at work the other answers `409 REQUEST_KEY_AT_WORK`, `retryable`; once it has
answered, the other gives that answer. The limit is ADR-0103's too: on another machine an owner is
thought gone five minutes after its last beat. Two requests *without* a key, or with two, are held by
the rename alone: one has the name, the other is refused.

## Consequences

- A client sends one key for each press of "New", keeps it until it has an answer, and asks again with
  it as often as it needs. After any answer, a refusal too, the next press has a new key: an edited
  form sent with the old one is `422 REQUEST_KEY_REUSED`.
- **A client that posted a film, a scene or a shot to find it, or to mend it, is refused.** The agent's
  tools still do both. No route mends a unit's missing scaffold.
- **The web studio** sends the same key for the same film, scene or shot until it is answered, so a
  press after a lost answer gets that unit, and not `name-taken`. A changed form is another request. A
  page loaded again has forgotten the key. And where an answer was lost and the person then deletes or
  renames that unit, the same form in the same page is answered with the first `201`: nothing is made
  by that press, and the next one, with a new key, makes it.
- `path` in the films' answers is the unit's folder in the library, as `createdFiles` are. It was a full
  path on the gateway's machine (#307).
- `existingFiles` in the films' answers is always empty, and stays for clients that read it.
  `styleNotApplied.code` is no longer `film-exists`.
- A scene asked for with a sequence that is no name, or a title of it that is too long, is refused
  before it is made; it was made, and then refused.
- A unit made and then renamed or deleted is not known to its key: a repeat gets the first answer, of
  a unit that has moved on. After a kill, one renamed is said not to be there.
- The library's top has a `.requests/`, the engine's own: no listing shows it, no route and no tool
  reads it, as a level's.

### What is left out

- **Moving, renaming and deleting a unit**, by the routes of a level's files. A repeat finds the name
  taken or the unit gone, and changes nothing; but a client whose answer was lost cannot tell its own
  change from another's, which is the same lack.
- What a character, a style or a cut's document is made by.
