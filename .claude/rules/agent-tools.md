---
paths:
  - "studio/agent/src/**"
  - "studio/agent/extensions/**"
  - "studio/agent/mcp/**"
  - "integrations/**"
---

# The agent's tools

- A tool is written once, against Pi's extension API, and registered in
  `studio/agent/extensions/index.ts`. Claude Code and Codex reach it through
  the MCP server (`studio/agent/mcp/`), which hosts the registration unchanged;
  never add a harness-specific copy.
- A new tool that needs only what `@av/integration` already hands a call
  goes in `integrations/<id>/` instead (ADR-0074): it imports no file of
  `studio/agent/src/`, and `npm run integrations:generate` registers it. Its
  name is in no test list (the extension's test reads it from the
  description); its line in `docs/running.md`, and `READ_ONLY_TOOLS` when it
  only reads, are still by hand.
- The tool of one model at fal is not written: `falWork` (`@av/fal-media`) reads
  its parameters, its price and what it keeps from the profile. Every way of adding
  a model is in `docs/how-to/add-a-model.md`, which a test follows.
- `execute` throws on failure rather than returning `isError`.
- A tool that is added or renamed is also added to the expected list in
  `studio/agent/tests/extension.test.ts` and to "Tools the agent can call" in
  `docs/running.md`; a tool that only reads may go in `READ_ONLY_TOOLS` in
  `studio/agent/cli/init.mjs`.
- A new tool also goes in one table of `studio/agent/src/cost-tools.ts`
  (priced, not known, free), which `pva_estimate_cost` answers from; a paid
  tool takes what it reserves from the function named there, never from a
  second copy of the price (ADR-0086). A fal model's price is the rule in its
  profile, read by `priceOf` alone (ADR-0089). An integration's tool says its `price`.
- A tool never writes a file at its final name in a unit. What it makes, and
  the records beside it, go in at the end of the call, all at once, by
  `putInUnit` (`src/unit-writes.ts`); what a program writes itself is made in
  `withStaging`'s folder. In `@studio/episode` and `@studio/film` it is
  `placeOutputs`, handed who asked (`by: runBy()`). A tool on `OPERATOR_TOOLS`
  needs its case in `tests/kept-outputs.test.ts`, or its reason in
  `WRITES_UNJOURNALED` (ADR-0088).
- A tool that generates an asset under a name it is given goes in
  `mcp/made-assets.json`: where it puts it, and which parameters are its name
  and its text (ADR-0105). By it the text is kept as `prompts/<asset>.txt`
  when the run starts, the run is listed among the asset's generations, and two
  runs for different assets may work at once. Any other making tool goes in
  `OTHER_MAKING_TOOLS` of `mcp/made-assets.mjs`. The `tool-run` line is written
  for it, whoever calls: never by the tool. One that can make several results
  of an asset in a run says `several` there (its parameter, and the most), keeps
  each with `keepInUnit` and puts the first in place with `putKept` (ADR-0106).
- A line of narration is put in its unit by `putNarration`
  (`src/narration-put.ts`): the takes that were the line before follow it.
- A tool holds no lock on a file while a provider, a program or anything slow
  works. Two runs that must not make the same thing at once: `withNameHeld`
  (the second is refused) or `inTurn` (it waits a while), never Pi's
  `withFileMutationQueue` around a render. A failure says what it kept and where.
- What a provider made is never lost without a word. Pay through `paidCall`,
  `includedCall` or `runRented` alone: they take the run's staging before
  anything costs, and what they answer is owed until it is in the unit
  (`src/paid-work.ts`). Download with `fetchOwed`, never `fetch`; work in
  `withStaging` of `unit-writes.ts`, never in the system's temporary folder;
  put `answeringFor` around each item of a batch that fails on its own.
- A tool that holds its process while it works (it computes for seconds, or
  waits with `spawnSync` for a program that works) is registered through
  `runsApart({ why }, tool)` (`src/apart.ts`; an integration's tool says
  `apart`), and the gateway runs it in a process of its own (ADR-0093). It
  names there the keys and settings it reads: it is given no other. It writes
  only by `putInUnit`, takes no turn (`inTurn`), and cannot pay: a reservation
  is refused there. Each run costs 3.5 s to
  start, so what is quick is not declared.
- What every harness tells the producer is `src/producer-brief.ts`; keep it
  short.
