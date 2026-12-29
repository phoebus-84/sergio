# ADR-0114: A credential goes only to a host the engine names, or a person names in the environment

## Status

Proposed; accepted when the change that implements it is merged. Amends
[ADR-0101](0101-what-a-providers-answer-names-is-fetched-only-as-public.md) (its `api`
of a RunPod machine, and its addresses read from a `.env`). Builds on
[ADR-0030](0030-secrets-are-environment-only-and-dev-auth-is-explicit.md),
[ADR-0060](0060-disposable-machines-run-batches-on-request.md),
[ADR-0073](0073-the-operator-chooses-how-far-the-agent-is-held-to-the-tools.md) and
[ADR-0075](0075-the-gateway-drives-pi-over-its-rpc.md).

## Context

A key is a person's, and is read from the environment. The library is where the agent
works: its files say what is to be made, and which machines there are. Where a key is
sent is a matter of the first kind and not of the second. A runtime may load files of
the folder it starts in into the environment, so that being in the environment does not
say by itself that a person put it there.

## Decision

1. **A provider's credential goes only to an address the engine names in its code, or to one
   a person names in the environment the process is started with.** A file of the library (a
   machines file, a lease, a unit's settings, a record) may repeat one of those, and adds
   none. A file named by the environment, as by `AVG_MACHINES`, is a file all the same.
2. **What a file of the start folder names is not the person's, but for a short list.**
   `@av/start-environment` finds what the `.env` files there name, once, as the process
   starts, and keeps it as long as the process lives. They may name a provider's key, or one
   of a few settings that name no address, change nothing of how a request travels, and
   choose no program and no folder. With any other name there, whatever it is, nothing leaves
   the process, to a provider, the gateway or the voice worker, and no program is run
   (`host-refused`), even if the person set the same variable: the refusal names the file and
   the variable, never the value, and where to set it. Such a file is plain text: with a `$`,
   a backtick or a `\` anywhere in it, in a comment too, it is refused in the same way, with
   the line. Programs do not agree on what those signs do, nor on where a value and a comment
   end, so no line is exempt. And it is a plain file of at most 64 KB, of UTF-8 text: a
   link, wherever it leads, what is no file, a larger one, and one that cannot be read are
   refused as well, with what it is. Another process may read there what this one cannot, so
   that only no entry at all, or a folder, is nothing. It is one rule on every runtime, one that loads such files or
   not, since a person cannot be told a rule that depends on it.
   The tools that read only what is on this machine still answer: they are listed by name,
   and any other tool is held. What is asked at the start of a session, and not by a tool, is
   held where the gateway's address and its token are taken. It is a list of what may be there
   and not of what may not, since the second has no end. The list is one table in the
   package; its README, and the keys the engine reads, are held to it by a test. What it
   lists, Sergio's tools read from that file by their own reading, the same on every runtime,
   and the environment comes first, under either name of a key that has two. The harness's
   two keys (`OPENAI_API_KEY`, `ANTHROPIC_API_KEY`) may be there, since a person keeps their
   keys in one place, and are left to it. How long a claim holds is not listed: it says how
   long an agent may hold a stage, which a person says to the gateway and to `vpr`.
3. **An address a credential may be sent to is read in that one place.** A test reads the
   engine's source and fails on one read elsewhere. Those nothing secret is sent to (the
   voice worker's, ComfyUI's) are listed there.
4. **The four addresses of the engine's own (`RUNPOD_API_BASE_URL`, `WLT_API_BASE_URL`,
   `FAL_BASE_URL`, `AVG_GATEWAY_URL`) are the environment's alone**, on any runtime: the
   engine reads none from a `.env`. So are `AVG_LIBRARY_ROOT` and `AVG_TTS_WORKER_URL`, a
   folder and an address, and so is any setting not in point 2's table.
5. **RunPod's key goes to `https://api.runpod.io/v2`, or to the address
   `RUNPOD_API_BASE_URL` names**, whole: its host, its port and its path. That variable is
   also the API asked when the machines file names none. Another, in the `api` of a machine
   or the `endpoint` of a lease, is refused before the key is read. No redirect is followed
   (ADR-0101). A lease's credential is one of RunPod's own variables.
6. **A lease that names another address is kept, and its machine is not asked after.** The
   person is told that it may still run, to look for it in the provider's console, and then
   to close the lease with `sergio machines gone <lease>`, which is the operator's alone, by
   the check of `vpr budget <unit> release`. It settles what the operator says was billed, and
   writes it beside what its price until now comes to; or, when they say nothing, that price
   as its reservation allows it (ADR-0115), and never more than was reserved. It is
   refused while the process that rented the machine still runs, or a provider that may be
   asked still has it. The lease goes only once every reservation it names was settled for
   that very machine. So is one made in another account.
7. **AWS's credentials are the `aws` CLI's, and go where the CLI sends them.** What a file
   gives it (an id, the name of a key pair or of a profile, a region) is given as a value of
   its option, held to its own shape, whatever it spells. One that has not that shape is
   refused as `refused-argument`, and the CLI is not run. A call the CLI does not take
   asked AWS nothing, and is no spend.
8. **A provider of machines says where its credential goes**: `credentialGoesTo`, its hosts
   and the variable that may name another, or the program that sends it. One that does not
   say is not registered, nor used. A test lists the providers and holds each to what it
   says, for every field its block has.
9. **The gateway starts an agent only where no file decides what the agent runs or where its
   login goes.** It looks each time, before it starts one: a folder with a `bunfig.toml`, or
   with a `.env` that names what point 2 does not let it, is refused as `AGENT_START_FOLDER`,
   with the file's name. What cannot be judged is such a file, a link among them. It looks at
   the folder the agent starts in, and for Codex, which starts the server of Sergio's tools in
   the library, at the library too. For the engine's own programs the look is what tells the
   person, before anything is started; what holds is how each is started, for as long as a
   session lives and however often an agent starts the server again: **a program of the
   engine's takes no configuration and no program from the folder it starts in, nor from one
   above it.** Not the runtime's configuration: on bun its command says so
   (`@av/start-environment/runtime`: the settings and the environment's files are an empty file
   of the engine's, and where that file is not there nothing starts, and `/health` says what
   puts it back). Not TypeScript's: on Node its loader is told to read no `tsconfig.json`, and
   on bun, which reads TypeScript by itself, there is none. Not a package: each is found from
   the module that asks for it. And not a browser: what is drawn with Remotion is drawn in the
   one Chrome the engine keeps, in its own folder, or in the person's `~/.cache/sergio` where that
   cannot be written (a folder that is theirs alone, or it is not used), or where `SERGIO_BROWSER_DIR` says in the environment; it is given at every
   call; the music check and render take that one, one of Playwright's or the machine's,
   each from a place named whole. A key in the library's `.env` is read by the engine's own
   code, by point 2. The agent is
   handed the gateway's own word on the addresses of point 4, on what Pi and any program load
   or whom they believe, also that there is none: what is in an agent's environment no file
   replaces. Its proxies are the gateway's own, and this machine is asked without one. Pi is started with
   `--no-approve`: what a unit's folder holds for Pi is not loaded, whatever folder above it
   is trusted. What each reads of the folder it starts in, as the gateway starts it:

   | | Read | Held by |
   |---|---|---|
   | Pi, on bun | `bunfig.toml`, the `.env` files | not started where they are |
   | Pi, on any runtime | `.pi/`, `.agents/skills` | `--no-approve`: not loaded |
   | | `AGENTS.md`, `CLAUDE.md` | text for the model, read as before |
   | Claude Code | none of its settings, servers or hooks: no source of settings is given it, and only the gateway's server | as before |
   | Codex | `.codex/config.toml`, in a folder the person trusts in Codex | Codex, whose documentation says it takes no address and no provider from there; the gateway reads back what it says of Sergio's server (ADR-0076) |
   | | `AGENTS.md` | text for the model |
   | Sergio's server, which Claude Code and Codex start in the library, and a tool run apart, on bun | none of `bunfig.toml` and the `.env` files | its command; and nothing is started where they are |
   | The same, on any runtime | no `tsconfig.json`, no package of a `node_modules`, no browser | how the engine loads its code; where its browser is kept |

10. **No sentence says the user or the password an address carries.**
11. **The engine's git, in a channel's repository, runs nothing that repository's settings
    name.** `vpr channel init` is the one that runs git in a library, through one place
    (`studio/runtime/src/library-git.ts`, which a test holds every source to). For each call the
    monitor and the hooks are off, nothing is fetched, and a new repository is made from no
    template. The commit is built of the files' own bytes, in an index of its own, by none of
    git's commands that filter or sign, so that no filter runs, whenever it is named: the
    engine opens each file, following no link, as the one it looked at, and git is handed
    its bytes and no name. Of git's own variables it is handed whose the commit is and where the person's
    settings are, and no other. Each git is waited for ten minutes at the most. It needs git
    2.31.
12. **git is run only in a channel that holds the whole of its repository.** The channel is
    looked at first, and refused before anything is written, with what to do, when: its `.git`
    is a file or a link; anything git would open in it is a link, a pipe or a device; its
    commits, its branches or a part of its objects are kept in another repository or elsewhere,
    by whatever file or setting of its own; its HEAD is neither a commit nor a branch; its ids are of
    another kind than its settings say; git itself refuses it, whose it is or a setting it does
    not know; or another repository is in
    a folder of the channel. The whole of `.git` is walked but `hooks`, `lfs`, `annex` and
    `modules`, which nothing here opens, by the names and kinds its folders list. In `.cache`
    and `node_modules`, a machine's own, nothing is looked at nor committed. A name in `.git`
    that is no text (UTF-8), and that of a folder or a media file of the channel, is refused
    too, as nothing can be looked at by it. Another folder
    that a `.gitignore` leaves out is looked at all the same: what it leaves out is git's to
    say, and git is not asked before the look. A channel that is in a folder of another
    repository gets its own, and that other is not read.
13. **What the engine keeps in a channel's folder is written new, and never through a link**:
    `.gitignore`, `.gitattributes`, the media lock, and the hashes in `.cache`, by `vpr
    channel init` and `vpr channel media` alike. Each is made under a name of its own beside
    its place, and then takes its name. Where one of them, or the folder it is in, is a link
    or no file, the channel is refused before anything is written.
14. **The first commit of a channel holds everything, whenever its repository has none**: what
    the person staged, as they staged it, and every other file git does not ignore, but the
    media not staged that a `.gitignore` kept from before does not leave out, which are named. A
    later one holds the engine's own files alone, and what the person has staged stays staged
    (but, in a first commit, what stays on one machine:
    [ADR-0130](0130-what-of-a-channel-travels.md)). Every run says which of the engine's files
    the last commit does not have. The person's index is held by git's own lock while the commit
    is made, and is written before the branch moves, so that a run that is stopped leaves files
    staged, and never a commit without them there.

## What is held, and what is not

Held is what the engine's own code sends, and what the gateway starts in the library or in a
unit's folder: an agent, the server of Sergio's tools, and a tool a person runs that has a
process of its own (ADR-0093). That tool is started as point 9 says, and not while the
library holds a file of it, so that its run tells the person. What the gateway starts in the folder it
was itself started in is as that folder is: the person chose it. A harness a person
starts by hand is theirs: Pi, Claude Code and Codex each have settings of a project folder
that the person is asked to trust, and what those say of the harness, of its login and of
the servers it starts is between the person and it. The engine does not read them. It is
also no sandbox: what the agent's own process holds, it holds (ADR-0073).

Eleven limits:

- **What the agent is handed, and what it is not.** The gateway looks at the folder, then
  starts the agent. What it hands the agent explicitly, as it has it or as unset, no file of
  the folder replaces, whenever it is written: by what Pi finds its home, its extensions and
  its packages; the folder for temporary files; the addresses of point 4 and those Pi's own
  source sends a login to; what a program loads or whom it believes; and that this machine is
  asked without a proxy. A test holds that list to what the installed Pi reads, so that a new
  variable is judged before it is used. Sergio's own tools look at the folder again as they
  start. Any other name is held by the look alone.
- **What a program compiled by bun 1.2.0 finds in `node_modules`.** It looks for a package it
  does not hold in the `node_modules` of the folder it starts in and of those above. bun 1.4.5
  does not. The gateway does not look for that folder, which a channel may well have.

- **What a person's own git does in a channel.** There git follows the settings of that
  repository, as it does in any other: point 11 is of the git the engine runs.
- **Hooks named in the settings, which a newer git has.** The engine turns them off by event
  and by name. A test holds it where git has them (2.54 and later), at the two events its commands
  come to, and is skipped, in words, where git is older.
- **A folder changed while it is read, on macOS and Windows.** On Linux a folder of the
  channel is held open while a file in it is looked at, opened or written. Node has no such
  way elsewhere: there the folder is looked at before and after.
- **A repository's own folder is looked at once**, before git is run in it, and not again
  while it runs.
- **A library shared by two machines.** Whether a run that left its folder in `.git` has ended
  is known by its process on this machine. Two machines that run `vpr channel init` in one
  channel at one time can, rarely, both go on; git's own locks still hold each file it writes.
- **What git leaves when it is itself stopped.** A run takes away what an earlier one, of this
  machine, left in `.git`, but not a pack git had half written (`objects/pack/tmp_pack_*`, up to
  32 MB): its name does not say whose it is. `git prune` takes it away.
- **Upkeep that prunes at once.** While a person's `git gc --prune=now` runs beside it, git can
  lose an object of a commit being made, as it can of one made by hand.
- **Two media files whose names differ only in how an accent is written.** The lock names one of
  them, and with one staged the other is not named as left out of the commit.
- **A library kept under a folder whose name is no text (UTF-8).** No channel of it is found,
  by that path or through a link to it: `vpr channel` ends with "no such file" or "there is no
  channel", and writes nothing. Rename the folder, and set right any link that led through it.

`sergio init` and `doctor` name a `bunfig.toml`, or a `.env` that names what it may not, in
the studio folder. They warn, and hold nothing.

## Left open

- A run that ends after its machine's lease was closed by hand still gives its own cost in
  its result, and the ledger does not hold that cost: it holds what the lease was closed at.

## Consequences

- Whoever named an API of their own for RunPod in the machines file names it in
  `RUNPOD_API_BASE_URL` too, path included, in the environment Sergio starts with. A
  machines file that names none, or RunPod's own, works as before, and so do its leases.
- Whoever has `AVG_TTS_WORKER_URL` (a voice worker on another machine), `AVG_LIBRARY_ROOT`,
  `WLT_API_BASE_URL`, `AVG_GATEWAY_URL` or any other setting not in the table in a studio's
  `.env` moves it to the environment; [running](../running.md#moving-a-setting-out-of-env)
  says how. Until then no tool that asks anyone or runs a program works, and each says why.
- A comment in a studio's `.env` that holds one of the three signs, such as "it costs $5",
  stops those tools as well, until the sign is taken out: the refusal says the line. A key
  that has one goes in the environment.
- Whoever has `AVG_CLAIM_TTL_MS`, `AVG_AGENT_CLAIM_MAX_TTL_MS`, `FAL_DEFAULT_TIMEOUT_MS` or
  `FAL_MAX_RETRIES` in a studio's `.env` takes it out. The first two go in the environment of
  the gateway and of `vpr`; no tool reads the other two.
- A person's own git filters (git-lfs among them) and their signing do not run in the commit
  `vpr channel init --commit` makes.
- A browser in a studio or library folder is not used by a render nor by the music check. The
  engine's is downloaded by the first render, or beforehand with
  `npm run browser --workspace @av/remotion-composer` in the engine's folder; for music any
  Chrome of the machine does, or the one `STRUDEL_CHROME_PATH` names.
- On bun, neither the `bunfig.toml` of a studio folder nor the person's own in their home is
  read by a program of the engine's.
- Whoever keeps a studio's `.env` as a link to a file elsewhere (a folder of dotfiles, a
  secrets tool) makes it a plain file, or sets the keys in the environment.
- An engine setting added later is in the table, or in the test's list of those that are the
  environment's alone, with the reason.
- In the gateway's Pi a unit's or a studio's `.pi/` (settings, extensions, skills, prompts,
  themes, system prompt) and its `.agents/skills` are not loaded; the person's own in their
  home are, and so is Sergio, which the gateway gives. `AGENTS.md` and `CLAUDE.md` are read
  as before. Pi started by hand in a studio folder is as it was.
- A variable a person set and a file names too is refused: which of the two a runtime holds
  cannot be told.
- A provider's client takes its address from its own code or through that one place.
- No provider was asked for this change.
