// Type declarations for the key of a request that starts paid or long work, or makes a unit (ADR-0103, ADR-0125).
// Its refusal's type is generated from gateway-error.schema.json into bindings/ts/gateway-error.ts.

/** The header a client sends its key in. */
export declare const REQUEST_KEY_HEADER: "Idempotency-Key";
/** The header, `true`, of an answer that is an earlier request's, given again. */
export declare const REPLAYED_HEADER: "Idempotency-Replayed";
/** Whether `key` is one the gateway takes: RequestKey of gateway-error.schema.json. */
export declare function isRequestKey(key: unknown): key is string;
/** The routes that make a unit, among those that take a key: a key is one making's, whatever it is asked for in. */
export declare const UNIT_MAKING_ROUTES: readonly string[];
/** The routes that take a key, each as `METHOD /path/:param`: where a repeat is a second piece of paid or long work, or a second unit. */
export declare const REQUEST_KEY_ROUTES: readonly string[];
/** Whether a request is of a route that takes a key: its method, and its path with or without a query. */
export declare function takesRequestKey(method: string, path: string): boolean;
/** Whether a request is of a route that makes a unit, in the same way. */
export declare function makesUnit(method: string, path: string): boolean;
/** A new key, for one piece of work: 32 hexadecimal digits. */
export declare function newRequestKey(): string;
