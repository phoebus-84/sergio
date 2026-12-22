/**
 * TypeScript bindings generated from cost-estimate.schema.json
 * Schema: https://schemas.studio.video/v1alpha1/cost-estimate.schema.json
 * Auto-generated — do not edit directly.
 */

export interface Amount {
  currency: string;
  /** Millionths of the currency, as the ledger counts. */
  micros: number;
}

export interface EstimatedCall {
  capability: string;
  provider: string;
  model: string;
  /** Where the price comes from, as the ledger names it. */
  profile: string;
  /** null: nobody knows it. */
  amount: Amount | null;
  /** Why the amount is not known; or, of a known one, what about it is not certain, as a sentence to show with it. */
  note?: string;
}

export interface RefusedPart {
  /** Its place in the batch, from 0. */
  index: number;
  sceneId?: string;
  /** The tool's own sentence. */
  reason: string;
}

export interface PricedCost {
  tool: string;
  answer: "priced";
  /** What the ledger would reserve for all its calls together. */
  amount: Amount;
  /** The price the studio keeps for the model; settled at what the provider reports, when it reports. */
  basis: "estimate";
  calls: EstimatedCall[];
  refused?: RefusedPart[];
}

export interface UnpricedCost {
  tool: string;
  /** nothing: no call of it is paid by the call. not-known: it may cost, and the reason says why nobody can say. would-be-refused: the tool would not make the call as asked, whatever it costs. */
  answer: "nothing" | "not-known" | "would-be-refused";
  /** For would-be-refused, the tool's own sentence. */
  reason: string;
  calls: EstimatedCall[];
  refused?: RefusedPart[];
}

export type CostEstimate = PricedCost | UnpricedCost;
