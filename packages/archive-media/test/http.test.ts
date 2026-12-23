import { describe, expect, it, vi } from "vitest";
import { createHttp, MAX_ANSWER_BYTES } from "../src/http.js";

describe("HTTP cancellation", () => {
  it("does not contact the provider or accounting endpoint when pre-aborted", async () => {
    const signal = AbortSignal.abort(), fetcher = vi.fn() as unknown as typeof fetch;
    const http = createHttp({ userAgent: "test", signal, fetch: fetcher });
    await expect(http.json("https://example.org/metadata")).rejects.toThrow();
    await expect(http.notify!("https://example.org/accounting", { method: "GET" })).rejects.toThrow();
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("passes caller cancellation to an in-flight provider request", async () => {
    const controller = new AbortController();
    let started!: () => void;
    const ready = new Promise<void>((resolve) => { started = resolve; });
    const fetcher = vi.fn((_url: unknown, init: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init.signal!.addEventListener("abort", () => reject(init.signal!.reason), { once: true }); started();
    })) as unknown as typeof fetch;
    const request = createHttp({ userAgent: "test", signal: controller.signal, fetch: fetcher }).json("https://example.org/metadata");
    const rejected = expect(request).rejects.toThrow();
    await ready; controller.abort(); await rejected;
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("interrupts a thirty-second Retry-After wait instead of retrying a cancelled request", async () => {
    const controller = new AbortController();
    const fetcher = vi.fn(async () => new Response("", { status: 429, headers: { "retry-after": "30" } })) as unknown as typeof fetch;
    const request = createHttp({ userAgent: "test", signal: controller.signal, fetch: fetcher }).json("https://example.org/rate-limited");
    const rejected = expect(request).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 25));
    controller.abort(); await rejected;
    expect(fetcher).toHaveBeenCalledTimes(1);
  }, 1000);
});

describe("a JSON answer held to hosts and a size", () => {
  const http = (serve: (url: string) => Response, asked: string[] = []) => createHttp({ userAgent: "test", minIntervalMs: 0, fetch: (async (url: string) => { asked.push(url); return serve(url); }) as typeof fetch });

  it("follows a redirect within its hosts, over https, and asks no other", async () => {
    const asked: string[] = [];
    const moved = (location: string) => http((url) => (url.endsWith("/a") ? new Response(null, { status: 302, headers: { location } }) : Response.json({ ok: true })), asked);
    await expect(moved("/b").json("https://example.org/a", { allowedHosts: ["example.org"] })).resolves.toEqual({ ok: true });
    for (const location of ["https://example.com/b", "http://example.org/b", "https://10.0.0.1/b"]) await expect(moved(location).json("https://example.org/a", { allowedHosts: ["example.org"] })).rejects.toThrow(/allowlist/);
    expect(asked).toEqual(["https://example.org/a", "https://example.org/b", "https://example.org/a", "https://example.org/a", "https://example.org/a"]);
  });

  it("stops at its size, said or not, and reads one that fits whole", async () => {
    const body = JSON.stringify({ text: "è".repeat(5000) });
    const read = (maxBytes: number, headers = {}) => http(() => new Response(body, { headers })).json("https://example.org/a", { maxBytes });
    await expect(read(20_000)).resolves.toEqual({ text: "è".repeat(5000) });
    await expect(read(5000)).rejects.toMatchObject({ code: "too-large" });
    await expect(read(5000, { "content-length": "10012" })).rejects.toMatchObject({ code: "too-large" });
  });

  it("is read up to a limit when whoever asks names none", async () => {
    let sent = 0;
    // Longer than the limit, and not endless: a client with none reads it whole.
    const long = () => new Response(new ReadableStream<Uint8Array>({ pull(controller) { if (sent >= 80 * 1024 * 1024) return controller.close(); sent += 1024 * 1024; controller.enqueue(new Uint8Array(1024 * 1024).fill(32)); } }));
    await expect(http(long).json("https://example.org/a")).rejects.toMatchObject({ code: "too-large" });
    expect(sent).toBeLessThan(MAX_ANSWER_BYTES + 4 * 1024 * 1024);
  });
});
