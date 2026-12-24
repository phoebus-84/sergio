// Type declarations for the gateway's HTTP error (ADR-0079, #186).
// The error's type is generated from the schema into bindings/ts/gateway-error.ts.

export type GatewayErrorDefinition = "GatewayError" | "GatewayErrorCode" | "RequestKey" | "RequestKeyErrorCode" | "RequestKeyRefusal" | "RequestStarted";

/** Every definition a document can be held to: the error, its code, and what a request's key is and how it is refused (ADR-0103). */
export declare const GATEWAY_ERROR_DEFINITIONS: readonly GatewayErrorDefinition[];

/** What a code of the gateway's errors looks like: SCREAMING_SNAKE_CASE, or kebab-case. */
export declare const GATEWAY_ERROR_CODE: RegExp;

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named (GatewayError by default). */
export declare function validateGatewayError(doc: unknown, definition?: GatewayErrorDefinition): { code: string; path: string; message: string }[];
