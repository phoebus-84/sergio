# ADR-0127: In a channel that several people decide in, a decision says whose it is

## Status

Proposed; accepted when the changes that implement it are merged. Builds on
[ADR-0045](0045-a-channel-is-its-own-repository.md),
[ADR-0070](0070-what-is-edited-through-the-gateway-is-journaled.md),
[ADR-0073](0073-the-operator-chooses-how-far-the-agent-is-held-to-the-tools.md),
[ADR-0080](0080-the-stored-review-thread-is-the-contract.md),
[ADR-0115](0115-what-a-person-pays-is-set-by-nothing-the-agent-can-write.md) and
[ADR-0121](0121-a-person-is-a-public-key.md).

## Context

Several people work on copies of one channel. A decision is authenticated with the
operator key of the copy that made it (`receipt.mjs`), so another copy cannot check
it, and nothing says whose it is. Without that key a take said to be a person's is
taken at its word, and so is a layout sheet's approval.

And a person's own decisions stop counting when their operator key is replaced:
stages they approved wait again, takes they chose are not held, and no program said so.

## Decision

1. **A person is a public key** (ADR-0121). The same person on two computers uses
   the same operator key. Another operator key is another person; one brought in from
   somebody else makes one of two, so each keeps their own.
2. **Nothing is other than it was until a channel is shared.** In a channel, or a
   film, that no people list was ever in, every line, decision and answer is what it
   was. There is one thing more, by point 7.
3. **The people list** is one file of the channel, `.people/list.json`, signed whole
   by one owner, with a revision. It is of the channel, its series and their episodes,
   golden references included; a film has its own. Each person accepts a list once, by
   its `id`, which goes with the channel whatever its folder is called. A list that was
   not accepted, or that another person signed, is older than one seen already, or is
   another under a revision seen already, is refused in words, and the last one
   accepted stands. One that asks for later contracts than the program has makes
   nobody trusted: the program is to be updated.
4. **What was accepted is kept beside the operator key**, out of the library, and
   that one is believed: each list by its id and revision, and each channel it was
   seen in by its library, a file for each. Two programs that keep something at once
   so lose nothing of each other's, and the newest revision stands. A list accepted is
   that list wherever it is found; that a channel is shared is said of one library.
   `<library>/.people/accepted.json` has what concerns that library, for the agent's
   tools, which hold no key and are told no path to it. The gateway and `vpr` compare
   the two whenever they read them; where they differ the library's is written again,
   and a person is told. With none beside the key, the library's trusts nobody.
5. **What lets something go on needs proof; what holds back or costs counts until a
   person clears it.** This is said only of what claims to be a person's decision:
   the agent's requests, a policy's approvals, completions and claims are as they were.

   | | Proven | Not proven |
   |---|---|---|
   | An approval, a take that is held, one more try, a sheet's or a reference's approval, a stage taken for the agent | counts | is shown, does nothing, and does not displace what was there before |
   | A rejection, a spec sent back | counts | counts, and is said to be of a decision this copy cannot check; the approval of anybody the channel trusts clears it |

   **Proven** is one of: this copy's own operator key verifies it; somebody the list
   trusts signed it for this list; its maker, trusted, vouched for it. A date proves
   nothing. A program that holds no key cannot tell a receipt of this copy's person
   from another. So it never names another take as chosen than a program with the key
   does: a receipt alone holds the take that stands, and where it would change which
   take that is the program names none and makes nothing over it. The receipt is told
   by the key alone, so a signature beside it that shows nothing changes nothing.
6. **Leaving.** The owner marks a person `left` and signs which of their decisions
   were in the owner's copy and proven then. Those alone let anything go on, whatever
   date another carries; what they rejected still counts. `revoked`, for a key lost
   or taken: none does.
7. **Vouching.** A person signs one list a channel of decisions of theirs that their
   key verifies when they sign it. This is also how a person keeps what they decided
   when they replace their operator key, shared channel or not: `vpr person
   replace-key` holds both keys, says with the new one which decisions the one before
   shows to be theirs, reads that again as any reader will, and only then changes it.
   The one before is kept beside it. What could not be read, or carried over, is said
   by its file and line. A person vouches for at most 10,000 decisions of a channel: with
   more, nothing is changed.
8. **Every reader asks one judge**, `peopleOf` (`contracts/src/people.mjs`), and
   nothing else checks a decision's signature; a test fails on any other.

   | Read | Where |
   |---|---|
   | A stage's review, and which decision governs | `gate-review.mjs` `deriveGateState`, `governingReview`; `journal-review-gate.ts`, `service.ts` `reviewOfFiles` |
   | A chosen take | `takes.mjs` `deriveTakes`; `service.ts`, `runtime/src/execution/spec-hold.ts` |
   | A spec sent back | `spec-hold.mjs` `personsRejection`, `sentBack`, and `requireNotSentBack`, which what builds asks with no key |
   | A layout sheet's review | `sheet-reviews.mjs` `verifySheetReview`; `runtime/src/sheet-review.ts`, `episode/src/sheet-review.ts` |
   | A golden reference and its withdrawal | `series-references.mjs` `verifySeriesReference`; `runtime/src/references.ts`, `vpr reference` |
   | One more try | `retry-grant.ts` `currentRetryGrant` |
   | A stage taken for the agent | `execution-state.mjs` `deriveExecutionState` |
   | The lists of what waits, and `review.answered` | `gateway/src/runtime/reviews.ts` |

9. **What is signed** is `sergio/decision/v1`, a line feed, and one object in the
   canonical form of ADR-0121: `list` (the list's id), `by`, and of the decision
   `stageId`, `decision`, `origin`, `binding`, `at`, `episode`, `note` and `reviewOf`,
   those it has. So it verifies for no other unit, stage, content, verdict or list. A
   stage taken for the agent is signed as a decision `for-agent`, bound to its lease.
   Twenty documents hold the form for programs of others
   (`contracts/fixtures/signed-bytes.json`).
10. **`.people` is a person's**, in a channel, a film and the library, by the same
    doors as a review thread's file: refused to the agent by every route and tool that
    writes, by any name that leads there. Its files are read as plain ones of a bounded
    size: a link, a pipe or one without end is refused. The harnesses' own tools that
    edit files are kept off it too, by the rules `sergio init` writes and the gateway
    gives; a studio folder made before has them once `sergio init` is run again.
11. **No route and no tool signs what a caller gives.** Each signature is of what the
    engine built from what it read. `PUT /api/person`, and all of `vpr person`, ask for
    the operator.
12. **A gateway that starts with another operator key than it had**, or with none,
    starts all the same, and makes one where there is none. It says how many decisions
    of the library do not count then, in its log and by `GET /api/person`, until they
    do. It reads at most 500 units and 64 MB for it, and says when there may be more.
    To know, it keeps the person's public key beside the operator key; of a key that no
    person's key is made of it keeps nothing, since it could be guessed from that.
13. **Where the runtime cannot make a person's key** (Bun before 1.4.5) the studio
    works by the operator key as before, and says why there is none. In a shared
    channel it then trusts only this copy's person.

## Consequences

- An answer says whose a decision is (`who`) only in a shared channel.
- A person who replaces their operator key keeps what they decided. An engine from
  before this change does not read a vouching: there, those decisions read as they did.
- A unit renamed or moved: its approvals stop counting, as they did, since a decision
  names its unit.
- A shared channel whose list is gone is one still: only this copy's person counts
  there, and it is said.
- In a channel whose list nobody here accepted, only this copy's person counts. The
  agent's tools then take no approval, since they hold no key and nothing signed in
  public shows them one.
- A decision of somebody who left that had not reached the owner's copy does not count:
  somebody of the channel decides again.

## What is not there yet

- Nothing makes a list, accepts one or adds to it: no channel can be shared yet.
- Nothing signs a decision for a list, or says on a line whose copy the agent worked on.

## What this does not hold

- `vpr person replace-key` carries over all that the key before shows. If somebody
  else had that key, what they signed with it is among it; the command says so.
- What is beside the operator key is trusted as the key is: a `.next` found there, left
  by a run that was stopped, becomes the operator key when `replace-key` is asked
  again, and a `.replaced-…` is carried over from. Whoever can write there can
  usually read the key.
- A shell is held by none of this. With one, the agent's tools can be made to trust
  somebody they should not: a stranger, or a person who was revoked. The gateway and
  `vpr` go by what is beside the key and do not. In a library where a list that this
  copy's person accepted was already seen, their next reading writes its copy of what
  was accepted right again. In another library of the same person nothing does, and the
  tools go on until a person puts it right. And a channel renamed, with its
  list taken away before anything read it under the new name, is read as not shared.
- In a shared channel, a stage whose take turns on a receipt that the agent's tools
  cannot check stays blocked for them: only a decision that anybody can check would
  end it, and no program makes one yet. Choosing the take again in the studio does
  not. The person's own studio and `vpr` go on.
- A person with more than 10,000 decisions in one channel cannot replace their key,
  also when it was taken by somebody.
- Names that look alike and are not the same letters are two names to the list: a person
  who adds somebody compares their key.
- `vpr` tells a person from the agent as `vpr approve` does: it stops an agent that the
  gateway started, not one that unsets `AVG_HEADLESS` or reads the key's file by a shell.
- The order of a journal's lines after two copies are merged: the last in the file
  governs a stage. A person who left can date a decision earlier.
- What arrives from another copy: its lines, spend, settings and dates, and its series'
  code, which runs in the engine's process. All of it is a stranger's until the step
  that takes it in checks it. A budget or a limit that arrives never raises what this
  copy may spend until a person of this copy says so, and that step has to keep the same
  for `agent.mode: free` and `sheet.approval: auto`.
- A cut's locks are marks in its file, and hold as they did; one taken off in another
  copy is that step's to see.
- Handing a list to another owner. One who loses their key makes another list, and each
  person accepts it and vouches again.
- A review thread says a person's words are a person's, not which person's.
