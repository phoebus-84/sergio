# ADR-0141: A unit under way that asks a person is a person's to move

## Status

Proposed; accepted when the change that implements it is merged. The rule is the decision of the library's owner. Extends
[ADR-0136](0136-who-may-change-who-decides.md) (who may change who decides) and
[ADR-0140](0140-who-may-change-who-reviews-a-layout-sheet.md) (the same of a layout sheet), and builds on
[ADR-0073](0073-the-operator-chooses-how-far-the-agent-is-held-to-the-tools.md) and
[ADR-0107](0107-a-spec-sent-back-holds-the-building-of-its-episode.md) (what a person sent back holds until they approve it).

## Context

What a person is asked of a unit, and what they answered, is told by the unit: by where it is, which says what it runs, and by
its journal, which says what was requested, approved and sent back. ADR-0136 and ADR-0140 hold what the files there say. They
compare a unit with itself, and so say nothing of a unit that is no longer there, or that has another name.

## Decision

**The agent does not move, rename or delete a unit that is under way and asks a person at some stage, nor a folder that holds
one. A person does.** Anything of the kind is refused to it, `403 operator`, with the unit's name, and nothing is changed.

- **A unit** is an episode, a shot, a scene or a film.
- **Under way** is what it is in ADR-0136: something of it was claimed, done, requested, approved or sent back. A journal that
  cannot be read counts, and so does one that is a link to what is not there, as on a disk that is away.
- **Asks a person**: at some stage its pipeline takes a person's review, or one that the engine can name nobody for, or keeps the stage
  for a person; or a person reviews its layout sheet, whatever the pipeline says. A pipeline that cannot be told asks. A film's units
  have no layout sheet.
- **What is set aside is held too**: under a name that begins with `_` or a dot it is asked what its place says; in a
  plain folder, what it ran cannot be told, so it asks.
- **Its record stays with it**: the file that says what the folder is (`episode.yaml`, `episode.json`, `film.yaml`, `scene.yaml`,
  `shot.yaml`) is not moved, renamed or deleted by the agent while that holds. Its text is the agent's as before: without one, or
  with an empty one, the folder is held as it was.
- **A name that a link gives** is held as the unit's own: the link does not go while it holds. Where a unit, or what holds
  units, is a link to what is not there, nothing can be told of it: the link, and a folder that holds it, are held.
- **One question** for the file routes, the history and the agent's tools, in
  `studio/contracts/src/who-decides.mjs`, answered by the judge of ADR-0136.

- **A step that changes several files together asks for all of them at once**, for a tool as for a route: what each would hold, and
  each that goes, by this rule and by those of who decides and of a layout sheet.
- **A result that is chosen for an asset** changes the asset's files and its record. It never takes away a file that says who
  decides, what a unit is or what holds it, whatever that file is called; and the agent's choice writes none of them, also where the
  step that made the result did.

What is in such a unit is the agent's as before: its files and folders are written, moved and deleted. Nothing is kept of an
address: where a person moved a unit, or took it away, what is made there next is the agent's to make, and the unit is held where it is.

## Costs, and who loses something

- The agent does not renumber, regroup or tidy units under way that ask a person. It proposes it, and a person does it.
- A move or a delete of a folder by the agent reads the journals of the units in it that ask a person, each once, to the first
  line that answers. In a channel of 20 series of 50 episodes, each with a quiet journal of 1000 lines, where nothing is
  under way and so every line is read:

  | the agent moves | before | now |
  |---|---|---|
  | one episode | 0.22 s | 0.23 s |
  | a series of 50 | 0.29 s | 0.33 s |
  | a folder of 100 | 0.26 s | 0.32 s |
  | a folder of all 1000 | 1.2 s | 1.9 s |

  A write of a file, and whatever a person does, costs what it did. A slower machine takes twice as long.

- While the agent moves or deletes very many quiet units at once, the gateway answers nobody until their journals are read:
  about a second with a thousand of them. They are read at once, as the tools that ask the same cannot wait.
- Where an older rule refuses too, its words come first, but for one: that what was spent before the ledger cannot be told from
  a journal that cannot be read.

## Limits

- A unit whose every stage is done and approved counts as under way still, and is a person's to move.
- Where a person set a whole scene, or a series, aside, the agent can make one of the old name, and in it a unit that asks less.
  The one set aside stays held.
- A link to what is not there is held where units are, and what holds them; in a plain folder it is any link, as nothing says it was a unit.
- The record of a scene where nothing is under way is the agent's, also while a shot in it is held: the shot and the folder stay.
- A unit that the agent makes under a new name, whose pipeline asks less, is a new unit: the one under way stays, and says what it waits for.
- What an agent with a shell moves is not held by this, as ADR-0073 says of the studio's files.
