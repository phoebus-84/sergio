// What a piece asks of the network when it may: the addresses are the piece's,
// and those a sample pack's list names, so each is asked over https and at a
// public address alone, every redirect too.

import { fetchPublic } from "@av/public-fetch";

/**
 * The browser has no network of its own: no name and no address resolves in it,
 * and WebRTC may send nothing but through a proxy, which it has not. What a page
 * asks for is answered by the renderer's route, before the browser would look for it.
 */
export const NO_NETWORK = ["--host-resolver-rules=MAP * ~NOTFOUND", "--webrtc-ip-handling-policy=disable_non_proxied_udp", "--force-webrtc-ip-handling-policy=disable_non_proxied_udp"];

/** The most one answer may be: 256 MiB. A sample is a few MB; this is some 25 minutes of 16-bit stereo sound. */
export const MAX_SAMPLE_BYTES = 256 * 1024 ** 2;

/** Of what the page would send, what says nothing of who asks. */
const SENT = ["accept", "content-type", "origin", "referer", "user-agent"];
/** Of what came, what was true of the bytes on their way and not of these. */
const ON_THE_WAY = ["content-encoding", "content-length", "transfer-encoding", "connection"];

export interface Asked { url: string; method: string; headers: Record<string, string>; body?: Uint8Array | null }

export async function fetchForPiece(asked: Asked, options: { fetch?: typeof fetch } = {}): Promise<{ ok: boolean; status: number; headers: Record<string, string>; body: Buffer }> {
  const only = (headers: Iterable<[string, string]>, keep: (name: string) => boolean) => Object.fromEntries([...headers].filter(([name]) => keep(name.toLowerCase())));
  const response = await fetchPublic(asked.url, {
    method: asked.method, maxBytes: MAX_SAMPLE_BYTES, plainHeaders: ["origin"],
    headers: only(Object.entries(asked.headers), (name) => SENT.includes(name)),
    ...(asked.body ? { body: asked.body } : {}), ...options,
  });
  return {
    ok: response.ok, status: response.status, headers: only(response.headers, (name) => !ON_THE_WAY.includes(name)),
    body: Buffer.from(await response.arrayBuffer()),
  };
}
