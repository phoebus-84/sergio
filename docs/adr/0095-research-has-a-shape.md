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

**A `reference-only` picture never becomes material.** A file is one when any record beside it
says so, whatever another record says of the same file; when its bytes are those of one recorded
anywhere in the project, so that a copy among the assets is caught; or when they are a still a
provider ever gave the project. **While a record of the project cannot be read, no picture
passes**, but one a person's record says is free: nothing says it is not the one that record is
of, and the refusal says which record to mend. Refused, each in one sentence that says why:

- footage brought in, by the tool and by the route;
- the media a channel holds: not offered, not reused;
- the check of where files come from, which names a copy among the assets;
- a cut assembled, edited, written, checked, shown or rendered; an episode's timeline built,
  checked or rendered. A cut that names one already can be edited, to take it out;
- **every tool**, before it starts. One door (`reference-door.ts`) stands around every tool the
  extension registers and is shut by default: each text of a call that names a file, or a folder
  with one in it, is looked at, whatever its parameter is called and whether or not the tool
  asks a model. It is looked for from every unit the call names, wherever it names it: at its top,
  in one item of a list, by its folder. A folder is looked into whole; a list of files (a concat
  list, a playlist) and a numbered name (`x%03d.png`) are looked at file by file; past 20,000
  files, or where a list names what cannot be looked at, the call is refused (a job's is left to
  its own door, below). What may name one all the same is a short list, each with why (`LET_THROUGH`). A
  test reads the parameters from the tools' own definitions and tries them all, so a tool added
  is held with no line written; another calls tools through the registration, and fails when the
  door is taken from it. The names of the call's unit are held before it
  ([ADR-0097](0097-a-unit-is-addressed-by-names-held-in-one-place.md)): one that leads out of the
  library is refused before a file is looked for by it;
- **a job** (`pva_run_job`), at the files it will read. A job hands its texts to globs and to a
  shell, and there is always one more way to spell a name, so the door on its parameters is only
  the first and cheap refusal. The one that holds (`job-references.ts`) comes when the names have
  become files, before a plan, a reservation or a run: each file a unit is sent, each of the
  kit's, and each a list among them names, is tried by its real path and its bytes. There is no
  bound on how many: an episode of 21,000 frames runs, and only what the job will read of it is
  tried. On another machine a unit has those files and no other. **On this machine a job is
  refused when what it reads cannot be said before it runs**, while its channel or film keeps a
  reference-only picture: when the call gives it a text that is none of its declared `inputs`, or
  when it declares no input. The same holds for the texts of a final step, which always runs here,
  and one that reads the folder its results land in is held to what is there. No job is let
  through by name: each the studio ships declares what it reads, and a kit's does so by its
  `inputs`, or by making a text that is no file an enum or a number;
- a character's release, whose files a production shows;
- a preview that would nest an older render, made before the record was: the shot's cut, and the
  one that render was made of, are looked at too.

**As guidance alone, for a style or a subject, it is allowed**, by the owner's decision of
23 December 2026: a reference still, film-grab.com's among them, may guide a generation. In
general it is a reference, and it is refused as material of a cut all the same. Many uses can be
legitimate, and whether a given one is right is the operator's to judge: the still's `terms`, what
its site says of who owns it, are kept with it so that they can. The two sides are told apart by the use the tool's role gives the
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

**Whether a picture may be used is a person's to say, and code holds it.** What Sergio saves is
always `reference-only`; a record is valid as `free` only when a person set it (`useSetBy`). Only
a person changes a record's `use`. The gateway's file routes refuse the agent's credential any
change of a record, `403 operator`: written, made, uploaded, moved, deleted or restored, alone or
in a folder. `replace` changes what a record says and never which picture it is of, and keeps
what it is not given.

**What a provider of stills gave stays `reference-only` for good**, whoever asks and whatever its
record says later: the records a record was before are kept with every change (ADR-0084), and are
read with it. So **whatever frees kept versions must leave those of `references/*.reference.json`**:
removing them would make such a still forgotten once its record is changed or gone.

**Stills are found by `@av/reference-stills`**, which knows nothing of the studio: a provider
is searched by words, film, director, cinematographer, year or genre, and one still is saved
only from the hosts its provider names, at the pace the provider sets. A provider whose terms,
robots file, search, pages or hosts nobody has verified is declared `unverified` and is never
asked. film-grab.com was such a one; [what was found](#film-grabcom-as-read-on-23-december-2026)
is below, and it is asked since ([#339](https://github.com/phoebus-84/sergio/issues/339)).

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

### film-grab.com, as read on 23 December 2026

A site of some 4,200 films, each a page with its credits and a gallery, kept by one person. Read
with 26 requests, three of them for pictures, none of which was kept.

| Question | What was found | Where |
|---|---|---|
| Its terms | **There is no page of terms.** The site's own list of its pages has none, and `/terms/` is `404`. The privacy policy is about advertising. Nothing read forbids a program, a search or saving a still. | `/wp-json/wp/v2/pages`, `/terms/`, `/privacy-policy/`, `/contact/`, `/patreon/` |
| Its robots file | For every agent: `/wp-admin/` is disallowed, but for `admin-ajax.php`. No pace is asked. No page read carries a mark against machines (`noai`, a TDM reservation); the interface's answers say `noindex`, and nothing here indexes them. | `/robots.txt`, `/.well-known/tdmrep.json` (`404`) |
| Who owns the stills | Not the site, which says so: "The images are presented under fair use, for education and reference purposes only. I don't sell anything on the site, as I know I don't own the imagery." The foot of each page: "Fair Dealing for Educational and Research purposes". | `/about/` |
| How it is searched | By the interface WordPress gives, which answers without a key. `search` looks for words in a film's title and text, which is its credits: so by film, director, cinematographer and year. A genre is one of its categories, by number. **Nothing says what is seen in a still.** | `/wp-json/wp/v2/posts`, `/wp-json/wp/v2/categories`, `/browse-by-category/genre/` |
| What it answers | A search, a list of films; a film, `/posts/<number>`. The title is a field; `Director:`, `Director of Photography:` and `Year:` are lines of the page's HTML, any of which may be missing; then the gallery, a link to each picture around a small one of it, **the first 65 at most**. | the same, 44 films looked at, put there from 2010 to 2026 |
| Its pictures | All from `film-grab.com` itself, under `/wp-content/uploads/photo-gallery/`; small ones in `thumb/`, 500 pixels at most. The three opened were JPEG, 853×480, 1436×1080 and 1920×1036, some 200 kB each. | some 2,400 links |

What follows from it, in `packages/reference-stills/src/film-grab.ts`:

- **It is asked.** One search is one request, of ten films at most, and what it answers is held to
  the credits asked for, since the site finds a word anywhere: the whole words of one person's
  name, in order, two names joined by "and" or "&" alike, an apostrophe or none. When none of the
  films it answered has them, or one could not be read, the answer says so. Saving a still reads its film's page
  again and downloads that one picture. Nothing is followed, listed ahead or fetched to be ready.
- **One request a second**, since its robots file names no pace. It is the provider's own
  (`minIntervalMs`) and holds a search, a page, a picture, a retry and a redirect. The site is
  asked one thing at a time, and the second is counted from when the request before was answered or
  failed, so that at the site it can only be longer; whoever uses the package can only make it
  slower. It is one for a process: two processes each keep their own.
- **What it answers is a stranger's.** A search and a page are asked of `film-grab.com` alone, over
  https, at every redirect, as a picture is, and only where that name leads to a public address
  ([ADR-0100](0100-what-the-archives-are-asked-goes-only-where-the-provider-says.md)); no more than 4 MB of an answer is read, where the
  largest seen is under 1 MB; a title or a name is given with no markup and no control character;
  and a page made to be slow to read is not.
- **It is not searched by `words`**, and the answer says they were not looked at.
- Each still keeps both of the site's sentences on who owns it as its `terms`, and its film's page.
- The stills past a page's 65 are behind the site's own viewer (`admin-ajax.php`), which is not
  asked: a person opens the page.
- **A series' episode and a film's shot are served alike**: the same search, the same record, the
  same refusal as material.

**What the site says of itself is worth a person's thought.** Its About page has "Scraped" and "AI
anything" among what the site is not, and its author writes that they refuse to use AI or bots. That
describes the site and is no term for who reads it, so it does not stop a person's search. Nor does
it stop a still from guiding a generated picture, as decided above: the operator is told what the
site says here, and by the two sentences each still keeps, and judges the use.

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
- **This is a door, not a sandbox.** It holds Sergio's tools and the gateway's routes. **It does
  not hold a shell**: an agent that has one can read any file of the library, a reference still
  included. Claude Code and Codex have one by default, and a kit job's command run on this machine
  is one. What a file a tool
  reads names in its turn (a Blender script, a configuration a job is sent) is not looked into,
  but for a list of files. Nor is a path written inside a job's own command or its kit's script,
  which here has the whole disk. `approvedLocalShell`, without which a library's job does not run
  here (ADR-0060), is the agent's word that it asked the operator: nothing checks it.
- **The host's own tools do not pass the door.** Claude Code, Codex and Pi have a write, an edit
  and a shell of their own. With them an agent can copy a picture, forge a record or delete one.
  Where the host asks first, its write and its edit are refused research's records, sources' and
  their earlier versions among them: by permission rules for Claude Code, in a studio folder and in
  the gateway's sessions, and by the extension's guard for Pi. A studio folder made before has the
  rules when `sergio init` runs again. **Codex has no such rule, and no host's shell is held**: an
  agent with a shell can write, move or delete a record, or run FFmpeg by hand. The turn's history
  says what it changed (ADR-0090).
- **Who can make the history of a record go**, and with it the memory that a still was a
  provider's: a person who deletes the record's level, or its versions, with the operator's
  credential, which is their decision; and a shell. Deleting the record alone does not: what it
  said is kept. The studio's tools and the agent's credential do neither.
- **The agent may rename a level.** A series, an episode, a scene or a shot takes its records with
  it as they were. It may not delete one that holds a record, nor move it to where no level is.
- An older render whose files were replaced since is known by neither the cut nor the files it
  was made of: a preview may nest it, a final render never does.
- One broken record stops a project's pictures until it is mended. That is the price of the rule.
- A voice given a text with a citation in it reads it: the skills keep them out of spoken words.

**Left open:**

- **Who asks film-grab.com is told by the tool's `User-Agent`**, which names this project, as every
  provider of `@av/archive-media` is told. Its author has not been written to.
- **Some films film-grab.com has are not found by a name it writes another way**, and the answer says
  that none matched: one of two people who share a surname written once ("Joel & Ethan Coen", asked
  "Joel Coen"), initials with no point between them ("JJ Abrams" for "J.J. Abrams"), a surname
  given first. Two people joined by "with" are read as one.
- **The words sent to it are looser than what is asked**: the last "s" of a title's words is left
  out, since it may have an apostrophe before it ("Paris Texas" is sent as "Pari Texa"). What comes
  back is held to the whole title. It was not tried on the live site.
- **A person's own approval of a library job's shell.** Today it is a word in the agent's call.
  Holding it to a person, by the operator's signature on the declaration's hash, is a step of its
  own.
- **A job's files are tried by their path, and opened again later by the run.** An input replaced
  in between is not tried again. It takes a write at that moment, by a shell or through the
  gateway with its token.
- **Another project's still, named by an absolute glob that a job's command expands**, passes when
  the job's own channel or film keeps no reference: only its own project is asked whether what it
  reads must be known.
- **A record kept at a channel's or a series' own level is in no history.** Those folders are no
  unit and have no journal, so what a record replaced is kept in `.revisions/` and can be put back
  by its level's file routes, while the History of the application says nothing of it. An episode's
  record, and one at any level of a film, has its line and its undo.
