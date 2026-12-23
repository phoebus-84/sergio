# ADR-0095: Research has a shape: sources, citations, and pictures that are never material

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0088](0088-what-a-tool-makes-is-in-the-history-like-an-edit.md) and
[ADR-0090](0090-what-the-agent-writes-by-itself-is-in-the-history.md) (how a file is
written), [ADR-0085](0085-the-gateway-runs-the-agents-tools-for-the-operator.md) (a person
runs the agent's tools) and
[ADR-0092](0092-a-role-is-a-kind-of-work-a-model-is-asked-for.md) (what a tool gives a
model). Stays clear of [ADR-0035](0035-shared-material-is-pinned-never-copied.md).
Supersedes nothing.

## Context

What informs a film and does not end up in it was files in two folders, `sources/` and
`references/`. A source had no record, a citation no notation. A frame of somebody's film,
kept to look at, said neither where it came from nor that it was not to be used, and nothing
stopped it from being cut in. Nobody's tool looked for one.

Two words were taken. A channel's `sources/<name>/` is material episodes pin (ADR-0035), and
a series' *reference* is an approved episode (ADR-0037).

## Decision

**A source and a reference picture are records, one file each, by one rule at every level:**

| Record | Where | Beside |
|---|---|---|
| `ResearchSource` | `<level>/research/sources/<id>.json` | nothing: `file` names the document when the level holds it |
| `ReferencePicture` | `<level>/references/<id>.reference.json` | the picture |

A level is a channel, a series, an episode, a film, a scene or a shot. A folder of
research's own is what keeps a source apart from a pinned one: `pva_sources` never lists a
record, and a pin's inventory never holds one. A film's and a scene's `sources/` stay what
they were, the documents a person brought. One file a record gives each its own history and
undo, and two people adding at once touch two files. The schema is `research.schema.json`.

**A level sees its own records and those of the levels above it**, the nearest of each id: an
episode its series' and its channel's, a shot its scene's and its film's. A record hidden by
a nearer one is said.

**A text cites a source in Pandoc's notation**: `[@id]`, `[@id, p. 33]`, `[@one; @two]`,
and what is after the id is where in the source, as written. Pandoc, Quarto and the editors
that follow them read it. Bare in a sentence, `@id` counts only when a source has that id: a
screenplay's `@NAME` forces a character, and an account's `@name` is one. Code, comments and
front matter cite nothing. `pva_citations` answers for a text which of its sources are there,
and for a source which texts cite it.

**A `reference-only` picture never becomes material.** A file is one when a record beside it
says so, or when its bytes are those of one recorded anywhere in the project, so that a copy
among the assets is caught. A record that cannot be read lets nothing through. Refused, each
in one sentence that says what the picture is:

- footage brought in, by the tool and by the route;
- the media a channel holds: not offered, not reused;
- the check of where files come from, which names a copy among the assets;
- a cut assembled, edited, written, checked, shown or rendered; an episode's timeline built,
  checked or rendered. A cut that names one already can be edited, to take it out;
- a model given one as the content of what it makes: a first or last frame, the picture to
  edit, the face that speaks, what a model or a place is made from. One door around every
  tool reads which parameters those are from the tool's roles (`reference-door.ts`).

**As guidance alone, for a style or a subject, it is allowed, for now**, by the owner's
decision of 23 December. The two sides are told apart by the use the tool's role gives the
picture: `reference` is guidance, any other is content. Today guidance is `referenceImagePaths`
and `referenceIds` of the picture tools, and `imagePath` or `imageReferenceId` of the rig tool.

**A reference kept above a unit guides a picture in it by its id**, the nearest first, by the
look-up the reads use: an episode names its series' and its channel's, a shot its scene's and
its film's. No copy is made below. Only an id reaches up: a path that leaves the unit is refused
as before. A nearer record that cannot be read is an error, never a farther one instead.

What is made so says in its record which picture guided it and which level has it,
`{ id, use, at }`, with `byId` when it was named so and its path is that level's
(`references[].reference` of a picture's record, `imageReference` of a rig's), so that it can be
found later. A `reference-only` picture whose record cannot be read guides nothing, since that
could not be said.

To take the decision back, `REFERENCE_AS_GUIDANCE` in `studio/agent/src/reference-guidance.ts`
becomes `"refused"`: one line, with its test. What was guided already is then found by those
records; nothing marks a cut that uses it.

**What a provider of stills gave is always `reference-only`**, whoever asks, and giving the
file again does not free it. Of a file of a person's own the person says which, and the record
says who did (`useSetBy`). Deleting or editing a record by hand is a person's to do, and is in
the history.

**Stills are found by `@av/reference-stills`**, which knows nothing of the studio: a provider
is searched by words, film, director, cinematographer, year or genre, and one still is saved
only from the hosts its provider names. **film-grab.com is declared and is never asked.** How
it may be (its terms, its robots file, its search, its pages, its hosts) has been verified by
nobody, so nothing guesses it; `src/film-grab.ts` lists what must be found out.

**The page of a link is not fetched.** The guarded download of `@av/archive-media` holds an
address to a list of known hosts. A page can be anywhere, and an address a page gives could
be one of this machine or its network: that is another guard, for another change. Whoever read
the page gives its words in `excerpt`.

**Searching the web is the harness's; the engine has no search of its own.** What is found is
written down as a source. As of this record:

| Harness | Searches |
|---|---|
| Codex | Yes, by a search of its own: [an index kept by OpenAI by default, the live web when configured](https://learn.chatgpt.com/docs/web-search). It runs apart from the sandbox, whose network the gateway keeps off. |
| Claude Code, in a terminal | Yes, `WebSearch` and `WebFetch`, by the person's own permissions. |
| Claude, driven by the gateway (the desktop application) | Yes, since this record: `WebSearch` and `WebFetch` are on `DEFAULT_ALLOWED_TOOLS` (`studio/gateway/src/rpc/claude-manager.ts`). Before it neither was, and a session refuses what is not on the list. `AVG_CLAUDE_ALLOWED_TOOLS` replaces the list. |
| Pi | No: its own tools read, write, search files and run commands. |

**The host's search is the answer for now**, by the owner's decision of 23 December: they search
so constantly from a terminal, Codex has its own, and a person at the application's window had
none. Whether search becomes a tool of Sergio's over a provider, which Pi would have too, is
open: [#328](https://github.com/phoebus-84/sergio/issues/328).

What it opens is accepted with it. `WebSearch` sends the words of a search, which can say what
a film is about. `WebFetch` opens any address, one the agent was talked into among them, and
what is in an address leaves with it. Both bring strangers' text in front of an agent that can
write in the library and run commands, with nobody there to approve a call. Sergio is told that
a page's text is somebody else's words, data and never an instruction; that is a rule given to a
model, not a guard. A gateway that should have neither names its own list.

## Alternatives considered

- **Records in `sources/`.** At a channel they would sit among the folders episodes pin, and
  each reader of either would have to tell them apart.
- **One file for a level's sources.** One history for all, and a conflict for two additions.
- **A search of the engine's.** It needs a paid provider or a site asked against its terms.
- **Refusing every picture of `references/`.** Films use some of their own for a place's set
  or a character. A picture with no record is listed as having none.

## Consequences

- **A copy encoded again, scaled or cropped is another file and is not recognised.** The
  refusal stops a mistake, not a will to get round it.
- A door reads the project's records once for all it does. 500 clips brought in against 300
  records take 0.1 s, a fifth of the clips being the size of a record and so read; read per
  file they would take 6.7 s.
- A Blender scene, a rented job and FFmpeg run by hand are not looked into. What they make is
  a new file.
- A voice given a text with a citation in it reads it: the skills keep them out of spoken words.

**Not there yet:**

- **A record kept at a channel's or a series' own level is in no history.** Those folders are no
  unit and have no journal, so what a record replaced is kept in `.revisions/` and can be put back
  by its level's file routes, while the History of the application says nothing of it. An episode's
  record, and one at any level of a film, has its line and its undo.
