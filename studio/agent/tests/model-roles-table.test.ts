// Every model there is against every kind of work (ADR-0092), as a table: a new
// model, or a kind that changed, is seen in review as what it changes there.

import { expect, it } from "vitest";
import { listModels } from "../src/model-profiles.js";
import table from "./fixtures/model-roles.json" with { type: "json" };

it("is as the table says", () => {
  const { models, roles } = listModels("/no-library-here");
  const now = {
    kinds: Object.fromEntries(roles.map((role) => [role.id, models.filter((m) => m.roles!.includes(role.id)).length])),
    models: Object.fromEntries(models.map((m) => [m.id, m.roles])),
  };
  expect(now, "put what changed in tests/fixtures/model-roles.json, once it is meant").toEqual(table);
});
