# integration

What an integration is, and what the studio hands it
([ADR-0074](../../docs/adr/0074-an-integration-describes-itself-and-is-handed-the-studios-services.md)).

An integration lives in `integrations/<id>/` (npm name `@integration/<id>`)
and its main module exports one description by default:

```ts
import { Type } from "typebox";
import { defineIntegration, UNIT_PARAMS, type StudioServices } from "@av/integration";

const parameters = Type.Object({ ...UNIT_PARAMS, text: Type.String() });

export default defineIntegration({
  id: "example",
  version: "0.1.0",
  tools: [{
    name: "pva_example",
    label: "Example",
    description: "What the agent reads to decide to call it.",
    parameters,
    async execute(params: { channel: string; text: string }, services: StudioServices) {
      const unit = services.unit.of(params);
      return { content: [{ type: "text", text: `${unit.label}: ${params.text}` }], details: {} };
    },
  }],
});
```

- **The description**: `id` (the folder's name), `version` (semver),
  `tools`. Each tool has a `pva_` name, a label, a description, parameters
  as a JSON Schema object (a TypeBox `Type.Object` is one) and `execute`.
  `checkIntegration` says what is wrong with one; `defineIntegration` throws
  it.
- **The services** are `execute`'s second argument: `execute(params,
  services, call)`, handed on every call. Today they hold the unit (`services.unit.of(params)`:
  the episode, source, scene or shot the parameters name, with its folder).
  They grow with the integrations that move onto them.
- **A failure is thrown.** `isError` in a result is kept only for tools that
  moved here unchanged.

The package imports nothing of the studio and nothing of the harness. It is
the studio's side of the contract, so it is the one package that names the
studio's unit. `studio/agent` implements the services
(`src/integration-host.ts`) and registers every integration from a generated
list (`src/integrations.generated.ts`, written by
`tools/gen-integrations.mjs`).
