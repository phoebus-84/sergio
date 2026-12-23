// Tools nobody registers: what tests/model-roles.test.ts holds the finder to.
import type { UnitToolCall } from "@av/integration";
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
type Call = Pick<UnitToolCall, "services">;
const bill = [{} as never, (async () => ({ value: 1 })) as never] as const;
export const takesPaid = { name: "pva_made_up_takes_paid", parameters, async execute(_params: object, call: Call) { const { paid } = call.services.money; return paid(...bill); } };
export const holdsMoney = { name: "pva_made_up_holds_money", parameters, async execute(_params: object, call: Call) { const m = call.services.money; return m.paid(...bill); } };
export const maybeMoney = { name: "pva_made_up_maybe_money", parameters, async execute(_params: object, call: Call) { const money = call.services.money as Call["services"]["money"] | undefined; return money?.paid(...bill); } };
export const asksNothing = { name: "pva_made_up_reads", parameters, execute: async (address: string) => fetch(address) };
