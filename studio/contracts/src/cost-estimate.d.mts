export type { CostEstimate, EstimatedCall, PricedCost, RefusedPart, UnpricedCost } from "../bindings/ts/cost-estimate.ts";
export declare function validateCostEstimate(doc: unknown): { code: string; path: string; message: string }[];
