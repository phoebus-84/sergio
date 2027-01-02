import { Busboy, type BusboyInstance } from "@fastify/busboy";
import type { FastifyRequest } from "fastify";
import { ErrorCode, GatewayError } from "../errors/index.js";

/** What an upload may hold, so that a stray request cannot fill the library's disk: the longest file, and how many. */
export const UPLOAD_LIMITS = { fileSize: 512 * 1024 * 1024, files: 20 } as const;

/** A file as a body holds it: with the `dir` said last before it, and the name it is sent by. */
export interface SentFile { dir: string; name: string; bytes: Buffer }

const notWhole = (why: string): GatewayError => new GatewayError({ code: ErrorCode.BAD_REQUEST, message: `The upload is not whole: ${why}. Nothing of it was written.`, statusCode: 400 });

/**
 * The files of a multipart body, once all of it is read; else it rejects, with
 * a 400 for a body that is not whole. The body is read to its end before
 * anything else is waited for, and each of its parts is heard from the moment
 * it is there: a part that is cut says so by itself, whoever is listening.
 */
export function filesSent(request: FastifyRequest, limits: { fileSize: number; files: number } = UPLOAD_LIMITS): Promise<SentFile[]> {
  const { raw } = request;
  const { FilesLimitError, RequestFileTooLargeError } = request.server.multipartErrors;
  return new Promise((resolve, reject) => {
    const files: { dir: string; name: string; chunks: Buffer[] }[] = [];
    let dir = "";
    const refuse = (error: Error): void => {
      raw.unpipe();
      files.length = 0;
      reject(error);
    };
    let body: BusboyInstance;
    try {
      body = new Busboy({ headers: { ...raw.headers, "content-type": raw.headers["content-type"] ?? "" }, limits });
    } catch (error) {
      reject(notWhole((error as Error).message));
      return;
    }
    body.on("field", (name, value) => { if (name === "dir") dir = value; });
    body.on("file", (_field, part, name) => {
      part.on("error", () => { /* said of the body, below */ });
      if (!name) {
        part.resume();
        refuse(notWhole("one of its files has no name"));
        return;
      }
      const file = { dir, name, chunks: [] as Buffer[] };
      files.push(file);
      part.on("data", (chunk: Buffer) => { file.chunks.push(chunk); });
      part.on("limit", () => refuse(new RequestFileTooLargeError()));
    });
    body.on("filesLimit", () => refuse(new FilesLimitError()));
    body.on("error", (error) => refuse(notWhole((error as Error).message)));
    body.on("finish", () => resolve(files.map(({ chunks, ...file }) => ({ ...file, bytes: Buffer.concat(chunks) }))));
    // All of it is given to the parser, which waits for nothing but itself: a part whose head has no end is never said, nor is the end of the body.
    raw.on("end", () => {
      const look = (): void => {
        if (body.writableLength > 0) setImmediate(look);
        else refuse(notWhole("one of its parts has no end to its head"));
      };
      setImmediate(look);
    });
    // Whoever sent it went: there is nobody to answer, and nothing more to hold.
    raw.on("error", refuse);
    raw.pipe(body);
  });
}
