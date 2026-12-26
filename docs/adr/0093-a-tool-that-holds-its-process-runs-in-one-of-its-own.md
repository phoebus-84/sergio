# ADR-0093: A tool that holds its process runs in one of its own

## Status

Proposed; accepted when the change that implements it is merged. Amends
[ADR-0085](0085-the-gateway-runs-the-agents-tools-for-the-operator.md): not every tool the
operator runs is called in the gateway's process. Builds on
[ADR-0048](0048-tools-written-once-served-to-any-harness.md) (a tool is written once),
[ADR-0074](0074-an-integration-describes-itself-and-is-handed-the-studios-services.md) and
[ADR-0088](0088-what-a-tool-makes-is-in-the-history-like-an-edit.md) (how what it makes gets
in its unit).

## Context

The gateway runs the agent's tools for a person in its own process. Three of them hold that
process while they work: `pva_synthesize_sound` computes a sound in one go,
`pva_stitch_video_clips` and `pva_render_graphics` wait for FFmpeg with `spawnSync`. Meanwhile
the gateway answers no route, says no event and hears no stop, so they were left out of the
list, and a person could make no sound effect from the application.

A fourth, `pva_music_render`, was on the list and holds it as long. Once Chrome has played
the piece, levelling, measuring and encoding it go on with nothing between them: 1.4 s for a
minute of music, 2.7 s for three, 13.9 s for the fifteen a render may last, and each stem
again.

`pva_render_terminal` and `pva_blender_create_scene` were left out for more than that: they
run commands, or a script, that would inherit the gateway's environment, its token with it.

## Decision

- **A tool says it, around its one definition.** `runsApart({ why, keys, env, memoryMb },
  tool)` (`studio/agent/src/apart.ts`) where it is registered; an integration's tool says
  `apart` in its description. Nothing else of the tool changes, and there is no second one.
- **The gateway runs such a tool in a process started for the run**
  (`studio/agent/mcp/apart.ts`). It loads the same extension in the same host, and calls the
  tool by the same function (`openOperatorTools`), in the same run context. The address's
  unit, the schema and the `409` are decided before, in the gateway, so that what is refused
  starts no process. What the tool says, each file it changes, what it keeps or loses and its
  answer come back over a channel, as they happen: the run, its events and its `tool-run` line
  are made of them as of any run's. Files and
  kept versions were already safe between processes: the agent's is another. What it says is
  cut in its own process to what the gateway keeps (`mcp/answer-size.mjs`, one function for
  both), since reading a hundred megabytes would hold the gateway for most of a second.
  The library's place on the machine is taken out first, and a part of an answer that is no
  part is said in its place, there as in the gateway: a run is the same, byte for byte.
  Details that JSON does not carry (a BigInt, a cycle) come as null, as they do from a tool
  run in the gateway.
- **Pi and the MCP server do not.** Each serves one agent, which waits for the very answer
  the tool is computing. Pi calls the `execute` itself. The MCP server says no heartbeat and
  hears no cancel while such a tool works, as before; it can call the same runner if that
  comes to matter.
- **Its environment is made for it, not the gateway's less some names.** What every program
  needs (where programs are, a home, a temporary folder, a language), the library, the
  settings the tool named in `env`, and the keys it named in `keys`, read as the studio reads
  them. Never the gateway's token, the place of the operator's key or the studio's file of
  keys, whoever declares them: the run is refused. An integration's tool has its integration's
  declared keys. What the tool starts inherits this and no more. **It is no
  sandbox.** The process is the same user's: it reads that user's files, the key files among
  them, and the gateway itself is within its reach. On Linux `/proc/<pid>/environ` gives the
  environment the gateway was started with, a token in it included, whatever the gateway
  removes from it later, and its memory can be read where the system lets one process trace
  another. So this keeps a credential from being passed on by accident, to a program or a
  log; it does not keep it from code that looks for it. That needs another user or a sandbox,
  which is a step of its own.
- **It ends with all it started.** The process leads a group. When the run is over, the group
  and every process under it are killed, so that a run leaves nothing at work (but see the
  consequences, for one that dies by itself).
- **A stop has a bound: 3 s**, and 8 s for a run that is putting files in its unit, which is
  not cut in two; one that said so less than a second ago still is, for between two files it
  holds none. The tool is told first, by its signal, and one that listens ends in its own
  words, as in the gateway. One that does not, because it computes or waits for a program, is
  killed with what it started; the run is `cancelled`, and its answer and its line name what
  it had put in the unit (`partial`). One that had not begun is ended at once.
- **A process that dies is a run that failed**, which says how: out of memory (and of how
  much, when the tool declares it), ended by a signal, or, of an error
  nobody caught, that error, which the process tells before it ends. Of one that only
  ends, its code: what it printed is in the gateway's log and in no record, for a tool may
  print what is not to be kept. The gateway goes on.
- **A gateway that stops ends them all.** One that is killed cannot: a thread of each run
  looks twice a second whether the gateway is there, whatever the tool does, and ends its run
  when it is not.
- **Two at once; the next waits**, says so in its updates, and is stopped at once if asked
  while it waits. Each may take every processor, and some 250 MB before its tool begins. It
  waits rather than being refused because a person starts several sounds in a row and wants
  them all.

### What a person may launch now

`pva_synthesize_sound`, `pva_stitch_video_clips` and `pva_render_graphics`; and
`pva_music_render`, as before, now apart.

Still out, each with its reason in `LEFT_OUT`:

- `pva_render_terminal`. That it blocks is no longer a reason. What it can reach still is: its
  environment would be clean, but a shell of the user's can read the gateway's, and the key
  files. Its commands come with the request and are typed in a real terminal of the user's: they are no
  file of the unit that can be read first. Its `tapePath` and `sceneId` can lead out of the
  unit, and it writes at the final names, with nothing kept.
- `pva_blender_create_scene`. It runs a script with all that Python can do, and as above a
  clean environment does not keep the gateway's credentials from one that looks for them.
  And Blender writes the scene at its final place, outside [ADR-0088](0088-what-a-tool-makes-is-in-the-history-like-an-edit.md):
  no line says it, and a run that is stopped leaves half of one. Making it elsewhere and
  moving it, as `pva_blender_render` does with pictures, may break a scene that names files
  by where they were; that is to be tried with Blender at hand. It should run apart then.
- `pva_register_take` and `pva_release_model`, as ADR-0085 says.

### How it is held that the gateway answers

A test times a health answer and an event to a client, with nothing running and then while a
tool holds a processor, in the same run, and compares the two: never a time by itself. On
four processors the ratio was 0.9 to 1.1; with eight more programs each holding a processor,
1.7 to 1.9 for health and 1.0 to 3.2 for an event.

Those are medians, and a median does not see the gateway held once. So the longest it is held
at once is measured too, from before a run's process is started to after its end, against the
longest while a client reads on and an ordinary program is started: 0.5 to 3.0 times (9 to
16 ms against 5 to 18), and 0.6 to 1.8 on the busy machine. One hold of 1 s, one of 5 s, or
300 ms twice a second make it 39 times and more. The same is measured of a tool that says and
answers a hundred megabytes.

The bound of each is 10, three times the worst measured, for a machine that is busier still.
It is not to be raised to pass a run.

### What it costs, and what stays in the gateway

Starting the process and loading the tools takes 3.5 s and some 250 MB on a machine of four
processors: a sound of one second takes 3.5 s and not 0.06 s, one of ten 4.3 s and not
0.7 s. The gateway itself is held for 6 to 44 ms of it. So a tool is declared only when it
can hold the gateway for long: the four above can hold it for many seconds (14 s for three
minutes of `shimmer`, or for fifteen of music; FFmpeg's own time for the others). Those that
hold it for moments stay: `pva_synthesize_nonverbal_audio` (0.1 s for the 8 s it may last),
and a program asked its version or a file's length.

### Left open

- `POST {level}/music/render`, the gateway's own route, makes the same render in the
  gateway's process: it holds it for 2.1 s for a minute of music and for 18.8 s for 890 s,
  where the tool, apart, holds it for 22 to 48 ms.
- Many short holds pass the ratio of the longest: 40 ms every 60 ms give 3.3 to 4.1, under 10.
- The test that a run apart is the run it would be in the gateway has no case that spends,
  since paying apart is refused. It gets them back when that is.

## Alternatives considered

- **A thread.** It shares the environment unless told otherwise, a program it waits for
  cannot be stopped by ending it, and one that runs out of memory can take the process down.
- **A process kept ready, or used again.** It would save the 3.5 s. It holds 250 MB for as
  long as the gateway runs, and one used again carries what the last run left in it, its keys
  among it. It can be added in `apart.ts` with nothing else changed, if the wait is felt.
- **Making each tool give way** (FFmpeg waited for without holding the process, the sound
  computed by parts). It is a fix for each, that the next tool forgets, and does nothing for
  the environment.

## Consequences

- A run that is killed leaves what a process that dies leaves: its folder in `.making/`,
  which no listing shows and the next tool in the unit removes once its lease has lapsed, and
  at most a lock that lapses in 30 s.
- **A tool that pays does not run apart.** Killed in the middle of a paid call, it could not
  say what the provider made for it, and its reservation would stay open. So its
  process reserves nothing (`reserveNothingHere`, `@studio/contracts/src/budget.mjs`): the
  first paid call, or machine rented, is refused before anything is asked of a provider,
  however the tool's code comes to it. A test says so earlier, of a tool that pays and is
  declared, by what its code calls (`payingTools`, beside the finder of
  [ADR-0092](0092-a-role-is-a-kind-of-work-a-model-is-asked-for.md)); it alone sees a request
  written by hand to a provider, with no reservation. None of the four pays. It stands until the
  gateway settles what an ended run had reserved, and keeps or says what was made for it.
- What a tool says besides (the kinds of work it asks a model for, ADR-0092) stands beside
  `apart`, whichever is said first.
- A tool run apart shares no memory with other runs: it takes no turn (`inTurn`), and it
  reports no write to the request it serves, so it may not be on `WRITES_UNJOURNALED`; a test
  holds that.
- A program started in a group of its own (`detached`) is found under the run, and ended,
  while the run is there: at its answer, at a stop, at an error nobody caught. When the run's
  process is gone already (it called `process.exit`, or the system killed it), only its group
  is left to find, and such a program goes on. So does one that made itself a daemon,
  whenever. The browser of `pva_music_render` was seen to go at a stop.
- On Windows a run and its programs are ended with `taskkill /T`; that has not been tried. Of
  a process that ended by itself nothing more is ended there: its programs go on.
- A run of `pva_music_render` that is killed may leave its browser's profile in the system's
  temporary folder.
