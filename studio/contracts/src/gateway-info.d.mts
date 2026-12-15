// Type declarations for what the gateway is, and how its parts are (ADR-0063, #185).
// The answers' types are generated from the schema into bindings/ts/gateway-info.ts.

export type GatewayInfoDefinition = "GatewayInfo" | "HealthReport" | "ProviderKeys" | "ProviderKeyCheck" | "ComponentHealth" | "ProviderKey";

/** Each route's answer, by the definition of gateway-info.schema.json that describes it. */
export declare const GATEWAY_INFO_ROUTES: Readonly<{
  "GET /": "GatewayInfo";
  "GET /health": "HealthReport";
  "GET /api/keys": "ProviderKeys";
  "POST /api/keys/:provider/check": "ProviderKeyCheck";
}>;

/** The definitions that are a route's whole answer. */
export declare const GATEWAY_INFO_ANSWERS: readonly GatewayInfoDefinition[];

/** Every definition a document can be held to: the answers, one part's health, and one key. */
export declare const GATEWAY_INFO_DEFINITIONS: readonly GatewayInfoDefinition[];

/** Problems of a document, as `{code, path, message}`; none when it is the `definition` named. */
export declare function validateGatewayInfo(definition: GatewayInfoDefinition, doc: unknown): { code: string; path: string; message: string }[];
