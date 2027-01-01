# ADR-0136: Who may change who decides

## Status

Proposed; accepted when the change that implements it is merged. That there is a middle way, between a
person alone and anyone, is the decision of the library's owner. Builds on
[ADR-0050](0050-a-film-is-produced-at-three-levels.md) (each level of a film runs a pipeline that says
how much a person is asked), [ADR-0073](0073-the-operator-chooses-how-far-the-agent-is-held-to-the-tools.md)
(what the agent is held to), [ADR-0115](0115-what-a-person-pays-is-set-by-nothing-the-agent-can-write.md)
(a value in a file that is a person's while the rest of the file is not) and
[ADR-0135](0135-what-an-earlier-review-holds-where-nobody-is-asked-now.md) (what a change of who decides
does to work under way).

## Context

How much of a film a person decides is the pipeline each unit runs: `pipeline`, `scenes` and `shots` in the
`pipeline.yaml` files, and the manifests of the `pipelines/` folders those names lead to. Sergio sets it from
what the person asked for. Since ADR-0135 a change of it takes effect on work under way at once. So who may
make the change is a question of its own: a stage that waits for a person should not come to wait for nobody
without one.

## Decision

**A person changes who decides at any time. The agent changes it where nothing is under way in what the value
is of, or where the units under way are asked of as much as before. Anything else is refused to it, `403
operator`, and nothing is written.**

- **Under way**: a stage of the unit was claimed, done, asked a review of or decided on, whatever came of it,
  as its journal says. A journal that cannot be read may say so: one that is no regular file, or that has no
  such line in its first 64 MiB. It is read a line at a time, to the first that answers.
  A unit set aside, in a folder that is no level's or under a name that begins with `_` or a dot, is held
  where it is kept; and one made under the name of a unit set aside beside it, that is under way, or given that
  name, is held to what that one was asked: to each, where more than one was, or may have been, the unit of that name.
- **What a value is of**: a unit's own `pipeline`, that unit; a film's `scenes`, its scenes; `shots`, the
  shots under the level that says it. A unit that a nearer file speaks for is of that one, and not of the
  value above. Each unit is judged by what it runs before and after.
- **As much**: the new pipeline has every stage the old one has. At every stage where a person is asked, by a
  review or because the stage is kept for them, it asks as much, and what waited for that stage waits for it
  still. A review that only the agent gives, or that nobody the engine can name does, is less than a
  person's. A stage that only the new one has waits for each stage a person is asked at, or comes before it:
  what it does cannot be told, so it is never done beside what a person has yet to see. It is told by what the two
  pipelines declare once inherited, and never by their names, so one of the library's is judged as the
  engine's are.
- **What is no file is not read.** A `pipeline.yaml` or a manifest that is no regular file, or is longer than
  1 MiB, cannot be read. Nothing is waited for to find it out.
- **What cannot be told is not as much**: an id that names none, a
  file that cannot be read, a pipeline defined in the text of a `pipeline.yaml`, two manifests of one id in a
  folder, on either side.
- **A declaration taken away is a change to what is then in force**: the level above, or the default.
- **The keys, and not the file.** The rest of a `pipeline.yaml`, such as `models`, stays the agent's to write.
- **A manifest is judged by the units that read it.** The agent writes, moves or deletes one freely while no
  unit under way runs it, or while each that does is asked as much.
- **One rule, at every door.** One judge (`studio/runtime/src/pipeline/who-decides.ts`) reads the library as
  it is and as it would be, and compares each unit with itself. The control's route, the file routes, the
  tools' writes and the history, whoever calls it, ask it (`studio/contracts/src/who-decides.mjs`), of all the files of one
  request together. Two requests at once are judged as one after the other, in one process of the engine or in two: a file
  that says who decides is told of as a move of the library is, and is given its name only while nothing else was
  told of since it was judged. Where no judge was given to a process, the agent changes none of this there.
- **A pipeline named for one call**, in `POST …/execute` or `vpr --pipeline`, is the unit's own, or for the
  agent one that asks as much. `vpr status`, `takes` and `validate` write nothing and take any; `vpr resolve`
  keeps a snapshot of what it resolved, so it is held as `run` is. A person names any.
- **The refusal says what a person can do**: which unit, which stage, and that the change is theirs to make in
  the studio. Sergio proposes it, and says so.

### The control's route

- `GET …/control` says, of each value, the pipeline in force, the level and the file that say it, or that it
  is the default; whether it cannot be read, or is defined in the file's own text; and `underWay`, so that a
  client knows before it asks which choices are a person's. `unjudged` names the first unit under way whose
  asking cannot be told as things are, with why, in the refusal's own words: the agent is refused every change
  of that value until it is put right.
- `PUT …/control` takes `expected`, the `revision` last read: `409 revision-conflict`, with what is there now,
  when who decides moved meanwhile, here or at a level above. It refuses an id that names no pipeline of that
  level (`422 no-pipeline`), and never writes over a file that cannot be read (`409 unreadable`) nor over a
  pipeline defined in the file's text (`409 inline`), whoever asks. A value that is no id is replaced or taken
  away.
- A manifest that cannot be read keeps no person from choosing: `warnings` says which it is.

### A list of its own

These files are not in the list of a person's records (`PERSONS_RECORDS`). That list holds a file whole, by its
name, always; this rule turns on what the file would say and on whether work is under way.

## A series' episode

It is held as a film's shot is, by the same judge and at the same ways in: its own `pipeline.yaml`, its series'
and its channel's, and the manifests they lead to. It has no control's route: its status says who accepts each
stage (`acceptance`, ADR-0126), and a person changes the file. Who decides on its layout sheet is the settings' `sheet`, held by
[ADR-0140](0140-who-may-change-who-reviews-a-layout-sheet.md).

## Costs, and who loses something

- **For the agent it only goes one way.** Having asked for more on a film under way, it cannot go back by
  itself.
- Asking a person less on work under way takes a person's click.
- An agent's workflow that lowered the control in the middle of a film is refused, and says it to a person.
- `vpr --pipeline`, run by the agent, is refused a pipeline that asks less than the unit's own. A terminal that
  holds no operator key is the agent's.
- A person is refused, by the control's route, an id that names no pipeline that anything the value is of can
  run, and one the engine has for another level: a film told to run a shot's pipeline has none of its stages.
  Both were written before. So are they refused a change of a value that the file defines in its own text, or of
  a file that does not parse, which was replaced before. The file itself is theirs to write.
- Beside a unit set aside whose journal cannot be read, the agent has no unit asked less than that one was, by
  whatever name: which unit it was is not known. A person does, or mends the journal or takes it away.
- The agent adds no stage beside one that a person is asked at, and drops none, on work under way, though it may
  mean no harm by it: a person makes that change.
- `GET …/control` reads the manifests of every unit a value is of, and not only the declarations. Each
  `pipelines/` folder is read once in a request, and a pipeline is resolved once for the units that read the
  same folders, so a film costs by its scenes and not by its shots. A journal is read for this only where a
  unit cannot be told.
- `POST …/episodes/:episode/init` no longer takes `pipeline`, which it did nothing with.
- A unit under way that the agent brings back from where no unit is read is refused to it: what it was asked
  there is not known. A person brings it back.

## Who has to act

- `PUT …/control` answers a person `422 no-pipeline`, `409 inline`, `409 unreadable`, `409 value-in-use` and `409
  revision-conflict`,
  which a client shows.
- A client that offers a change of who decides reads `values` first: `declared` is null for a value the file
  defines in its own text or that cannot be read, as it is for one that is not declared, and only `state`
  tells them apart. It offers no change where `state` is not `named`, and for the agent none to ask less where
  `underWay` is true.

## Limits

- A unit set aside is held where it is kept, and not to what is said above it there: brought back, it runs what is
  in force where it is put, and the person who brings it back sees that in the control. A unit
  made anew is a new unit: it is held to an earlier one of its name only where the engine finds that one beside it.
- Between two processes of the engine nothing is waited for: that two changes are judged one after the other
  supposes that a process, once it has told of its write, makes it before the other has judged its own; where
  that fails, both changes are made.
- What an agent with a shell can write is not held by this step, as ADR-0073 says of the studio's files.
  Holding it needs the choice signed by the person, which is a later step.
- The level a library's own pipeline is for is told by the engine's that it extends. One that extends none is
  taken at its word.
- Who decides is compared by stages. That a stage says it does something else than before is not judged.
