# ADR-0133: A channel and a series have places of their own

## Status

Proposed; accepted when the change that implements it is merged. Amends
[ADR-0057](0057-atlas-builds-location-sets-behind-world-capabilities.md): a channel has a `locations/` now. Builds on
[ADR-0052](0052-a-character-is-a-record-and-takes-any-form.md) (a series' character comes before its channel's),
[ADR-0118](0118-a-series-and-a-channel-have-a-history-of-their-own-files.md) (the history a change goes into),
[ADR-0120](0120-characters-casts-and-places-are-read-as-the-engine-casts-them.md) (how such records are read) and
[ADR-0129](0129-a-person-casts-by-the-functions-the-agent-does.md) (how a person changes one).

## Context

A place was a film's alone: a text, `locations/<name>.md`, and its 3D sets. The episodes of a series go back
to the same places too, and had nowhere to keep one. What it looks like was said again in each episode's texts, and drifted.
Nothing said which episodes use a place.

## Decision

1. **A place of a channel or of a series is a folder `locations/<id>/` of that level with a record in it**,
   `location.yaml`: its id, a name, a text, its pictures and its tags (`place.schema.json`). A picture is a file of the place's
   own folder, named by its path from there, so that a place is whole in its folder. A folder with no record is no
   place, and is not spoken of: a library made before this has none, and nothing is migrated.
2. **A film's places stay as they are**: a text and its sets, with no record. None is written, and one that is there by
   that name is a file like any other. `GET /api/films/:film/places` answers what it did. A film and a channel do not see each
   other's places, whatever they are called.
3. **A series' place comes before its channel's of the same id, whole.** The two are never merged. A record that
   cannot be used is passed over: the place says it is `broken`, and which is used `instead`. Past one that was not read, a
   link or a record over a ceiling, which place is meant is said to be not known. That is one function, `judgePlaces` of
   `@studio/cast`, given what somebody read in their own way; `findPlace` answers by it, and so does the gateway. The rule is the
   characters'; it is written apart because a place is looked for from a channel as well, which casts nobody, and is
   never named by its owner.
4. **`GET` and `POST {level}/places`, and `PATCH {level}/places/:place`**, for a channel and a series
   (`place-answers.schema.json`). Each place says what it `hides`, and the `revision` its record was read at. Making one never
   writes over one that is there, whatever that holds. A change names what it changes and the `expectedRevision` it was made on;
   on another state it is refused 409 with the revision there is. A series does not change its channel's place through its own
   address. A film is refused, and told where its places are.
5. **One function writes a record** (`writePlace`), through the history: what is replaced is kept, the change is a line of the
   channel's or the series' journal with who asked, and an earlier one is put back by the routes every file has. A file
   that is no such record is left as it is. No link is followed below the level's folder, to read or to write.
6. **A person changes places by these routes, the agent by its tools** (`pva_places`, `pva_create_place`, `pva_update_place`),
   which go by the same functions. The doors know a record by its place, through whatever link leads there, as they know a
   cast: the file routes refuse the agent's credential, and so does any tool that writes there without saying that it writes a
   place. A person's credential writes it as any file. A series that the agent renames or deletes takes its places with it; a
   folder of places moved or taken away by itself is a person's to move. What is beside the record, the pictures among it, is
   anyone's.
7. **It is the work, and no record of the engine's own.** So `RECORD_TRAVELS` (ADR-0130) has no line for it: it travels with its
   channel, and is among what a channel's `.gitignore` is told of when a rule leaves it out. Its earlier versions stay on the machine, as
   every file's do.
8. **An episode says which places it uses**: `places` in its `episode.json`, a list of ids, each meaning what the episode's series
   sees by it. It is written by the function that writes the rest of that file (`changeEpisodeManifest`): for a person by
   `PUT …/episodes/:episode/manifest`, for the agent by `pva_use_places`. Nothing writes it from a text, and nothing keeps a
   second list of it. It goes with an episode that is renamed or set aside. `GET {level}/places` says of each place the
   episodes that name it (`usedIn`), by reading those files alone.
9. **Where a 3D set of such a place will live**: `sets/<set>/` in the place's folder, laid out as a film's (ADR-0057). A set of a
   series' own place is the series', and one of the channel's is the channel's. The path is to be made from `placePath` of
   `layout.mjs`, and by no tool. Nothing makes or reads one yet, and the answer has no `sets`.
   Both came with [ADR-0137](0137-the-3d-sets-of-a-channels-and-a-series-places.md).

## Consequences

- One place is written once for every episode that goes back to it, and changed for all of them. An episode does not pin the state of a
  place it was made with: the history of the place says what it was.
- A series that changes one thing of its channel's place takes a copy of the whole, and gets nothing the channel's is given later.
- **A series' own place taken away shows its channel's again**, which was there all along: `GET {series}/places` says whose each place is
  (`at`). The series' own is brought back from the versions kept when its `location.yaml` was deleted by itself; a folder deleted
  whole is not kept, as no folder is.
- A place that is named by an episode and is not there is no error: `GET {level}/places` lists the id in `missing`, with the episodes that name it. A place that comes later under that id is used from then on. The agent's
  tool names only places that are there.
- The comments a person wrote in a `location.yaml` are lost when it is changed; the text that had them is among its versions. A record
  with a field that this version does not know is `broken` to it, and left as it is.
- A picture that a record names and is not there is said, and one that a place no longer names stays in its folder.
- A place's picture is a file, not a statement that it may be used: one kept as a reference only (ADR-0095) and copied there is not
  known for one by its place. Who sends a place's pictures to a provider asks for that then.
- **What the doors do not hold.** A link to nothing at a place's address is no record, and is not guarded as one. An episode's
  record is anyone's to change, so either credential says which places an episode uses, by any id.
- The agent's tools read a record in their own process, up to 256 KB: one made to be slow to read holds that process, and not the gateway's.
- `usedIn` costs one small file read for each episode of the level. It is held to the ceilings of the answer, and one that was reached is in
  its `limits`.
- The places an episode names are kept as its title is (ADR-0098): the change is a line of the episode's journal, and the list it replaced
  is not kept. Of two changes of that file at once from two processes, one may be lost.

## Left open

- Deleting a place, and one that is no longer to be used. The episodes that name a place that is gone go on naming it.
- 3D sets of these places, and the films, scenes and shots made in them.
- A cast's character and a place have the same rule in two functions.
