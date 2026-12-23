// A connection is made only to a public address. The name is resolved here and
// the address it resolved to is the one connected to, so nothing can change
// between the check and the connection, and a redirect is held as the first
// address is. An address written as numbers is held the same.

import { lookup as resolve } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { Agent, buildConnector, fetch as undiciFetch } from "undici";
import { PublicFetchError } from "./errors.js";

/**
 * What is not public, as `address/prefix`. Of IPv6 only 2000::/3 is given out
 * to the internet: the rest (::1, fc00::/7, fe80::/10, ff00::/8…) is refused
 * whole. An IPv4 address written in IPv6 is held as the IPv4 address it is.
 */
export const NOT_PUBLIC: readonly string[] = [
  "0.0.0.0/8", // unspecified, "this" network
  "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", // private
  "100.64.0.0/10", // carrier-grade NAT
  "127.0.0.0/8", // loopback
  "169.254.0.0/16", // link-local, with the clouds' metadata address
  "192.0.0.0/24", "192.88.99.0/24", "192.0.2.0/24", "198.51.100.0/24", "203.0.113.0/24", // protocol assignments, the old 6to4 relay, documentation
  "168.63.129.16/32", // public by its number, and inside a cloud: Azure's own services for a machine
  "198.18.0.0/15", // benchmarks
  "224.0.0.0/4", "240.0.0.0/4", // multicast, reserved, broadcast
  "::/3", "4000::/2", "8000::/1", // all that is not 2000::/3
  "2001::/23", "2001:db8::/32", "2002::/16", "3fff::/20", // tunnels that carry an IPv4 address, documentation
];

/** The eight groups of an IPv6 address, or none if it is not one. */
function groups(address: string): number[] {
  // URL writes every form the same way: short, in hexadecimal, no dotted tail.
  const [head = "", tail] = new URL(`http://[${address}]`).hostname.slice(1, -1).split("::");
  const read = (part = "") => (part ? part.split(":").map((group) => parseInt(group, 16)) : []);
  const first = read(head), last = read(tail);
  return [...first, ...Array<number>(8 - first.length - last.length).fill(0), ...last];
}

/** The IPv4 address an IPv6 one stands for: mapped (::ffff:0:0/96), or through NAT64 (64:ff9b::/96). */
function carried(address: string): string | undefined {
  const g = groups(address);
  const prefix = g.slice(0, 6).join(":");
  if (prefix !== `0:0:0:0:0:${0xffff}` && prefix !== `${0x64}:${0xff9b}:0:0:0:0`) return undefined;
  return [g[6]! >> 8, g[6]! & 255, g[7]! >> 8, g[7]! & 255].join(".");
}

function refuser(refused: readonly string[]): (address: string) => boolean {
  // One list for each family: a list of both compares an IPv4 address with the IPv6 ranges too.
  const v4 = new BlockList(), v6 = new BlockList();
  for (const range of refused) {
    const [network, prefix] = range.split("/") as [string, string];
    if (isIP(network) === 4) v4.addSubnet(network, Number(prefix), "ipv4");
    else v6.addSubnet(network, Number(prefix), "ipv6");
  }
  return (written) => {
    const address = written.replace(/%.*$/, "");
    if (isIP(address) === 4) return v4.check(address, "ipv4");
    if (isIP(address) !== 6) return true;
    const inside = carried(address);
    return inside ? v4.check(inside, "ipv4") : v6.check(address, "ipv6");
  };
}

/** Whether an IP address, as text, is one of the internet's. Anything that is not an IP address is not. */
export const isPublicAddress = ((refused) => (address: string): boolean => !refused(address))(refuser(NOT_PUBLIC));

export const notPublic = (host: string): PublicFetchError => new PublicFetchError("host-refused", `${host} is not at a public address: nothing is asked of it`);

export interface GuardedFetchOptions {
  /** The ranges refused. Only a test, whose servers are on this machine, gives fewer than `NOT_PUBLIC`. */
  refused?: readonly string[];
  /** Tests: another resolver of names. */
  lookup?: typeof resolve;
}

/**
 * A `fetch` that connects only to public addresses, by its own connections: no
 * proxy, no pool shared with the process. It rejects with the `PublicFetchError`
 * itself (`host-refused`). It holds addresses alone: `fetchPublic` and
 * `fetchFrom`, which ask by it, hold the rest.
 */
export function createGuardedFetch({ refused = NOT_PUBLIC, lookup = resolve }: GuardedFetchOptions = {}): typeof fetch {
  const isRefused = refuser(refused);
  const guarded: LookupFunction = (hostname, options, callback) => {
    lookup(hostname, { ...options, all: true }, (error, addresses) => {
      if (error) return callback(new PublicFetchError("unresolved", `${hostname}: its name did not resolve here, and no proxy is used to reach it`, { cause: error }), "");
      // One that is not public refuses the name: which of them is connected to is not ours to say.
      if (addresses.length === 0 || addresses.some(({ address }) => isRefused(address))) return callback(notPublic(hostname), "");
      if (options.all) return callback(null, addresses);
      return callback(null, addresses[0]!.address, addresses[0]!.family);
    });
  };
  const connect = buildConnector({ lookup: guarded } as buildConnector.BuildOptions);
  // Some APIs echo their answer in a header (ccMixter's X-JSON), past Node's limit: 1 MiB. Connections are kept a second.
  const dispatcher = new Agent({
    maxHeaderSize: 1024 * 1024, keepAliveTimeout: 1000, keepAliveMaxTimeout: 1000,
    // An address written as numbers is never looked up, so it is held here.
    connect: (options, callback) => (isIP(options.hostname) && isRefused(options.hostname) ? callback(notPublic(options.hostname), null) : connect(options, callback)),
  });
  return (async (url: string, init?: RequestInit) => {
    try {
      return await undiciFetch(url, {
        method: init?.method, headers: init?.headers as Record<string, string> | undefined,
        body: init?.body as never, signal: init?.signal, redirect: init?.redirect, dispatcher,
      });
    } catch (error) {
      // fetch says "fetch failed" of everything, and why in its cause.
      throw (error as Error).cause instanceof PublicFetchError ? (error as Error).cause : error;
    }
  }) as unknown as typeof fetch;
}

/** The one `fetchPublic` and `fetchFrom` ask by. */
export const guardedFetch: typeof fetch = createGuardedFetch();
