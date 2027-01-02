// An upload whose body ends before its file does, or is none: refused with an error,
// nothing of it is written, and the next upload is taken.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { connect } from "node:net";
import multipart from "@fastify/multipart";
import Fastify, { type FastifyRequest } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { registerErrorHandler } from "../src/errors/middleware.js";
import { ErrorCode, GatewayError } from "../src/errors/index.js";
import { UPLOAD_LIMITS, filesSent } from "../src/lib/multipart-files.js";
import { GatewayApart, LEVELS, type Who } from "./support/gateway-apart.js";

const gateway = new GatewayApart();
beforeAll(() => gateway.start());
beforeEach(() => gateway.library());
afterAll(() => gateway.close());

const HEAD = (name: string, type = "text/plain"): string => `--b\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`;
const DIR = (name: string): string => `--b\r\nContent-Disposition: form-data; name="dir"\r\n\r\n${name}\r\n`;
const WHOLE = `${HEAD("whole.txt")}all of it\r\n`;
/** Each body, which ends where it is said to end. */
const BODIES: Record<string, string> = {
  "nothing": "",
  "no part": "some bytes",
  "a part's first line": "--b\r\n",
  "a part's head, cut": "--b\r\nContent-Disposition: form-data; na",
  "a file with no bytes yet": HEAD("cut.txt"),
  "a file cut after some bytes": `${HEAD("cut.txt")}some`,
  "a file cut at its end": `${HEAD("cut.txt")}some\r\n--b`,
  "a long file, cut": `${HEAD("cut.txt")}${"x".repeat(300_000)}`,
  "a whole file, then one cut": `${WHOLE}${HEAD("cut.txt")}some`,
  "a whole file, then a long one, cut": `${WHOLE}${HEAD("cut.txt")}${"x".repeat(300_000)}`,
  "a whole file, then a head that is cut": `${WHOLE}--b\r\nContent-Disposition: form-data; na`,
  "a whole file, and no last line": WHOLE,
  "a folder, cut": '--b\r\nContent-Disposition: form-data; name="dir"\r\n\r\nsom',
  "a folder, then a file cut": `--b\r\nContent-Disposition: form-data; name="dir"\r\n\r\nsome\r\n${HEAD("cut.txt")}some`,
  "a head with no end, before a whole file": `--b\r\nContent-Disposition: form-data; name="dir"\r\nsome\r\n${WHOLE}--b--\r\n`,
  "a long head with no end, after a whole file": `${WHOLE}--b\r\nContent-Disposition: form-data; name="file"; filename="${"x".repeat(300_000)}"\r\n--b--\r\n`,
  "a file with no name": '--b\r\nContent-Disposition: form-data; name="file"\r\nContent-Type: application/octet-stream\r\n\r\nsome\r\n--b--\r\n',
};

const sent = (who: Who, url: string, body: string, type = "multipart/form-data; boundary=b"): Promise<{ status: number; body: any }> =>
  gateway.answered("an upload", gateway.send(who, url, body, { "content-type": type }));

describe.each(Object.entries(LEVELS))("%s", (_level, { at, files }) => {
  const url = `${files}/upload`;
  const good = async (who: Who): Promise<void> => {
    const { status, body } = await sent(who, url, `${WHOLE}--b--\r\n`);
    expect([status, body.uploaded]).toEqual([201, [{ path: "whole.txt", size: 9 }]]);
    expect(readFileSync(gateway.at(at, "whole.txt"), "utf-8")).toBe("all of it");
  };

  it.each(Object.entries(BODIES))("%s: refused, and nothing is written", async (_what, body) => {
    for (const who of ["agent", "person"] as const) {
      gateway.library();
      const before = readdirSync(gateway.at(at), { recursive: true }).map(String).sort();
      const answer = await sent(who, url, body);
      expect([answer.status, answer.body.error, typeof answer.body.message]).toEqual([400, "BAD_REQUEST", "string"]);
      expect(readdirSync(gateway.at(at), { recursive: true }).map(String).sort()).toEqual(before);
      await good(who);
    }
  });

  it("a body of no boundary is refused", async () => {
    for (const who of ["agent", "person"] as const) {
      expect((await sent(who, url, WHOLE, "multipart/form-data")).status).toBe(400);
      await good(who);
    }
  });

  it("whoever goes before the file is sent leaves nothing of it", async () => {
    for (const who of ["agent", "person"] as const) {
      gateway.library();
      await gateway.leave(who, url, `${WHOLE}${HEAD("cut.txt")}some`, { "content-type": "multipart/form-data; boundary=b", "content-length": "100000" });
      expect(existsSync(gateway.at(at, "whole.txt"))).toBe(false);
      await good(who);
    }
  });
});

describe.each(Object.entries(LEVELS))("%s, of an upload that is whole", (_level, { at, files }) => {
  const url = `${files}/upload`;
  it("puts each file in the folder said last before it", async () => {
    for (const who of ["agent", "person"] as const) {
      gateway.library();
      const { status, body } = await sent(who, url, `${DIR("a")}${HEAD("one")}1\r\n${HEAD("two")}2\r\n${DIR("b")}${HEAD("three")}3\r\n--b--\r\n`);
      expect([status, body.uploaded.map((file: { path: string }) => file.path)]).toEqual([201, ["a/one", "a/two", "b/three"]]);
      expect(readFileSync(gateway.at(at, "a/two"), "utf-8")).toBe("2");
    }
  });

  it.each(["", "..", "."])("a file whose name is %j is refused for that", async (name) => {
    for (const who of ["agent", "person"] as const) {
      expect(await sent(who, url, `${HEAD(name)}some\r\n--b--\r\n`)).toMatchObject({ status: 400, body: { error: "BAD_REQUEST", message: "One of the upload's files has no name. Nothing of it was written." } });
    }
  });

  it("of more parts, or more files, than there may be is refused", async () => {
    const field = '--b\r\nContent-Disposition: form-data; name="a"\r\n\r\nx\r\n';
    for (const who of ["agent", "person"] as const) {
      for (const [body, message] of [[field.repeat(1_000), "reach parts limit"], [Array.from({ length: 20 }, (_, i) => `${HEAD(`f${i}`)}x\r\n`).join(""), "reach files limit"]] as const) {
        expect(await sent(who, url, `${body}${WHOLE}--b--\r\n`)).toMatchObject({ status: 413, body: { error: "PAYLOAD_TOO_LARGE", message } });
        expect(existsSync(gateway.at(at, "whole.txt"))).toBe(false);
      }
      expect((await sent(who, url, `${field.repeat(999)}${WHOLE}--b--\r\n`)).status).toBe(201);
      gateway.library();
    }
  });
});

describe("the files of a body", () => {
  const files = (request: FastifyRequest, limits?: Parameters<typeof filesSent>[2]) => filesSent(request, async (dir, name) => {
    if (dir === "..") throw new GatewayError({ code: ErrorCode.FORBIDDEN, message: "not there" });
    return [dir, name];
  }, limits);

  /** An app that listens, and a body sent to it a piece at a time: what came of its files, and how much of it was read by a little after. */
  const overTime = async (pieces: (string | Buffer)[], between: (index: number) => void | Promise<void> = () => {}): Promise<{ came: unknown; read: number }> => {
    const app = Fastify({ forceCloseConnections: true });
    await app.register(multipart);
    const became = new Promise<{ came: unknown; read: number }>((resolve) => {
      app.post("/", async (request) => {
        const came = await files(request).then((sent) => sent.map(({ place, bytes }) => [place, bytes.length]), (error: Error) => error.message);
        await new Promise((wait) => setTimeout(wait, 100));
        resolve({ came, read: request.raw.socket.bytesRead });
        return "";
      });
    });
    const { port } = new URL(await app.listen({ port: 0, host: "127.0.0.1" }));
    const socket = connect(Number(port), "127.0.0.1");
    socket.on("error", () => { /* it is not read to its end */ });
    socket.write(`POST / HTTP/1.1\r\nhost: a\r\ncontent-type: multipart/form-data; boundary=b\r\ncontent-length: ${pieces.reduce((sum, piece) => sum + piece.length, 0)}\r\n\r\n`);
    for (const [i, piece] of pieces.entries()) {
      socket.write(piece);
      await between(i);
    }
    const answer = await became;
    socket.destroy();
    await app.close();
    return answer;
  };

  it("are made one each as its own part ends, and its pieces are let go", async () => {
    const concat = vi.spyOn(Buffer, "concat");
    try {
      const ours = () => concat.mock.calls.filter((_call, i) => (concat.mock.results[i]!.value as Buffer).length === 200_000);
      const size = "x".repeat(200_000);
      const { came } = await overTime([`${HEAD("one")}${size}\r\n--b`, `${HEAD("two").slice(3)}${size}`, "\r\n--b--\r\n"], async (i) => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        // The second is still being sent when the first is whole.
        expect(ours().map(([pieces]) => pieces.length)).toEqual(i === 2 ? [0, 0] : [0]);
      });
      expect(came).toEqual([[["", "one"], 200_000], [["", "two"], 200_000]]);
    } finally {
      concat.mockRestore();
    }
  });

  it("are asked of where they go as they begin: what is refused there is not read to its end", async () => {
    const long = Buffer.alloc(64 * 2 ** 20, "x");
    const { came, read } = await overTime([`${DIR("..")}${HEAD("one")}`, long, "\r\n--b--\r\n"]);
    expect(came).toBe("not there");
    expect(read).toBeLessThan(long.length / 8);
  });

  it("are none once whoever sent them has gone", async () => {
    const app = Fastify();
    await app.register(multipart);
    const became = new Promise((resolve) => {
      app.post("/", async (request) => { await files(request).then(() => resolve("files"), () => resolve("none")); return ""; });
    });
    const { port } = new URL(await app.listen({ port: 0, host: "127.0.0.1" }));
    const socket = connect(Number(port), "127.0.0.1");
    socket.write(`POST / HTTP/1.1\r\nhost: a\r\ncontent-type: multipart/form-data; boundary=b\r\ncontent-length: 9999\r\n\r\n${HEAD("one")}1`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    socket.destroy();
    expect(await became).toBe("none");
    await app.close();
  });

  it("are no longer than they may be", async () => {
    const app = Fastify();
    registerErrorHandler(app);
    await app.register(multipart);
    app.post("/", async (request) => (await files(request, { fileSize: 10 })).length);
    const ask = (body: string) => app.inject({ method: "POST", url: "/", headers: { "content-type": "multipart/form-data; boundary=b" }, payload: body });
    expect((await ask(`${HEAD("one")}${"x".repeat(10)}\r\n--b--\r\n`)).statusCode).toBe(200);
    const concat = vi.spyOn(Buffer, "concat");
    try {
      expect((await ask(`${HEAD("one")}${"x".repeat(11)}\r\n--b--\r\n`)).json()).toMatchObject({ error: "PAYLOAD_TOO_LARGE", message: "request file too large" });
      // What is not taken is not made one either.
      expect(concat.mock.results.filter(({ value }) => String(value) === "x".repeat(10))).toEqual([]);
    } finally {
      concat.mockRestore();
    }
    await app.close();
  });

  it("are held to the limits the plugin set, and to those of its parser", () => {
    expect(UPLOAD_LIMITS).toEqual({ fileSize: 512 * 2 ** 20, files: 20, parts: 1_000, fieldSize: 2 ** 20, headerPairs: 2_000, headerSize: 80 * 2 ** 10 });
  });
});
