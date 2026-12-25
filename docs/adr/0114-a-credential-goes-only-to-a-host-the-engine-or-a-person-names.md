# ADR-0114: A credential goes only to a host the engine names, or a person names in the environment

## Status

Proposed; accepted when the change that implements it is merged. Amends
[ADR-0101](0101-what-a-providers-answer-names-is-fetched-only-as-public.md) (its `api`
of a RunPod machine, and `WLT_API_BASE_URL` read from a `.env`). Builds on
[ADR-0030](0030-secrets-are-environment-only-and-dev-auth-is-explicit.md),
[ADR-0060](0060-disposable-machines-run-batches-on-request.md) and
[ADR-0073](0073-the-operator-chooses-how-far-the-agent-is-held-to-the-tools.md).

## Context

A key is a person's, and is read from the environment. The library is where the agent
works: its files say what is to be made, and which machines there are. Where a key is
sent is a matter of the first kind and not of the second.

## Decision

1. **A provider's credential goes only to a host the engine names in its code, or to one
   a person names in the process's environment.** A file of the library (a machines file,
   a lease, a unit's settings, a record) may repeat one of those, and adds none. A file
   named by the environment, as by `AVG_MACHINES`, is a file all the same.
2. **RunPod's key goes to `api.runpod.io`, or to the host `RUNPOD_API_BASE_URL` names**,
   over `https`. That variable is also the API asked when the machines file names none.
   It is read from the process's environment only, never from a `.env`.
   Another address, in the `api` of a machine or the `endpoint` of a lease, is refused as
   `host-refused`, naming the file, before the key is read and with nothing asked. The
   host is compared whole, with its port. No redirect is followed (ADR-0101).
3. **A lease that names another address is kept, and its machine is not asked after.** The
   person is told that it may still run, to look for it in RunPod's console, and which
   file to delete then; or, for an API of their own, to name it in the variable and stop
   it again.
4. **AWS's credentials are the `aws` CLI's, and go where the CLI sends them.** What a file
   gives it (an id, the name of a key pair or of a profile, a region) is given as a value,
   held to its own shape. One that has not that shape is refused as `refused-argument`, and the CLI is not run.
5. **Atlas's key from the environment goes to Atlas, or to the root the environment
   names.** `WLT_API_BASE_URL` in a `.env` counts for a key of that same `.env` alone;
   beside a key from the environment it is refused, and nothing is asked.
6. **A provider of machines says where its credential goes**: `credentialGoesTo`, its hosts
   and the variable that may name another, or the program that sends it. One that does not
   say is not registered. A test lists the providers and holds each to what it says,
   whatever its block or a lease names.

## Consequences

- Whoever named an API of their own for RunPod in the machines file names it in
  `RUNPOD_API_BASE_URL` too, in the environment Sergio starts with. A machines file that
  names none, or RunPod's own, works as before, and so do the leases it made.
- Whoever has `WLT_API_KEY` in the environment and `WLT_API_BASE_URL` in a `.env` moves
  the second beside the first.
- A client of a new provider takes its address from its own code or from the environment.
- This says where a key is sent, and is no sandbox: what the agent's own process holds, it
  holds (ADR-0073).
- No provider was asked for this change.
