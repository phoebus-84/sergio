// Tools nobody registers: what tests/model-roles.test.ts holds the finder to.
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
export const asksNothing = { name: "pva_made_up_reads", parameters, execute: async (address: string) => fetch(address) };
