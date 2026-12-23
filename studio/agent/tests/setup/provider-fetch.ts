// A test that answers for a provider puts its own `fetch` in the process's
// place, and what fetches a provider's file asks by a guard with connections of
// its own, which would not see it. Here the guard's `fetch` option is the
// test's, while there is one: https, each redirect, the keys and the size are
// held as ever, and with no `fetch` of the test's so is the public address.
// A file that mocks this module itself takes the place of all of this.

import { vi } from "vitest";

const own = globalThis.fetch;

vi.mock("@av/public-fetch", async (original) => {
  const real = await original<typeof import("@av/public-fetch")>();
  const asked = <T extends { fetch?: typeof fetch }>(options: T): T => (globalThis.fetch === own || options.fetch ? options : { ...options, fetch: globalThis.fetch });
  return {
    ...real,
    // For what asks by the guard alone, as the archives' client and the reference stills do.
    guardedFetch: ((url, init) => (globalThis.fetch === own ? real.guardedFetch : globalThis.fetch)(url, init)) satisfies typeof fetch,
    fetchPublic: (url: string, options: Parameters<typeof real.fetchPublic>[1]) => real.fetchPublic(url, asked(options)),
    fetchFrom: (hosts: readonly string[], url: string, options: Parameters<typeof real.fetchFrom>[2]) => real.fetchFrom(hosts, url, asked(options)),
  };
});
