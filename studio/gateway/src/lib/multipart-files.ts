import { Busboy, type BusboyInstance } from "@fastify/busboy";
import type { FastifyRequest } from "fastify";
import { ErrorCode, GatewayError } from "../errors/index.js";

/**
 * What an upload may hold, so that a stray request fills neither the library's
 * disk nor the gateway's memory: how long a file may be and how many there may
 * be; and of any part, a field among them, how many, how long a field's value
 * and a part's head.
 */
export const UPLOAD_LIMITS = { fileSize: 512 * 1024 * 1024, files: 20, parts: 1000, fieldSize: 1024 * 1024, headerPairs: 2000, headerSize: 80 * 1024 } as const;

/** A file as a body holds it, and what was said of the place it is for. */
export interface SentFile<T> { place: T; bytes: Buffer }

const refusal = (why: string): GatewayError => new GatewayError({ code: ErrorCode.BAD_REQUEST, message: `${why}. Nothing of it was written.`, statusCode: 400 });
const notWhole = (why: string): GatewayError => refusal(`The upload is not whole: ${why}`);

/**
 * The files of a multipart body, once all of it is read; else it rejects: with
 * a 400 for a body that is not whole, a 413 for one past its limits. The body
 * is read to its end before anything else is waited for, and each of its parts
 * is heard from the moment it is there: a part that is cut says so by itself,
 * whoever is listening.
 *
 * `placeOf` is asked of each file as its part begins, with the `dir` said last
 * before it and the name it is sent by. What it rejects with is the answer, and
 * nothing more of the body is read for it.
 */
export function filesSent<T>(request: FastifyRequest, placeOf: (dir: string, name: string) => Promise<T>, limits: Partial<Record<keyof typeof UPLOAD_LIMITS, number>> = UPLOAD_LIMITS): Promise<SentFile<T>[]> {
  const { raw } = request;
  const { FilesLimitError, PartsLimitError, RequestFileTooLargeError } = request.server.multipartErrors;
  return new Promise((resolve, reject) => {
    const files: { place: Promise<T>; bytes: Buffer }[] = [];
    let dir = "";
    let isRefused = false;
    const refuse = (error: unknown): void => {
      isRefused = true;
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
        refuse(refusal("One of the upload's files has no name"));
        return;
      }
      const file = { place: placeOf(dir, name), bytes: Buffer.alloc(0) };
      files.push(file);
      file.place.catch(refuse);
      // Made one as its part ends, and its pieces let go: no more than one file is held twice.
      const pieces: Buffer[] = [];
      part.on("data", (piece: Buffer) => { pieces.push(piece); });
      part.on("end", () => {
        if (!isRefused) file.bytes = Buffer.concat(pieces);
        pieces.length = 0;
      });
      part.on("limit", () => refuse(new RequestFileTooLargeError()));
    });
    body.on("filesLimit", () => refuse(new FilesLimitError()));
    body.on("partsLimit", () => refuse(new PartsLimitError()));
    body.on("error", (error) => refuse(notWhole((error as Error).message)));
    body.on("finish", () => resolve(Promise.all(files.map(async ({ place, bytes }) => ({ place: await place, bytes })))));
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
