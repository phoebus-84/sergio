// Every model there is against every kind of work (ADR-0092), as a table: a new
// model, or a kind that changed, is seen in review as what it changes there.

import { expect, it } from "vitest";
import { gatherModels } from "../src/model-list.js";
import table from "./fixtures/model-roles.json" with { type: "json" };

it("is as the table says", () => {
  const now = Object.fromEntries(gatherModels("/no-library-here").models.map((m) => [m.id, m.roles]));
  expect(now, "put what changed in tests/fixtures/model-roles.json, once it is meant").toEqual(table);
});
