# ADR-0140: Who may change who reviews a layout sheet

## Status

Proposed; accepted when the change that implements it is merged. That it goes by the same middle way as who
decides in a pipeline is the decision of the library's owner. Extends
[ADR-0136](0136-who-may-change-who-decides.md) (who may change who decides), and builds on
[ADR-0073](0073-the-operator-chooses-how-far-the-agent-is-held-to-the-tools.md) and
[ADR-0115](0115-what-a-person-pays-is-set-by-nothing-the-agent-can-write.md) (two values of a `settings.yaml` that
are a person's while the rest of the file is not).

## Context

Before an episode is rendered its layout sheet is read: by a person, or, where `sheet.approval` in the
`settings.yaml` of its series, else of its channel, says `auto`, by the agent alone. It is the one choice of who
decides in an episode that no `pipeline.yaml` holds. ADR-0136 left it to a step of its own. A person had no way to
make the choice but to write the file, and a client none to show it.

## Decision

**A person changes `sheet.approval` at any time. The agent changes it where nothing is under way in the episodes it
reaches, or where a person reviews as much as before. Anything else is refused to it, `403 operator`, and nothing
is written.**

- **Less** is one change: from a person's review to the agent's own reading. It is told by what is in force before
  and after, and not by what the file says: a series' `review` taken away under a channel's `auto` is that change, and
  a channel's `auto` is none for a series that says `review` itself.
- **What is in force** is what the render goes by: the series' settings, else the channel's, else a person's review.
  A file that cannot be read, or a value that is neither of the two, has a person review. A link that leads to nothing
  is no file; one that goes through a file as if it were a folder cannot be read. The render, the judge and the route read it by one function.
- **What is not known is less.** Where it cannot be told what a file would say of it, it is taken as the agent's own
  reading.
- **Each episode is compared with itself**, by the judge of ADR-0136, which reads the library as it is and as it
  would be. So an episode moved to another series, a series set aside, a file kept through a link and two changes
  at once are held as they are there, and **under way** means what it means there: a journal that cannot be read
  counts.
- **What is kept is held by what it is kept with.** In a folder that is no level nothing is read, and its settings hold
  what is in it all the same. Where they are a link, the file it leads to is not held, so a person alone makes the folder
  a level again, or one that is in it, and takes the link away. Nothing leaves a folder whose settings are a link, or say a
  budget, by the agent: a unit there is under that budget ([ADR-0115](0115-what-a-person-pays-is-set-by-nothing-the-agent-can-write.md)).
  The budget of a series or a scene that is read holds the units kept in it too, in a plain folder or under a name that begins
  with `_` or a dot: the agent takes none out. What is a unit is told by its manifest or its journal, by its name where units are, or
  by what it would be.
- **The file that kept settings are read from is held too**, where the folder is under such a name among the levels: to the agent
  it says of the mode and of the budget what it did, whichever way it is changed, and the folder stays where that is seen. Renamed in its place it is, by the agent, only where
  they say no budget: a folder whose settings say one is a person's to move at all (ADR-0115).
- **Who brings a folder back is told what its settings say by then**, where they are read through a link: the answer of the move
  has the mode, the budget and who reviews (`linkedSettings`).
- **An episode's own settings say nothing of it**, and stay the agent's. A film has no layout sheet.
- **One question of what the settings say.** The mode and the budget, a person's at any time, are asked of a change by
  one function (`studio/contracts/src/settings-said.mjs`), at the doors, in the history and at the file routes. A
  `settings.yaml` where no mode is read, a unit's own or that of a folder that is no level, is held to what it says, and
  of the mode, where it says nothing, to what its project's say: what is there may come to be read.
- **The agent moves nothing under a freer mode**: no series, episode, other unit or kept folder goes to where
  `agent.mode` is `free` and was not. A series whose own mode is another than its channel's it does not move at all:
  it does not rename it, set it aside or bring it back. A person does.

### The route

`GET` and `PUT …/sheet-approval`, of a channel and of a series, in the place of a file to write by hand.

- `GET` says what is in force, the level and the file that say it or that it is the default, what this level's own
  file says. `agent` says whether the agent may have `auto` in force there now and, if not, why: that work is under
  way, and not where. That is told by the episodes' journals, which `PUT` does not read to answer: its answer says
  it only to the agent, where `auto` is in force.
- `PUT` takes `approval`, null to take it away, and `expected`, the `revision` last read: `409 revision-conflict`,
  with what is there now, when it moved meanwhile, here or at the channel. It writes the file of this level alone and
  changes no other value of it; `409 unreadable` and `409 value-in-use` as `PUT …/control` answers them. The agent is
  refused in the words `GET` said.
- The change is a line of the level's own journal, with its undo, as of any file of it.

## Costs, and who loses something

- To have the agent's own reading count on work under way takes a person's click. For the agent it goes one way:
  having asked for a person's review on work under way, it cannot go back by itself.
- Whether an episode is under way is told by its journal, read to the first line that says so, and the reading stops at
  the first such episode. Where none is, every journal is read, and the gateway answers nobody meanwhile. In a channel of
  20 series of 50 episodes, each with a quiet journal of 1000 lines:

  | | none under way | the first under way |
  |---|---|---|
  | the agent sets the channel to `auto`, by the route or by the file | 0.67 s | 0.04 s |
  | the agent sets one series to `auto` | 0.15 s | 0.04 s |
  | `GET` of the channel where a person reviews | 0.52 s | 0.02 s |
  | `GET` of a series where a person reviews | 0.04 s | 0.02 s |
  | a person sets the channel, to whichever | under 0.01 s | under 0.01 s |
  | `GET` where `auto` is in force; a write that leaves this value alone | under 0.01 s | under 0.01 s |

- Where what says who decides is read through some links, every change of a file by the agent is judged, whatever the
  file: a pipeline or a manifest through any link, settings through one whose way is no plain one, and any of them of
  a unit set aside. In the same channel the agent's write of a note then took 0.13 s, against 0.015 s in a library
  without such links, where nothing is added. A slower machine takes twice as long.
- To bring back what was set aside with settings read through a link, whatever they say, and to take a unit out of a folder
  that is kept with a budget, or a unit that is kept out of a series or a scene with one, are a person's.
- A folder of notes does not leave a kept folder that has a budget by the agent, as a whole; file by file it does.
- `agent.mode` in a `settings.yaml` of any folder of a project, a move to where the mode is freer, and any move of a series
  whose own mode is another than its channel's, are a person's.

## Who has to act

- Nobody has to change a file: what the settings say means what it meant.
- A client that offers the choice reads `GET …/sheet-approval`, shows it where `state` is `unreadable` with `problem`,
  and offers the agent's credential nothing where `agent.auto` is false.

## Limits

- The file that the settings of a folder kept in a plain folder are read from is not held: a plain folder is not looked in for
  levels. Who brings it back is told what it says.
- A unit that a person moves alone out of its series, or its scene, to be kept is held by no settings where it then lies: where it
  came from is not kept.
- A folder that is kept in a plain folder of a series or a scene with a budget, and has neither manifest nor journal nor the
  name of one set aside, is told from notes only when it would be read as a unit. A manifest that the agent deletes, or gives another name, counts as none:
  that unit is then told by its journal alone.
- It holds who may change the choice. What a review binds, and what an agent's reading is worth, are as before.
- What an agent with a shell can write is not held by this step, as ADR-0073 says of the studio's files.
