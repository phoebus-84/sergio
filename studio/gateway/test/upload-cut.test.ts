// An upload whose body ends before its file does, or is none: refused with an error,
// nothing of it is written, and the next upload is taken.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { connect } from "node:net";
import multipart from "@fastify/multipart";
import Fastify from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { registerErrorHandler } from "../src/errors/middleware.js";
import { filesSent } from "../src/lib/multipart-files.js";
import { GatewayApart, LEVELS, type Who } from "./support/gateway-apart.js";

const gateway = new GatewayApart();
beforeAll(() => gateway.start());
beforeEach(() => gateway.library());
afterAll(() => gateway.close());

const HEAD = (name: string, type = "text/plain"): string => `--b\r\nContent-Disposition: form-data; name="file"; filename="${name}"\r\nContent-Type: ${type}\r\n\r\n`;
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

describe("the files of a body", () => {
  const ask = async (body: string): Promise<{ status: number; body: any }> => {
    const app = Fastify();
    registerErrorHandler(app);
    await app.register(multipart);
    app.post("/", async (request) => (await filesSent(request, { fileSize: 10, files: 2 })).map(({ dir, name, bytes }) => [dir, name, bytes.toString()]));
    const answer = await app.inject({ method: "POST", url: "/", headers: { "content-type": "multipart/form-data; boundary=b" }, payload: body });
    await app.close();
    return { status: answer.statusCode, body: answer.json() };
  };
  const DIR = (name: string): string => `--b\r\nContent-Disposition: form-data; name="dir"\r\n\r\n${name}\r\n`;

  it("are each in the folder said last before it", async () => {
    expect(await ask(`${HEAD("one")}1\r\n${DIR("a")}${HEAD("two")}2\r\n--b--\r\n`)).toEqual({ status: 200, body: [["", "one", "1"], ["a", "two", "2"]] });
  });

  it("are none once whoever sent them has gone", async () => {
    const app = Fastify();
    await app.register(multipart);
    const became = new Promise((resolve) => {
      app.post("/", async (request) => { await filesSent(request).then(() => resolve("files"), () => resolve("none")); return ""; });
    });
    const { port } = new URL(await app.listen({ port: 0, host: "127.0.0.1" }));
    const socket = connect(Number(port), "127.0.0.1");
    socket.write(`POST / HTTP/1.1\r\nhost: a\r\ncontent-type: multipart/form-data; boundary=b\r\ncontent-length: 9999\r\n\r\n${HEAD("one")}1`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    socket.destroy();
    expect(await became).toBe("none");
    await app.close();
  });

  it("are no longer, and no more, than they may be", async () => {
    expect(await ask(`${HEAD("one")}${"x".repeat(10)}\r\n--b--\r\n`)).toMatchObject({ status: 200 });
    for (const body of [`${HEAD("one")}${"x".repeat(11)}\r\n--b--\r\n`, `${HEAD("one")}1\r\n${HEAD("two")}2\r\n${HEAD("three")}3\r\n--b--\r\n`]) {
      expect(await ask(body)).toMatchObject({ status: 413, body: { error: "PAYLOAD_TOO_LARGE" } });
    }
  });
});
