# ADR-0130: What of a channel travels, and what stays on each machine

## Status

Proposed; accepted when the change that implements it is merged. Builds on
[ADR-0045](0045-a-channel-is-its-own-repository.md) and
[ADR-0114](0114-a-credential-goes-only-to-a-host-the-engine-or-a-person-names.md)
(points 11 to 14). It changes ADR-0045 in one thing: a `.gitignore` that is there is given
the rules it lacks.

## Context

People share a channel by git. Beside the work, a unit's folder holds what the engine keeps
for the machine it runs on: locks, the keys of requests, what a tool is making, the earlier
contents of files. The `.gitignore` of a channel said nothing of them.

## Decision

1. **Each kind of the engine's records says whether it travels**, where the records are listed
   (`RECORD_TRAVELS` in contracts `engine-records.mjs`). A test fails for a kind that says
   neither. The rules a channel has are made from that list (`travels.mjs`), and so is the
   answer to whether a file is of those that stay.

   | What | Travels | Why |
   |---|---|---|
   | The journal of a unit, a series, a channel | yes | its state and its history are read from it |
   | `.people/`: the people list, and what each vouched for (ADR-0127) | yes | by it a copy tells whose a decision is |
   | `journal/turns/` | yes | the whole lists that a line of the journal names the first of |
   | A layout sheet's review, a reference and what it approves | yes | they are decisions |
   | `.revisions/references/*.reference.json/` | yes | by it a still a provider gave stays known as a reference only (ADR-0095) |
   | The rest of `.revisions/` | no | undo is of the machine a change was made on |
   | `.cut/`: the cut's history, a section's record, pieces, a render's lease | no | undo, and what this machine drew |
   | `.cache/`, whole: copies, render caches, an open turn | no | it is made again |
   | `.locks/`, `journal/steps/`, `.making/`, `.requests/`, `.place-jobs/` ([ADR-0137](0137-the-3d-sets-of-a-channels-and-a-series-places.md)) | no | they are of processes of one machine |
   | `journal/agent-session.jsonl` | no | what a person and Sergio said: to share it is a choice of its own |
   | A file half written or half taken away, the lock of a cut being written | no | they live an instant |
   | Pairings and rented machines | no | they are the library's, outside any channel |

   What is no record of the engine's travels: the cut and its record, takes, reviews, settings,
   manifests, specs.
2. **They hold for a unit at any depth**: a channel, a series, an episode, a film, a scene, a
   shot.
3. **`vpr channel init` writes them, and adds them to a `.gitignore` that is there**: after
   every line it has, only those it lacks, and it says which. No line of a person's is changed.
   A rule of theirs below that lets a place back in stands, and is said. With `--commit` the
   file is committed when nothing in it is changed but by the engine, on the disk or staged;
   line ends are git's to write. A rule of a person's that leaves out the work itself, a journal
   or a cut, is said too, and so is a rule of any folder's `.gitignore` that lets a place back
   in. The first commit has none of what stays. What a person had staged of it is taken off the
   index, so that their next commit has none either: the disk is as it was, and the run says
   which, and of which something else was staged. It is the one thing staged that does not stay
   so. Of one that the index alone had, or that could not be compared with the disk, the run
   says so, with the id by which git still has it. A last commit with no files counts as none.
   No command that is printed, nor a commit's words, has a name of a file or a folder in it, the
   channel's own included. A name is said with what is no text, and what is not seen, as escapes.
4. **`vpr channel init <channel> --untrack-local` takes out of git what a channel already has of
   them**, in one commit of that and the rules, and leaves every file on the disk. Without
   `--everyone-told` it writes nothing: it lists the files and says what to tell. It refuses
   where the engine runs no git (ADR-0114), while one of these files is staged, while a rebase,
   a merge or the like is under way, and where no branch is checked out. With no name to commit
   by, nothing is written.
5. **`vpr channel media --check` says when git has some of them**, with the command, and that it
   did not look where git is not run. Its verdict stays that of the media.
6. **The media lock names no media of these places**, and one named by an older lock is not
   asked for.

## What this cannot make safe from one side

A commit that takes files out of git takes them from the disk of whoever pulls it: git does so.
So everyone who has the channel runs `--untrack-local --everyone-told` in their own copy before
they pull; then each keeps their files, and the pull merges by itself, but for two copies with a
`.gitignore` of their own each: git stops at that file, and nothing is lost. The command says it
before it commits, the commit's subject says it, and the media check says it in a copy that has
not run it. Whoever pulls first loses the files that were shared, what undoes a change among
them. They are still in the commits before.

**Nor from the past, on one's own disk.** git does not look after what it ignores. Whoever
checks out a commit or a branch from before and comes back, reverts that commit, or merges a
branch that changed one of the files, has them deleted or overwritten, without a question, and
what changed in them since is in no commit. The command says it before it commits: copy them out
of the channel first.

**The history is not rewritten.** What was shared before, conversations with Sergio included, is
still in the earlier commits and in every clone. To take it out of the history is a person's own
act, outside the engine.

## Limits

- A lock that a run of the engine's left is looked at, and then taken away: in between, a second
  run could take the same one away, and a new git make its own.
- What was staged and is on no disk can be brought back only until git prunes it, two weeks
  later as git is set by itself. A run that is killed after it wrote the index and before it
  spoke has said nothing of it: `git fsck --lost-found` finds it.
- A staged file of over 2 GB is said to be one that cannot be read, and is not compared.
- What is not seen in a name is said as a code, wherever a name is said and never in a file: a
  Persian or a Bengali name with the joiner it is ordinarily written with, some emoji and flags
  read with `\u…` in them. On Windows a whole path in a refusal has each backslash twice.
- Two names that differ only by letters that look alike, or in how an accent is written, look the
  same when they are said.
- Whether that run has ended is known by its process on this machine, also on a disk that two
  machines share.

## Left open

- After a pull a person sees a colleague's change in the history, and cannot take it back from
  there: what it replaced is on the colleague's machine. A cut that comes by a pull is one step.
- A section's file that comes with the media is said not to be current, and is drawn again.
- `.gitignore` is not merged by a union of lines: the order of its rules says what they mean, and
  a line one side took out would come back.
- A decision signed on one machine counts on another as ADR-0127 says: by the channel's people
  list, once a person there has accepted it.
- How two copies of a journal merge beyond a union of lines, numbers of attempts that are the
  same in two copies, a command that syncs, and who may commit.
