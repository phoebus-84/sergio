// ---------------------------------------------------------------------------
// The budget guard, on the journal's spend ledger (avg-91o)
// ---------------------------------------------------------------------------
// The CLI and the gateway each used to configure a guard that answered every
// stage with `ok`, estimate 0, because there was no ledger to ask. There is
// now: `@studio/contracts/src/budget.mjs` replays the episode's spend events,
// and Pi's paid tools reserve and settle through it.
//
// The guard does not reserve. The money is spent by a paid CALL inside a
// stage — one image, one clip — not by the stage itself, and the call reserves
// its own estimate where it happens. What the guard can usefully say at a
// stage boundary is "this episode's budget is gone": a stage that declares a
// paid capability is refused once committed spend has reached the limit, so
// the agent learns before it starts rather than on its first call. Every other
// stage passes — finishing an episode whose generation is paid for must not
// need more budget.
//
// Read-only, so `status` may ask it as often as it is polled.
// ---------------------------------------------------------------------------

import { load as loadYaml } from "js-yaml";
import { err, ok, type Result } from "../result.js";
import {
  BUDGET_UNREADABLE, BudgetUnreadable, PAID_CAPABILITIES, budgetSaid, carryOlder, formatMoney, readBudget, resolveBudgetEnvelope,
  type BudgetLevel, type BudgetState,
} from "@studio/contracts/src/budget.mjs";
import { readsSettingsBy } from "@studio/contracts/src/budget-said.mjs";
import type { ResolvedStage } from "../pipeline/types.js";
import type { BudgetGuard, BudgetRefusal, DispatchContext, EpisodeRef, Reservation } from "./types.js";

/** An episode's budget, with where its limit came from. */
export interface BudgetReport extends BudgetState {
  /** The settings level whose `budget:` set the limit, or null when none does. */
  limitFrom: BudgetLevel | null;
}

/** The YAML reader contracts asks for: it carries no parser of its own. */
const parseYaml = (text: string): unknown => loadYaml(text);
// And for what it asks of a settings.yaml that a route of the gateway writes for the agent; the tools say theirs (studio/agent/src/run-context.ts).
readsSettingsBy(parseYaml);

/** What a settings.yaml's text says of a budget, read as the ledger reads it: for who asks whether a change of the file changes it (ADR-0115). */
export const budgetInSettings = (text: string | null): string | null => budgetSaid(text, parseYaml);

/** Where a unit's spend is recorded: what `releaseSpend` and the paid tools write to. */
export async function ledgerDirOf(libraryRoot: string, ref: EpisodeRef): Promise<string> {
  return (await resolveBudgetEnvelope(libraryRoot, ref, parseYaml)).ledgerDir;
}

/** Read an episode's budget: its envelope from settings.yaml, its spend from the journal. */
export async function readEpisodeBudget(libraryRoot: string, ref: EpisodeRef): Promise<BudgetReport> {
  // In a film the ledger is the journal of the level that declares the budget, shared by every unit under it.
  const { envelope, from, ledgerDir } = await resolveBudgetEnvelope(libraryRoot, ref, parseYaml);
  try {
    // What was spent before the ledger is the journal's from the first time anyone asks (ADR-0115).
    carryOlder(ledgerDir, ref);
  } catch {
    // Read below: what cannot be read is said there, and what cannot be written is read again next time.
  }
  return { ...(await readBudget(ledgerDir, { envelope })), limitFrom: from };
}

/** Whether a stage declares a capability that costs money. */
export function declaresPaidCapability(stage: ResolvedStage): boolean {
  return stage.definition.capabilities.some((c) => PAID_CAPABILITIES.includes(c.capability));
}

export class JournalBudgetGuard implements BudgetGuard {
  constructor(private readonly libraryRoot: string) {}

  async maySpend(
    stage: ResolvedStage,
    ctx: DispatchContext,
  ): Promise<Result<Reservation, BudgetRefusal & { message: string }>> {
    // Nothing to reserve: see the header. The value is what the interface
    // has always carried, and says so.
    const none: Reservation = { reserveId: "none", estimatedCost: 0 };
    if (!declaresPaidCapability(stage)) return ok(none);

    let budget: BudgetReport;
    try {
      budget = await readEpisodeBudget(this.libraryRoot, ctx.ref);
    } catch (e) {
      // A ledger that cannot be read is a ledger that may say "exhausted".
      return err({
        code: BUDGET_UNREADABLE,
        ...(e instanceof BudgetUnreadable ? e.details : {}),
        message: e instanceof BudgetUnreadable ? e.message : `its budget cannot be read (${e instanceof Error ? e.message : String(e)})`,
      });
    }
    if (budget.exhausted) {
      const cur = budget.currency;
      return err({
        code: "BUDGET_EXHAUSTED",
        message:
          `the episode's ${formatMoney(budget.limitMicros!, cur)} budget is used up ` +
          `(${formatMoney(budget.spentMicros, cur)} spent, ${formatMoney(budget.reservedMicros, cur)} reserved ` +
          `by calls still open). Raise budget.limitMicros in ${budget.limitFrom}/settings.yaml` +
          (budget.counts.open > 0 ? `, or release a reservation the provider did not bill (vpr budget <ep> release <id>)` : ""),
      });
    }
    return ok(none);
  }
}

