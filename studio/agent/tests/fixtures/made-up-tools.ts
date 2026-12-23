// Tools nobody registers: what tests/model-roles.test.ts holds the finder to.
import { runsApart } from "../../src/apart.js";
import { paidCall } from "../../src/spend.js";

async function further(): Promise<unknown> {
  return paidCall({} as never, {} as never, (async () => ({ value: 1 })) as never);
}
const parameters = {};

export const pays = { name: "pva_made_up_pays", parameters, execute: async () => ({ text: await further() }) };
export const posts = {
  name: "pva_made_up_posts", parameters,
  async execute(address: string) { return fetch(`${address}/draw`, { method: "POST" }); },
};
/** Something else said around a tool's one definition. */
const alsoSaid = <T extends object>(tool: T): T & { said: true } => ({ ...tool, said: true });
const why = "it computes, in a test";
export const apartInside = alsoSaid(runsApart({ why }, { name: "pva_made_up_apart_inside", label: "", description: "", parameters, execute: async () => { await further(); return { content: [], details: {} }; } }));
export const apartOutside = runsApart({ why }, alsoSaid({ name: "pva_made_up_apart_outside", label: "", description: "", parameters, execute: async () => { await further(); return { content: [], details: {} }; } }));
export const asksNothing = { name: "pva_made_up_reads", parameters, execute: async (address: string) => fetch(address) };
