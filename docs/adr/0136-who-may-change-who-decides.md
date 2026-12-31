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
  as its journal says. A journal that cannot be read may say so.
- **What a value is of**: a unit's own `pipeline`, that unit; a film's `scenes`, its scenes; `shots`, the
  shots under the level that says it. A unit that a nearer file speaks for is of that one, and not of the
  value above. Each unit is judged by what it runs before and after.
- **As much**: at every stage where a person is asked, by a review or because the stage is kept for them, the
  new pipeline asks as much, and what waited for that stage waits for it still. It is told by what the two
  pipelines declare once inherited, and never by their names, so one of the library's is judged as the
  engine's are.
- **What cannot be told is not as much**: a stage the new pipeline does not have, an id that names none, a
  file that cannot be read, a pipeline defined in the text of a `pipeline.yaml`, two manifests of one id in a
  folder, on either side.
- **A declaration taken away is a change to what is then in force**: the level above, or the default.
- **The keys, and not the file.** The rest of a `pipeline.yaml`, such as `models`, stays the agent's to write.
- **A manifest is judged by the units that read it.** The agent writes, moves or deletes one freely while no
  unit under way runs it, or while each that does is asked as much.
- **One rule, at every door.** One judge (`studio/runtime/src/pipeline/who-decides.ts`) reads the library as
  it is and as it would be, and compares each unit with itself. The control's route, the file routes, the
  tools' writes and the history ask it (`studio/contracts/src/who-decides.mjs`), of all the files of one
  request together. Where no judge was given to a process, the agent changes none of this there.
- **A pipeline named for one call**, in `POST …/execute` or `vpr --pipeline`, is the unit's own, or for the
  agent one that asks as much. A command that only reads takes any. A person names any.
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
  pipeline defined in the file's text (`409 inline`), whoever asks.

### A list of its own

These files are not in the list of a person's records (`PERSONS_RECORDS`). That list holds a file whole, by its
name, always; this rule turns on what the file would say and on whether work is under way.

## A series' episode

Nothing changes there. An episode has no control of its own: its status says who accepts each stage
(`acceptance`, ADR-0126). Who decides on its layout sheet is the settings' `sheet`, and that is where it will
be held, in a step of its own. A pipeline named for one call is judged for an episode too.

## Costs, and who loses something

- **For the agent it only goes one way.** Having asked for more on a film under way, it cannot go back by
  itself.
- Asking a person less on work under way takes a person's click.
- An agent's workflow that lowered the control in the middle of a film is refused, and says it to a person.
- `vpr --pipeline`, run by the agent, is refused a pipeline that asks less than the unit's own. A terminal that
  holds no operator key is the agent's.
- An id that names no pipeline, or one of another level, is refused to a person too, where it was written.
- `GET …/control` reads the manifests of every unit a value is of, and not only the declarations. Each
  `pipelines/` folder is read once in a request, and a pipeline is resolved once for the units that read the
  same folders, so a film costs by its scenes and not by its shots. A journal is read for this only where a
  unit cannot be told.
- `POST …/episodes/:episode/init` no longer takes `pipeline`, which it did nothing with.
- A unit under way that the agent brings back from where no unit is read is refused to it: what it was asked
  there is not known. A person brings it back.

## Who has to act

- A client that offers a change of who decides reads `values` first: `declared` is null for a value the file
  defines in its own text or that cannot be read, as it is for one that is not declared, and only `state`
  tells them apart. It offers no change where `state` is not `named`, and for the agent none to ask less where
  `underWay` is true.

## Limits

- What an agent with a shell can write is not held by this step, as ADR-0073 says of the studio's files.
  Holding it needs the choice signed by the person, which is a later step.
- The level a library's own pipeline is for is told by the engine's that it extends. One that extends none is
  taken at its word.
- Who decides is compared by stages. That a stage says it does something else than before is not judged.
