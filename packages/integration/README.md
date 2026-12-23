# integration

What an integration is, and what the studio hands it
([ADR-0074](../../docs/adr/0074-an-integration-describes-itself-and-is-handed-the-studios-services.md)).

An integration lives in `integrations/<id>/` (npm name `@integration/<id>`)
and its main module exports one description by default:

```ts
import { Type, type Static } from "typebox";
import { defineIntegration, type UnitToolCall } from "@av/integration";

const parameters = Type.Object({ text: Type.String() });

export default defineIntegration({
  id: "example",
  version: "0.1.0",
  tools: [{
    name: "pva_example",
    label: "Example",
    description: "What the agent reads to decide to call it.",
    unit: true,
    parameters,
    async execute(params: Static<typeof parameters>, call: UnitToolCall) {
      return { content: [{ type: "text", text: `${call.unit.label}: ${params.text}` }], details: {} };
    },
  }],
});
```

- **The description**: `id` (the folder's name), `version` (its
  `package.json`'s), `keys` (the names of the keys its tools read, such as
  `FAL_KEY`), `tools`. Each tool has a `pva_` name, a label, a
  description, its own parameters as a JSON Schema object (a TypeBox
  `Type.Object` is one) and `execute`. `checkIntegration` says what is wrong
  with one; `defineIntegration` throws it.
- **The unit is opaque.** A tool that works in one says `unit: true` (any
  unit) or `unit: "budgeted"` (only a unit with a budget). The studio adds
  the parameters that name a unit to the schema it publishes, resolves them,
  and hands the tool its own parameters and `call.unit`: a folder and a
  label. This package names none of the studio's things.
- **The call**: `execute(params, call)`, with `call` made for that call:
  `unit` (when declared), `services`, `signal`, `onUpdate`, `toolCallId`.
- **The services**, bound to the call:
  - `keys.get(name)`: the value of a key the description declared, from the
    studio's environment (and from its `.env` only for the keys the studio
    already reads there: fal's, the archives', World Labs'); a name it did
    not declare is refused, a key that is not set fails.
  - `money.paid(request, perform)` (unit tools): reserves
    `request.estimate` (an amount and a currency) on the ledger of the
    call's unit before `perform` runs, and settles at the cost `perform`
    reports, or the estimate. `perform` says `spend.sending()` just before
    the request leaves and `spend.refused()` when the provider refuses. Over
    the budget it throws and `perform` never runs. The studio does the
    ledger's arithmetic.
  - `paths.inside(relative)` (unit tools): the absolute path inside the
    unit at its real place (every symbolic link in it resolved), or the
    studio's reason why it is not one: a link that leads out of the unit is
    refused as `..` is. Ask it for every file the tool writes, right before
    writing it, not only for the folder. `paths.read(relative)`: the bytes
    of that file, read so that a link swapped in after the check is refused
    (on Linux by the kernel's place of the open file; on macOS and Windows
    by path and inode, which leaves the race open: a link swapped in and
    back during the read gets an outside file through); the way to read a
    file the tool sends out.
  - `rented` (unit tools): a machine of the studio's machines file, rented
    for one run and deleted after it, paid from the call's unit (a unit with
    no budget of its own, a source, from the library's ledger).
    `rented.machine(name)` says what it is (provider, roles, cap per hour);
    `rented.estimate(work)` what the work should take and cost, from the
    studio's measured runs of the job, else the integration's guess;
    `rented.run(request, work)` runs `work` on the machine. Pass it
    `approvedUsd` as the call carried it, the cap the operator approved:
    in step 1 the studio trusts what the tool passes (step 2 must take it
    from the operator). Without it nothing starts (the error, with `code`
    `RENTED_APPROVAL_NEEDED`, is let through and answered by the studio with
    the estimate and the cap to ask for). Whatever is passed, the cap is
    reserved within the budget; the machine is stopped once it is spent, deleted whatever
    happens, and its real cost settled. The estimate a run is held to is
    the studio's, made again from the request. The work gets
    `exec(command)`, its lease, its signal and `ready()`.
  - `models.own(when, model)` (unit tools): for a tool that asks a model,
    what its record keeps of it: the kind of work (`when` is one of its
    `modelRoles`), the model by the id its declaration has, and that the
    tool is that model's. Put it beside what was made, as it is given.
- **Tests** run on fake services: `fakeUnitCall(unit, { keys, budget, rented })`
  and `fakeCall()` from `@av/integration/testing` keep the contract in
  memory and record what money did in `call.ledger` and what rented
  machines did in `call.machines`. For a unit with no budget of its own
  (a source), `rented: { library: true }` makes its rented runs pay from
  the library's ledger (`call.libraryLedger`), as the studio does.
- **The result** is the work, or an answer that is neither the work nor a
  failure (an approval that is needed). **A failure is thrown.** `isError` is
  kept only for tools that moved here unchanged.

The package imports nothing of the studio and nothing of the harness.
`studio/agent` builds each call and registers every integration
(`src/integration-host.ts`) from a generated list
(`src/integrations.generated.ts`, written by `npm run integrations:generate`).
