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
  `package.json`'s), `tools`. Each tool has a `pva_` name, a label, a
  description, its own parameters as a JSON Schema object (a TypeBox
  `Type.Object` is one) and `execute`. `checkIntegration` says what is wrong
  with one; `defineIntegration` throws it.
- **The unit is opaque.** A tool that works in one says `unit: true`. The
  studio adds the parameters that name a unit to the schema it publishes,
  resolves them, and hands the tool its own parameters and `call.unit`: a
  folder and a label. This package names none of the studio's things.
- **The call**: `execute(params, call)`, with `call` made for that call:
  `unit` (when declared), `services` (empty in this first version), `signal`,
  `onUpdate`, `toolCallId`.
- **The result** is the work, or an answer that is neither the work nor a
  failure (an approval that is needed). **A failure is thrown.** `isError` is
  kept only for tools that moved here unchanged.

The package imports nothing of the studio and nothing of the harness.
`studio/agent` builds each call and registers every integration
(`src/integration-host.ts`) from a generated list
(`src/integrations.generated.ts`, written by `npm run integrations:generate`).
