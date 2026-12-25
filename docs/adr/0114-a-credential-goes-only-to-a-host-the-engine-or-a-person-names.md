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
   Where the runtime loads such files into the environment, `@av/start-environment` finds
   what the `.env` files there name, once, as the process starts, and keeps it as long as
   the process lives. They may name a provider's key, or one of a few settings that name no
   address, change nothing of how a request travels, and choose no program and no folder.
   With any other name there, whatever it is, nothing is sent with a credential, no program
   is run and no tool works (`host-refused`), even if the person set the same variable: the
   refusal names the file, the variable and what to do. It is a list of what may be there
   and not of what may not, since the second has no end. The list is one table in the
   package; its README, and the keys the engine reads, are held to it by a test.
3. **An address a credential may be sent to is read in that one place.** A test reads the
   engine's source and fails on one read elsewhere. Those nothing secret is sent to (the
   voice worker's, ComfyUI's) are listed there.
4. **The four addresses of the engine's own (`RUNPOD_API_BASE_URL`, `WLT_API_BASE_URL`,
   `FAL_BASE_URL`, `AVG_GATEWAY_URL`) are the environment's alone**, on any runtime: the
   engine reads none from a `.env`. Of the last two, which it did read there, one named
   there alone is refused when it is needed. Keys are read from it as before.
5. **RunPod's key goes to `https://api.runpod.io/v2`, or to the address
   `RUNPOD_API_BASE_URL` names**, whole: its host, its port and its path. That variable is
   also the API asked when the machines file names none. Another, in the `api` of a machine
   or the `endpoint` of a lease, is refused before the key is read. No redirect is followed
   (ADR-0101). A lease's credential is one of RunPod's own variables.
6. **A lease that names another address is kept, and its machine is not asked after.** The
   person is told that it may still run, to look for it in the provider's console, and then
   to close the lease with `sergio machines gone <lease>`, which asks nobody and settles
   what was reserved for it. So is one made in another account.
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
   with the file's name. A link counts. The agent is handed the gateway's own word on the
   addresses of point 4 and on what a program loads or whom it believes, also that there is
   none: what is in an agent's environment no file replaces. Pi is started with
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

10. **No sentence says the user or the password an address carries.**

## What is held, and what is not

Held is what the engine's own code sends, and what the gateway starts. A harness a person
starts by hand is theirs: Pi, Claude Code and Codex each have settings of a project folder
that the person is asked to trust, and what those say of the harness, of its login and of
the servers it starts is between the person and it. The engine does not read them. It is
also no sandbox: what the agent's own process holds, it holds (ADR-0073).

## Consequences

- Whoever named an API of their own for RunPod in the machines file names it in
  `RUNPOD_API_BASE_URL` too, path included, in the environment Sergio starts with. A
  machines file that names none, or RunPod's own, works as before, and so do its leases.
- Whoever has `WLT_API_BASE_URL` or `AVG_GATEWAY_URL` in a `.env` moves it to the
  environment.
- In the gateway's Pi a unit's or a studio's `.pi/` (settings, extensions, skills, prompts,
  themes, system prompt) and its `.agents/skills` are not loaded; the person's own in their
  home are, and so is Sergio, which the gateway gives. `AGENTS.md` and `CLAUDE.md` are read
  as before. Pi started by hand in a studio folder is as it was.
- On a runtime that loads such files, a variable a person set and a file names too is
  refused: which of the two it holds cannot be told.
- A provider's client takes its address from its own code or through that one place.
- No provider was asked for this change.
