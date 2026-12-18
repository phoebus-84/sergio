/**
 * What the gateway said when it refused, as one line for the producer.
 *
 * Every refusal of the gateway has one shape, `{ error, message,
 * correlationId, details?, retryable? }` (ADR-0079): the code says what kind
 * of refusal, the message says it in words. The line keeps both.
 */
export async function gatewayRefusal(res: { status: number; statusText: string; json(): Promise<unknown> }): Promise<Error> {
  const body = await res.json().catch(() => ({})) as { error?: unknown; message?: unknown };
  const code = typeof body.error === "string" ? ` ${body.error}` : "";
  const message = typeof body.message === "string" && body.message.length > 0 ? body.message : res.statusText;
  return new Error(`Gateway ${res.status}${code}: ${message}`);
}
