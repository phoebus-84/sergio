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
  A file that cannot be read, or a value that is neither of the two, has a person review.
- **Each episode is compared with itself**, by the judge of ADR-0136, which reads the library as it is and as it
  would be. So an episode moved to another series, a series set aside, a file kept through a link and two changes
  at once are held as they are there, and **under way** means what it means there: a journal that cannot be read
  counts.
- **An episode's own settings say nothing of it**, and stay the agent's. A film has no layout sheet.
- **One question of what the settings say.** The mode and the budget, a person's at any time, are asked of a change by
  one function (`studio/contracts/src/settings-said.mjs`), at the doors, in the history and at the file routes. A
  `settings.yaml` in a folder that is no level's is held to its own text, of the mode as of the budget: it is a
  level's again when its folder is. A series stays under the mode it is under, wherever the agent moves it.

### The route

`GET` and `PUT …/sheet-approval`, of a channel and of a series, in the place of a file to write by hand.

- `GET` says what is in force, the level and the file that say it or that it is the default, what this level's own
  file says, and how many of the episodes it reaches are under way. `agent` says whether the agent may have `auto`
  in force there now and, if not, why: how many episodes are under way, and not which.
- `PUT` takes `approval`, null to take it away, and `expected`, the `revision` last read: `409 revision-conflict`,
  with what is there now, when it moved meanwhile, here or at the channel. It writes the file of this level alone and
  changes no other value of it; `409 unreadable` and `409 value-in-use` as `PUT …/control` answers them. The agent is
  refused in the words `GET` said.
- The change is a line of the level's own journal, with its undo, as of any file of it.

## Costs, and who loses something

- To have the agent's own reading count on work under way takes a person's click. For the agent it goes one way:
  having asked for a person's review on work under way, it cannot go back by itself.
- A `settings.yaml` that says of this what it said costs nothing more to write. One that says another thing is judged by
  the episodes of the library: 90 ms in one of 1000. A change to `auto` reads the journals of the episodes it reaches, each to its first line that says work was done, and
  stops at the first episode under way. The worst case, 20 series of 50 episodes, none under way, each with a journal
  of 1000 lines, took 0.7 s. `GET` counts, so it reads each of them.
- `agent.mode` in a `settings.yaml` of any folder of a project, and the move of a series under a channel of another mode,
  are a person's.

## Who has to act

- Nobody has to change a file: what the settings say means what it meant.
- A client that offers the choice reads `GET …/sheet-approval`, shows it where `state` is `unreadable` with `problem`,
  and offers the agent's credential nothing where `agent.auto` is false.

## Limits

- It holds who may change the choice. What a review binds, and what an agent's reading is worth, are as before.
- What an agent with a shell can write is not held by this step, as ADR-0073 says of the studio's files.
