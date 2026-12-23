import { afterEach, describe, expect, it } from "vitest";
import { createServer, type RequestListener, type Server } from "node:http";
import type { lookup as resolve } from "node:dns";
import { fetchFrom, fetchPublic } from "../src/index.js";
import { createGuardedFetch, isPublicAddress, NOT_PUBLIC, guardedFetch } from "../src/public-address.js";

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
});
/** A server on this machine; how many connections were made to it. */
async function local(answer: RequestListener = (_req, res) => void res.end("inside")) {
  const server = createServer(answer);
  const seen = { connections: 0, port: 0 };
  server.on("connection", () => { seen.connections++; });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  servers.push(server);
  seen.port = (server.address() as { port: number }).port;
  return seen;
}
/** Names that resolve to what is said, one answer for each time they are asked. */
function names(answers: Record<string, string[][]>) {
  const asked: string[] = [];
  const lookup = ((name: string, _options: unknown, callback: (error: Error | null, found: { address: string; family: number }[]) => void) => {
    asked.push(name);
    const queue = answers[name]!;
    const found = queue.length > 1 ? queue.shift()! : queue[0]!;
    callback(null, found.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })));
  }) as unknown as typeof resolve;
  return { lookup, asked };
}
const refusal = { code: "host-refused" };
/** What a test's own server needs: loopback alone is let through. */
const RELAXED = NOT_PUBLIC.filter((range) => range !== "127.0.0.0/8");

const INSIDE: Record<string, string[]> = {
  loopback: ["127.0.0.1", "127.255.255.254", "::1"],
  "private": ["10.0.0.1", "10.255.255.255", "172.16.0.1", "172.31.255.255", "192.168.0.1", "192.168.255.255", "fc00::1", "fdff::1"],
  "link-local": ["169.254.0.1", "169.254.169.254", "fe80::1", "febf::1", "fe80::1%eth0"],
  "carrier-grade NAT": ["100.64.0.1", "100.127.255.255"],
  unspecified: ["0.0.0.0", "0.1.2.3", "::"],
  multicast: ["224.0.0.1", "239.255.255.255", "ff02::1"],
  "reserved, broadcast": ["240.0.0.1", "255.255.255.255"],
  "a cloud's own, and the old 6to4 relay": ["168.63.129.16", "::ffff:168.63.129.16", "192.88.99.1"],
  "IPv4 written in IPv6": ["::ffff:127.0.0.1", "::ffff:a00:1", "::ffff:169.254.169.254", "64:ff9b::10.0.0.1", "::127.0.0.1", "2002:7f00:1::", "2001:0:a00:1::"],
  "documentation, benchmarks": ["192.0.2.1", "198.18.0.1", "198.51.100.1", "203.0.113.1", "2001:db8::1", "3fff::1"],
  "not an address": ["", "localhost", "1.2.3"],
};
const OUTSIDE = ["1.1.1.1", "9.255.255.255", "11.0.0.0", "100.63.255.255", "100.128.0.0", "126.255.255.255", "128.0.0.0", "169.253.255.255", "169.255.0.0", "172.15.255.255", "172.32.0.0",
  "192.167.255.255", "168.63.129.15", "168.63.129.17", "192.88.98.255", "192.88.100.0", "192.169.0.0", "223.255.255.255", "2606:4700:4700::1111", "2a00:1450::1", "::ffff:1.1.1.1", "64:ff9b::1.1.1.1"];

describe("a public address", () => {
  it.each(Object.entries(INSIDE))("is not one of %s", (_family, addresses) => {
    expect(addresses.filter(isPublicAddress)).toEqual([]);
  });
  it("is every other, up to the edge of what is refused", () => {
    expect(OUTSIDE.filter((address) => !isPublicAddress(address))).toEqual([]);
  });
});

describe("a connection", () => {
  it("is not made to an address written as numbers, in any way of writing it", async () => {
    const { port } = await local();
    const literal = Object.entries(INSIDE).filter(([family]) => family !== "not an address").flatMap(([, all]) => all).filter((a) => !a.includes("%"));
    for (const address of literal) await expect(guardedFetch(`http://${address.includes(":") ? `[${address}]` : address}:${port}/`), address).rejects.toMatchObject(refusal);
    for (const written of ["2130706433", "0x7f.1", "017700000001", "127.1", "0"]) await expect(guardedFetch(`http://${written}:${port}/`), written).rejects.toMatchObject(refusal);
  });

  it("is not made to a name of this machine, by the client as it is made", async () => {
    const seen = await local();
    await expect(guardedFetch(`http://localhost:${seen.port}/`)).rejects.toMatchObject(refusal);
    for (const host of ["localhost", "127.0.0.1", "[::1]", "169.254.169.254"]) {
      for (const asked of [fetchPublic(`https://${host}/`, { maxBytes: 1 }), fetchFrom([host], `https://${host}/`, { maxBytes: 1 })]) {
        await expect(asked, host).rejects.toMatchObject({ ...refusal, message: expect.stringContaining(host.replace(/[[\]]/g, "")) });
      }
    }
    expect(seen.connections).toBe(0);
  });

  it("is not made to a name that resolves to an address that is not public, alone or among others", async () => {
    const seen = await local();
    const { lookup } = names({ "one.example": [["127.0.0.1"]], "mixed.example": [["1.1.1.1", "127.0.0.1"]], "six.example": [["::ffff:127.0.0.1"]], "none.example": [[]] });
    const fetch = createGuardedFetch({ lookup });
    for (const name of ["one", "mixed", "six", "none"]) {
      const error = await fetch(`http://${name}.example:${seen.port}/`).catch((e) => e);
      expect(error).toMatchObject(refusal);
      expect(error.message).toContain(`${name}.example`);
      expect(error.message).not.toContain("127.0.0.1");
    }
    expect(seen.connections).toBe(0);
  });

  it("says of a name that does not resolve that it does not, and that no proxy is used", async () => {
    const failing = (code: string) => createGuardedFetch({ lookup: ((_n: string, _o: unknown, done: (e: Error) => void) => done(Object.assign(new Error(`getaddrinfo ${code}`), { code }))) as unknown as typeof resolve });
    for (const code of ["ENOTFOUND", "EAI_AGAIN"]) {
      await expect(failing(code)("https://gone.example/")).rejects.toMatchObject({ name: "PublicFetchError", code: "unresolved", message: expect.stringMatching(/gone\.example.*did not resolve.*proxy/), cause: { code } });
    }
  });

  it("is made to the address that was looked at: a name that changes is looked at again", async () => {
    const seen = await local((_req, res) => void res.writeHead(200, { connection: "close" }).end("ok"));
    const { lookup, asked } = names({ "turns.example": [["127.0.0.1"], ["10.0.0.1"]] });
    const fetch = createGuardedFetch({ lookup, refused: RELAXED });
    const url = `http://turns.example:${seen.port}/`;
    expect(await (await fetch(url)).text()).toBe("ok");
    expect(asked).toEqual(["turns.example"]);
    await expect(fetch(url)).rejects.toMatchObject(refusal);
    expect(asked).toHaveLength(2);
    expect(seen.connections).toBe(1);
  });

  it("is held the same where a redirect is followed", async () => {
    const seen = await local((req, res) => void res.writeHead(302, { location: req.url === "/number" ? "http://10.0.0.1/" : "http://inside.example/" }).end());
    const { lookup } = names({ "outside.example": [["127.0.0.1"]], "inside.example": [["192.168.1.1"]] });
    const fetch = createGuardedFetch({ lookup, refused: RELAXED });
    for (const path of ["number", "name"]) await expect(fetch(`http://outside.example:${seen.port}/${path}`)).rejects.toMatchObject(refusal);
    expect(seen.connections).toBeGreaterThan(0);
  });
});
