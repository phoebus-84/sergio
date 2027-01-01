// ---------------------------------------------------------------------------
// The providers' keys: which the engine reads, and whether a provider takes one
// ---------------------------------------------------------------------------
// #238. GET /health used to ask fal with FAL_KEY at every call: a public
// route made the gateway send the operator's key to a third party as often as
// anyone asked. Now /health says only whether the key is set, and asking fal
// is a route of its own, behind the token, one provider at a time:
//
//   GET  /api/keys                   every key the engine reads, by name, with
//                                    whether it is set; never a value, a part
//                                    or a length of one
//   POST /api/keys/:provider/check   whether the provider takes the key
//
// A result the provider gave is kept for KEY_CHECK_KEPT_MS and answered again
// without asking. It is kept under a digest of the key it was asked with, so
// a changed key is asked again, never answered from the old key's result.
// Neither the key nor the digest leaves this module.
//
// Only fal has a request that checks a key and does no work (an empty input:
// fal checks the key and the account before the input, and refuses it with a
// 422). For every other provider the answer is `uncheckable` and nothing is
// sent: a probe that might spend money is not added.
// ---------------------------------------------------------------------------

import { createHash } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { CHECKABLE_PROVIDERS, ENV_FILE_KEY_NAMES, PROVIDER_KEYS, besideEnvironment, parseEnvFile } from "@studio/contracts/src/provider-keys.mjs";
import type { ProviderKeyCheck, ProviderKeys } from "@studio/contracts/bindings/ts/gateway-info.ts";
import { ErrorCode, GatewayError } from "../errors/index.js";
import { readHeldTextSync } from "@studio/contracts/src/held-files.mjs";

/** How long a provider's answer about a key is kept: ten minutes. */
export const KEY_CHECK_KEPT_MS = 10 * 60 * 1000;

/** How long fal is waited for. */
const FAL_TIMEOUT_MS = 10_000;

/** fal's endpoint the check asks with an empty input. */
const FAL_CHECK_URL = "https://fal.run/fal-ai/flux/dev";

export interface ProviderKeyOptions {
  /** How the provider is asked; tests give a stand-in. */
  fetch?: typeof fetch;
  /** The clock, in milliseconds. */
  now?: () => number;
  /** The environment the keys are read from. */
  env?: NodeJS.ProcessEnv;
  /**
   * The .env file the agent reads keys from when its environment has none
   * (agentEnvFile): read at each answer, as a key changes there too.
   */
  envFile?: () => string | null;
}

/** Where the agent the gateway starts finds a key, and its value; never answered or logged. */
interface Found { source: "environment" | "env-file"; value: string }

/**
 * What the agent will have for each key, as it reads them (#238): its
 * environment first, the gateway's, which it inherits; a variable set
 * there, even empty, is the one it uses. For a key it also reads from a file
 * (ENV_FILE_KEY_NAMES), the .env `envFile` names, read as the agent reads it.
 */
function agentKeys(env: NodeJS.ProcessEnv, envFile: string | null): Map<string, Found> {
  let fromFile = new Map<string, string>();
  if (envFile) {
    try {
      fromFile = besideEnvironment(env, parseEnvFile(readHeldTextSync("record", envFile), ENV_FILE_KEY_NAMES));
    } catch {
      // No file, or one that cannot be read: the agent reads none either.
    }
  }
  const found = new Map<string, Found>();
  for (const { name } of PROVIDER_KEYS) {
    const own = env[name];
    if (own !== undefined) {
      if (own !== "") found.set(name, { source: "environment", value: own });
      continue;
    }
    const value = fromFile.get(name);
    if (value) found.set(name, { source: "env-file", value });
  }
  return found;
}

type Asked = Pick<ProviderKeyCheck, "result" | "detail">;


/** The keys of a provider, in the order the engine reads them. */
const keysOf = (provider: string) => PROVIDER_KEYS.filter((key) => key.provider === provider).map((key) => key.name);

/** What GET /api/keys answers. */
export function listProviderKeys(env: NodeJS.ProcessEnv = process.env, envFile: string | null = null): ProviderKeys {
  const found = agentKeys(env, envFile);
  return {
    keys: PROVIDER_KEYS.map(({ name, provider, purpose }) => ({
      name,
      provider,
      purpose,
      set: found.has(name),
      source: found.get(name)?.source ?? null,
      checkable: CHECKABLE_PROVIDERS.includes(provider),
    })),
  };
}

/** The line /health gives fal: whether its key is set, never whether fal takes it. */
export function falHealthLine(env: NodeJS.ProcessEnv = process.env, envFile: string | null = null): { name: "fal"; status: "unknown"; detail: string } {
  const found = agentKeys(env, envFile);
  const name = keysOf("fal").find((key) => found.has(key));
  return {
    name: "fal",
    status: "unknown",
    detail: name ? `${name} set; not checked here: POST /api/keys/fal/check` : "FAL_KEY not set",
  };
}

/** Asks fal whether it takes the key, with an empty input, so nothing is generated. */
async function askFal(key: string, fetcher: typeof fetch): Promise<Asked> {
  const asked = await answerOfFal(key, fetcher);
  return { ...asked, detail: withoutKey(asked.detail, key).slice(0, 320) };
}

/** The shortest part of a key that is taken out of a text, in characters. */
const KEY_PART = 6;

/** A text in lower case, each character where it was: one that is two in lower case stays as it is. */
const lowered = (text: string): string => text.replace(/[^\0-\x7f]|[A-Z]/g, (one) => (one.toLowerCase().length === 1 ? one.toLowerCase() : one));

/** Words that came from somewhere else, with no part of the key in them: as it is, or as it is sent encoded. */
export function withoutKey(said: string, key: string): string {
  const parts = new Set<string>();
  for (const form of [key.trim(), encodeURIComponent(key.trim()), ...[key, key.trim(), `Key ${key}`, `Key ${key.trim()}`].map((one) => Buffer.from(one).toString("base64"))]) {
    const whole = lowered(form);
    if (whole.length > 0 && whole.length <= KEY_PART) parts.add(whole);
    for (let i = 0; i + KEY_PART <= whole.length; i++) parts.add(whole.slice(i, i + KEY_PART));
  }
  // More than is ever kept of it is not read.
  const text = said.slice(0, 2_000);
  const low = lowered(text);
  const sizes = [...new Set([...parts].map((part) => part.length))];
  let out = "";
  let hidden = 0;
  for (let i = 0; i < text.length; i++) {
    for (const size of sizes) if (parts.has(low.slice(i, i + size))) hidden = Math.max(hidden, i + size);
    if (i >= hidden) out += text[i];
    else if (!out.endsWith("[REDACTED]")) out += "[REDACTED]";
  }
  return out;
}

async function answerOfFal(key: string, fetcher: typeof fetch): Promise<Asked> {
  const headers = { Authorization: `Key ${key}`, "Content-Type": "application/json" };
  try {
    new Headers(headers);
  } catch {
    // The check says a key cannot be sent, and nothing of it.
    return { result: "unreachable", detail: "the key was not sent: it holds a character no request can carry" };
  }
  let res: Response;
  try {
    res = await fetcher(FAL_CHECK_URL, {
      method: "POST",
      headers,
      body: "{}",
      redirect: "manual", // the key is for fal alone
      signal: AbortSignal.timeout(FAL_TIMEOUT_MS),
    });
  } catch (err) {
    return { result: "unreachable", detail: `fal did not answer: ${err instanceof Error ? err.message : "unreachable"}` };
  }
  if (res.ok || res.status === 422) return { result: "accepted", detail: "fal takes the key" };
  if (res.status === 401) return { result: "refused", detail: "fal does not know the key" };
  if (res.status === 402 || res.status === 403) {
    const body = (await res.json().catch(() => ({}))) as { detail?: unknown };
    const why = typeof body.detail === "string" && body.detail.trim() !== "" ? body.detail.trim() : null;
    return { result: "account", detail: why ?? "fal knows the key, but its account is locked or has no balance" };
  }
  return { result: "unreachable", detail: `fal answered HTTP ${res.status}, which says nothing of the key` };
}

/** Keeps a provider's answers, one per provider, under a digest of the key asked with. */
export function createKeyChecker(options: ProviderKeyOptions = {}) {
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const env = () => options.env ?? process.env;
  const envFile = () => options.envFile?.() ?? null;
  const kept = new Map<string, { digest: string; answer: ProviderKeyCheck; until: number }>();
  const asking = new Map<string, { digest: string; answer: Promise<ProviderKeyCheck> }>();

  return async function check(provider: string): Promise<ProviderKeyCheck> {
    const names = keysOf(provider);
    if (names.length === 0) {
      throw new GatewayError({ code: ErrorCode.NOT_FOUND, statusCode: 404, message: `No key the engine reads is ${provider}'s` });
    }
    const nothing = (result: "unset" | "uncheckable", detail: string): ProviderKeyCheck =>
      ({ provider, key: null, result, detail, checkedAt: null, keptUntil: null });
    if (!CHECKABLE_PROVIDERS.includes(provider)) {
      return nothing("uncheckable", `${provider} offers no request that checks a key without doing work: nothing can be said, and nothing was sent`);
    }
    // The key the agent will use: the first of the provider's it has, where it finds it.
    const found = agentKeys(env(), envFile());
    const name = names.find((key) => found.has(key));
    if (!name) return nothing("unset", `${names.join(" and ")} not set`);
    const value = found.get(name)!.value;
    const digest = createHash("sha256").update(`${name}\0${value}`).digest("hex");

    const held = kept.get(provider);
    if (held && held.digest === digest && now() < held.until) return held.answer;
    // Two asks at once for the same key send one request.
    const pending = asking.get(provider);
    if (pending && pending.digest === digest) return pending.answer;

    const answer = (async (): Promise<ProviderKeyCheck> => {
      const checkedAt = now();
      const asked = await askFal(value, fetcher);
      const keep = asked.result !== "unreachable";
      const until = checkedAt + KEY_CHECK_KEPT_MS;
      const result: ProviderKeyCheck = {
        provider,
        key: name,
        ...asked,
        checkedAt: new Date(checkedAt).toISOString(),
        keptUntil: keep ? new Date(until).toISOString() : null,
      };
      if (keep) kept.set(provider, { digest, answer: result, until });
      return result;
    })();
    asking.set(provider, { digest, answer });
    try {
      return await answer;
    } finally {
      if (asking.get(provider)?.answer === answer) asking.delete(provider);
    }
  };
}

/** GET /api/keys and POST /api/keys/:provider/check, behind the token as every /api/ route. */
export function registerProviderKeyRoutes(app: FastifyInstance, options: ProviderKeyOptions = {}): void {
  const check = createKeyChecker(options);
  app.get("/api/keys", async () => listProviderKeys(options.env ?? process.env, options.envFile?.() ?? null));
  app.post<{ Params: { provider: string } }>("/api/keys/:provider/check", async (request) => check(request.params.provider));
}
