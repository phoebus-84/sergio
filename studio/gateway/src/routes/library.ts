// The library's files under /library/, to whoever carries a credential
// (ADR-0071, #221).
//
// The mount was public: anything that reached the port read every file of
// every film, and a page of any site could put one in an <img> or a <video>.
// A request now carries one of:
//
// - a signature in the address, for one path and a short time
//   (`?exp=<unix seconds>&sig=<signature>`), made by `POST
//   /api/library/signatures` or by a client that holds the token;
// - the token or the operator's key in the `Authorization` header, as every
//   other route takes it.
//
// The path checked is the path served: it is read from the address as sent,
// decoded once (contracts' `canonicalLibraryPath`), and the file served is
// the one under the library with exactly those names, refused when a link
// leads out of the library or through a dot file, or when the disk found it
// under another case. Of the engine's own dot folders three things are
// served, by their exact names and through no link at all: a frame the editor
// shows (`<unit>/.cache/previews/`), a kept version of a file the mount would
// serve (`<unit>/.revisions/<path>/<id>`, ADR-0106), so that a clip that is
// not in place is played, from any point, as one that is, and the proxy of a
// file, the light copy a page scrubs
// (`<project>/.cache/media/<hash>/proxy.mp4`, ADR-0111).
//
// One name at the top of the mount is no folder of the library:
// `/library/.archive-previews/<name>` is the small picture of a result of a
// search, which previews/previews.ts gives (ADR-0109). It takes the same
// credentials, so a client signs its address as any other.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { promises as fsp } from "node:fs";
import * as path from "node:path";
import {
  LIBRARY_SIGNATURE_DEFAULT_LIFE_SECONDS,
  LIBRARY_SIGNATURE_MAX_LIFE_SECONDS,
  canonicalLibraryPath,
} from "@studio/contracts/src/library-signature.mjs";
import type { LibrarySignatures } from "@studio/contracts/bindings/ts/library-answers.ts";
import { REVISIONS_DIR } from "@studio/contracts/src/engine-records.mjs";
import { isRevisionId } from "@studio/contracts/src/file-revisions.mjs";
import { PREVIEW_PREFIX } from "@studio/contracts/src/archives.mjs";
import { PREVIEWS } from "@studio/film";
import { ErrorCode, GatewayError, refuse } from "../errors/index.js";
import { PreviewRefused, type Previews } from "../previews/previews.js";
import { contentTypeFor } from "./workspace-files.js";
import { MEASURES_DIR } from "../workspace/media-measures.js";
import { openKept, type KeptPart } from "../workspace/media-kept.js";
import { PROXY_FILE } from "../workspace/media-proxies.js";
import type { LibrarySigner } from "../auth/library-signature.js";

/** The most paths one request may ask to be signed. */
export const MAX_PATHS_PER_SIGNING = 1000;

export interface LibraryMountOptions {
  root: string;
  signer: LibrarySigner;
  /** The principal an Authorization header's value is, or undefined (auth/middleware.ts). */
  principalOf: (authorization: string) => "operator" | "agent" | undefined;
  /** The small pictures of what the searches found. */
  previews?: Pick<Previews, "read">;
  /** The clock, in Unix seconds; tests give their own. */
  now?: () => number;
}

/** What the file system is asked: real paths and a folder's names. Tests give a disk that folds case. */
export interface MountFs {
  realpath(file: string): Promise<string>;
  readdir(dir: string): Promise<string[]>;
  stat(file: string): Promise<{ isFile(): boolean }>;
}

const nodeFs: MountFs = {
  realpath: (file) => fsp.realpath(file),
  readdir: (dir) => fsp.readdir(dir),
  stat: (file) => fsp.stat(file),
};

/**
 * A 4xx in the gateway's envelope, said to the log as a refusal (as the
 * error handler says a plugin's), never as a fault: a probe of the mount is
 * not an error of the gateway. The address is not logged here: the request's
 * own line has it, with the signature hidden (logging/index.ts).
 */
function refusal(request: FastifyRequest, statusCode: 401 | 403 | 404, message: string, reason?: string): GatewayError {
  const code = statusCode === 401 ? ErrorCode.UNAUTHORIZED : statusCode === 403 ? ErrorCode.FORBIDDEN : ErrorCode.NOT_FOUND;
  request.log.info({ refused: { statusCode, ...(reason ? { reason } : {}) } }, "Request refused");
  return new GatewayError({ code, message, statusCode, ...(reason ? { details: { reason } } : {}) });
}

/** Whether a path is a frame the editor shows, as @studio/film names one (`PREVIEWS`), in a folder that is no dot folder. */
const isPreview = (segments: readonly string[]): boolean => {
  const [name = "", ...folders] = [...segments].reverse();
  return /^frame-[0-9]{6,}-r[0-9]+\.jpg$/.test(name) && folders.slice(0, PREVIEWS.length).reverse().join("/") === PREVIEWS.join("/")
    && folders.length > PREVIEWS.length && folders.slice(PREVIEWS.length).every((folder) => !folder.startsWith("."));
};

/** The path of the file a path is a kept version of, as the store names one (contracts file-revisions.mjs); null when it is none, or a version of a dot file. */
const keptVersionOf = (segments: readonly string[]): readonly string[] | null => {
  const at = segments.indexOf(REVISIONS_DIR);
  const file = segments.slice(at + 1, -1);
  return at > 0 && file.length > 0 && isRevisionId(segments.at(-1)!) && [...segments.slice(0, at), ...file].every((name) => !name.startsWith(".")) ? file : null;
};

/** Whether a path is a file's proxy, where the measures keep one (workspace/media-proxies.ts): in a project that is no dot folder, under its hash. Nothing else of that folder is. */
const isProxy = (segments: readonly string[]): boolean => {
  const [project = "", ...rest] = segments;
  const kept = MEASURES_DIR.split(path.sep);
  return rest.length === kept.length + 2 && !project.startsWith(".") && kept.every((name, at) => rest[at] === name)
    && /^[0-9a-f]{64}$/.test(rest[kept.length]!) && rest[kept.length + 1] === PROXY_FILE;
};

/** What the mount serves of the engine's own folders, by its exact name alone. */
const isOwn = (segments: readonly string[]): boolean => isPreview(segments) || keptVersionOf(segments) !== null || isProxy(segments);

/**
 * The file under `root` named by `segments`, as a path relative to the
 * library's real root, or null when none may be served: not there, not a
 * file, a dot file or one reached through a dot folder, one a link takes out
 * of the library or to a dot file, or one the disk found under another case
 * than the one asked (a disk that folds case would otherwise serve
 * `RENDER.MP4` for a signature of `RENDER.MP4` from a file named
 * `render.mp4`, which is the path signed only by accident).
 */
export async function servedFile(root: string, segments: readonly string[], fs: MountFs = nodeFs): Promise<{ realRoot: string; relative: string } | null> {
  const own = isOwn(segments);
  if (segments.length === 0 || (!own && segments.some((s) => s.startsWith(".")))) return null;
  let realRoot: string;
  let real: string;
  try {
    realRoot = await fs.realpath(root);
    real = await fs.realpath(path.join(realRoot, ...segments));
  } catch {
    return null;
  }
  const relative = path.relative(realRoot, real);
  if (relative === "" || relative.startsWith("..") || path.isAbsolute(relative)) return null;
  const parts = relative.split(path.sep);
  if (own ? parts.join("/") !== segments.join("/") : parts.some((p) => p.startsWith(".") || p === "")) return null;
  if (parts.join("/") !== segments.join("/")) {
    // A link inside the library, or a disk that found the name under
    // another case: each name asked must be one its folder holds, as written.
    for (let i = 0; i < segments.length; i++) {
      let names: string[];
      try {
        names = await fs.readdir(path.join(realRoot, ...segments.slice(0, i)));
      } catch {
        return null;
      }
      if (!names.includes(segments[i]!)) return null;
    }
  }
  try {
    if (!(await fs.stat(real)).isFile()) return null;
  } catch {
    return null;
  }
  return { realRoot, relative };
}

/** The one value of `name` in a query, or null when it is absent or given more than once. */
function single(query: URLSearchParams, name: string): string | null {
  const values = query.getAll(name);
  return values.length === 1 ? values[0]! : null;
}

/** The bytes a `Range` asks of a file of `size`: null for all of it (none asked, several, another unit), "none" for what it does not hold. */
function rangeOf(asked: string | undefined, size: number): { start: number; end: number } | "none" | null {
  if (!asked?.startsWith("bytes=") || asked.includes(",")) return null;
  const [, first = "", last = ""] = /^bytes=\s*(\d*)\s*-\s*(\d*)\s*$/.exec(asked) ?? [];
  if (first === "" && last === "") return "none";
  const start = first === "" ? size - Number(last) : Number(first);
  const end = first === "" || last === "" ? size - 1 : Math.min(Number(last), size - 1);
  return start >= 0 && start <= end ? { start, end } : "none";
}

/**
 * Answer with a part of the engine's store as it was opened, never opened
 * again by its name: with ranges and for what a client has kept, as
 * @fastify/static answers with the library's other files. A client may notice
 * that a 304 says no type and no length, that a HEAD says the file's real
 * length, that `If-Match` and `If-Unmodified-Since` are not read, and that a
 * `Range` of several parts gets the whole file, one that is malformed a 416.
 */
async function sendKept(request: FastifyRequest, reply: FastifyReply, { handle, stat }: KeptPart, type: string): Promise<FastifyReply> {
  try {
    const etag = `W/"${stat.size.toString(16)}-${stat.mtime.getTime().toString(16)}"`;
    const modified = Math.floor(stat.mtime.getTime() / 1000) * 1000;
    /** Whether the date a header gives is the file's or after it; false for none, and for what is no date. */
    const since = (date: string | undefined): boolean => date !== undefined && Date.parse(date) >= modified;
    const names = (tags: string): boolean => tags.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag.slice(2));
    const { range, "if-none-match": none, "if-modified-since": after, "if-range": held } = request.headers;
    reply.headers({ "accept-ranges": "bytes", "cache-control": "public, max-age=0", "last-modified": stat.mtime.toUTCString(), etag });
    // Asked with no-cache, a client wants the bytes whatever it has.
    const anew = /(?:^|,)\s*no-cache\s*(?:,|$)/.test(request.headers["cache-control"] ?? "");
    if (!anew && (none === undefined ? since(after) : none.trim() === "*" || names(none))) {
      await handle.close();
      return reply.code(304).send();
    }
    const fresh = typeof held !== "string" || (held.includes('"') ? names(held) : since(held));
    const part = fresh ? rangeOf(range, stat.size) : null;
    if (part === "none") {
      reply.header("content-range", `bytes */${stat.size}`);
      throw new GatewayError({ code: ErrorCode.RANGE_NOT_SATISFIABLE, message: "Range Not Satisfiable", statusCode: 416 });
    }
    const { start, end } = part ?? { start: 0, end: stat.size - 1 };
    if (part) reply.code(206).header("content-range", `bytes ${start}-${end}/${stat.size}`);
    reply.headers({ "content-type": type, "content-length": end - start + 1 });
    return reply.send(handle.createReadStream({ start, end }));
  } catch (error) {
    await handle.close().catch(() => undefined);
    throw error;
  }
}

/** A search's result's picture: a picture by its bytes, given as one and as nothing a page would run. */
async function servePreview(previews: Pick<Previews, "read">, name: string, request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  try {
    const { bytes, mime } = await previews.read(name);
    return reply.headers({
      "content-type": mime, "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; sandbox", "cache-control": "private, max-age=3600",
    }).send(bytes);
  } catch (error) {
    if (!(error instanceof PreviewRefused)) throw error;
    request.log.info({ refused: { statusCode: error.status, reason: error.code } }, "Request refused");
    return refuse(reply, error.status, error.code, error.message, error.reason ? { reason: error.reason } : undefined, error.retryable ? { retryable: true } : {});
  }
}

export function registerLibraryMount(app: FastifyInstance, options: LibraryMountOptions, fs: MountFs = nodeFs): void {
  const now = options.now ?? (() => Math.floor(Date.now() / 1000));

  const serve = async (request: FastifyRequest, reply: FastifyReply) => {
    // The address as sent: the router's own reading of it is not what the
    // signature is checked against.
    const url = request.raw.url ?? request.url;
    const mark = url.indexOf("?");
    const pathPart = mark === -1 ? url : url.slice(0, mark);
    const canonical = canonicalLibraryPath(pathPart);
    // What is said instead of a preview is no more to be guessed at than the picture is.
    if ((canonical ?? pathPart).startsWith(PREVIEW_PREFIX)) reply.header("x-content-type-options", "nosniff");
    if (!canonical) throw refusal(request, 403, "Not a path the library serves: a path under /library/ without `..`, `.`, an empty name, or a slash or backslash inside a name.");

    const authorization = request.headers.authorization;
    if (authorization) {
      const principal = options.principalOf(authorization);
      if (!principal) throw refusal(request, 401, "Invalid bearer token.");
      request.isAuthenticated = true;
      request.principal = principal;
    } else {
      const query = new URLSearchParams(mark === -1 ? "" : url.slice(mark + 1));
      const exp = single(query, "exp");
      const sig = single(query, "sig");
      if (exp === null || sig === null) {
        throw refusal(request, 401, "A library file needs a credential: a signed address (?exp=…&sig=…, from POST /api/library/signatures) or the Authorization header.");
      }
      const refused = options.signer.check(canonical, exp, sig, now());
      if (refused) {
        throw refusal(request, 403, refused === "SIGNATURE_EXPIRED"
          ? "This address's signature has run out: sign the path again."
          : refused === "SIGNATURE_TOO_LONG"
            ? `This address's signature lives longer than a signature may (${LIBRARY_SIGNATURE_MAX_LIFE_SECONDS} s).`
            : "This address's signature does not open this path.", refused);
      }
    }

    if (options.previews && canonical.startsWith(PREVIEW_PREFIX)) return servePreview(options.previews, canonical.slice(PREVIEW_PREFIX.length), request, reply);

    const segments = canonical.slice("/library/".length).split("/");
    const file = await servedFile(options.root, segments, fs);
    if (!file) throw refusal(request, 404, "The requested resource was not found.");
    if (isProxy(segments)) {
      const kept = await openKept(path.join(file.realRoot, file.relative));
      if (!kept) throw refusal(request, 404, "The requested resource was not found.");
      return sendKept(request, reply, kept, "video/mp4");
    }
    // A dot name gets here only as a preview, a kept version or a proxy, which `servedFile` let through by its exact name.
    // @fastify/static takes an address, and decodes it: the path checked is given encoded, so that
    // the file sent is the one checked, and not the one its name decoded again would be (`50%.png`, `a%2eb`).
    const address = file.relative.split(path.sep).map(encodeURIComponent).join("/");
    // A kept version is called by its id: what it is, its file's name says.
    const kept = keptVersionOf(segments)?.at(-1);
    if (kept !== undefined) reply.header("content-type", contentTypeFor(kept) ?? "application/octet-stream");
    // A 3D file's type is said as the file routes say it: the library that sends the file does not know most of them.
    const solid = kept === undefined ? contentTypeFor(file.relative) : null;
    const known = solid !== null && /^(?:model\/|application\/x-blender$)/.test(solid);
    if (known) reply.header("content-type", solid);
    return reply.sendFile(address, file.realRoot, { maxAge: 0, dotfiles: isOwn(segments) ? "allow" : "deny", ...(kept === undefined && !known ? {} : { contentType: false }) });
  };

  app.get("/library/*", {
    schema: {
      description: "A file of the library, with ranges. Needs a signed address (`?exp=&sig=`, ADR-0071) or the Authorization header. Under `/library/.archive-previews/`, the small picture of a result of a search, by the `preview` that result has (ADR-0109).",
      tags: ["library"],
    },
  }, serve);

  app.post<{ Body: { paths: string[]; life?: number } }>("/api/library/signatures", {
    schema: {
      description: "Signs library paths for a short time, for elements that cannot send a header: LibrarySignatures in library-answers.schema.json (ADR-0071).",
      tags: ["library"],
      body: {
        type: "object",
        additionalProperties: false,
        required: ["paths"],
        properties: {
          paths: { type: "array", minItems: 1, maxItems: MAX_PATHS_PER_SIGNING, items: { type: "string" } },
          life: { type: "integer", minimum: 1, maximum: LIBRARY_SIGNATURE_MAX_LIFE_SECONDS },
        },
      },
    },
  }, async (request): Promise<LibrarySignatures> => {
    const { paths, life = LIBRARY_SIGNATURE_DEFAULT_LIFE_SECONDS } = request.body;
    const canonical = paths.map((p) => canonicalLibraryPath(p));
    const bad = canonical.findIndex((c) => c === null);
    if (bad !== -1) {
      throw new GatewayError({
        code: ErrorCode.BAD_REQUEST,
        message: `paths[${bad}] is not a path the library serves: a path under /library/ without \`..\`, \`.\`, an empty name, or a slash or backslash inside a name.`,
        details: { index: bad },
      });
    }
    const expires = now() + life;
    return {
      expires,
      signed: paths.map((p, i) => ({ path: p, url: `${p}?exp=${expires}&sig=${options.signer.sign(canonical[i]!, expires)}` })),
    } satisfies LibrarySignatures;
  });
}
