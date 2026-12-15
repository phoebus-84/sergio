// The name the gateway is called by (#221, ADR-0071).
//
// A browser holds a page to its origin by the page's name, not by the
// address that name leads to. A page of `evil.example` whose name is pointed
// at 127.0.0.1 after it loads (a DNS rebinding) reaches the gateway as its own
// origin, and reads what it answers. What closes it is the gateway's
// refusing a `Host` it is not configured for: the rebinding page still sends
// its own name.

/** The names every gateway answers to, at the port it bound: its loopback addresses. */
export const LOOPBACK_NAMES = Object.freeze(["127.0.0.1", "localhost", "[::1]"]);

export interface HostNames {
  /**
   * The names configured beside the loopback ones (`allowedHosts`, and the
   * bound host when it is a name rather than a wildcard): `name`, answered at
   * the bound port, or `name:port`, answered at that port only (a proxy in
   * front of the gateway).
   */
  configured: readonly string[];
  /** The port the gateway bound; null before it listens, and for a request that came over no socket (injected). */
  port: number | null;
}

/** `host` and its port, lower-cased, or null when it is no `Host` value. */
function split(value: string): { name: string; port: number | null } | null {
  const match = /^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(?::([0-9]{1,5}))?$/.exec(value.trim().toLowerCase());
  if (!match) return null;
  return { name: match[1]!, port: match[2] === undefined ? null : Number(match[2]) };
}

/**
 * Whether a request whose `Host` is `header` is one this gateway answers.
 *
 * A loopback name is answered at the port the gateway bound; a `Host`
 * without a port names port 80, so it is answered only by a gateway bound to
 * 80. A configured `name` the same; a configured `name:port` at that port.
 *
 * With no port (before the gateway listens, or for a request injected by its
 * own code or tests, whose `Host` is `localhost:80`, and which came over no
 * socket) a loopback name is answered at any port. Another name is refused
 * even then.
 */
export function hostAllowed(header: string | undefined, names: HostNames): boolean {
  if (!header) return false;
  const host = split(header);
  if (!host) return false;
  const port = host.port ?? 80;
  if (LOOPBACK_NAMES.includes(host.name)) return names.port === null || port === names.port;
  for (const entry of names.configured) {
    const allowed = split(entry);
    if (!allowed || allowed.name !== host.name) continue;
    if (allowed.port !== null ? port === allowed.port : names.port === null || port === names.port) return true;
  }
  return false;
}

/** The configured names of a gateway bound to `host`: the list, and the host itself when it is a name and not a wildcard. */
export function configuredHostNames(host: string, allowedHosts: readonly string[]): string[] {
  const wildcard = host === "" || host === "0.0.0.0" || host === "::" || host === "[::]";
  const bound = wildcard ? [] : [host.includes(":") && !host.startsWith("[") ? `[${host}]` : host];
  return [...bound, ...allowedHosts];
}
