// ─── File downloader ──────────────────────────────────────────────────
// Downloads a remote URL to a local path, with optional hash validation.

import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { fetchPublic, PublicFetchError } from "@av/public-fetch";
import type { DownloadResult, Downloader } from "./types.js";
import {
  FalDownloadError,
  FalCancelledError,
  FalNetworkError,
} from "./errors.js";
import { reasonOf } from "./transport.js";

/**
 * The most a file fal made may be: 2 GiB, as an archive's download. A video of
 * a minute at 100 Mbit/s, more than models give, is 750 MB.
 */
export const MAX_DOWNLOAD_BYTES = 2 * 1024 ** 3;

/**
 * HTTP-based downloader that streams the response body to a local file.
 * The address is one an answer gave: asked over https, at a public address,
 * every redirect held the same. What broke off leaves no file.
 * Hash validation runs on the completed file if `expectedSha256` is given.
 */
export class HttpDownloader implements Downloader {
  /** `fetch` takes the place of the guarded one, and has to hold public addresses itself. For tests. */
  constructor(private readonly options: { maxBytes?: number; fetch?: typeof fetch } = {}) {}

  async download(
    url: string,
    destPath: string,
    expectedSha256?: string,
    signal?: AbortSignal,
  ): Promise<DownloadResult> {
    if (signal?.aborted) {
      throw new FalCancelledError("download cancelled before start");
    }

    let response: globalThis.Response;

    try {
      response = await fetchPublic(url, {
        maxBytes: this.options.maxBytes ?? MAX_DOWNLOAD_BYTES,
        ...(signal ? { signal } : {}),
        ...(this.options.fetch ? { fetch: this.options.fetch } : {}),
      });
    } catch (err) {
      if (err instanceof PublicFetchError) throw new FalDownloadError(url, err.message, false);
      if (err instanceof Error && err.name === "AbortError") {
        throw new FalCancelledError("download cancelled");
      }
      throw new FalNetworkError(reasonOf(err));
    }

    if (!response.ok) {
      throw new FalDownloadError(
        url,
        `HTTP ${response.status}`,
        response.status >= 500,
      );
    }

    const body = response.body;
    if (!body) {
      throw new FalDownloadError(url, "empty response body", false);
    }

    const contentLengthHeader = response.headers.get("content-length");
    const contentLength = contentLengthHeader
      ? Number.parseInt(contentLengthHeader, 10)
      : 0;

    const hasher = expectedSha256 ? createHash("sha256") : null;
    const fileStream = createWriteStream(destPath);

    // Manual piping so we can tee into the hasher.
    const reader = body.getReader();

    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (hasher) hasher.update(value);
        fileStream.write(value);
      }
    } catch (err) {
      await new Promise<void>((resolve) => fileStream.close(() => resolve()));
      await rm(destPath, { force: true });
      throw err instanceof PublicFetchError ? new FalDownloadError(url, err.message, false) : err;
    } finally {
      reader.releaseLock();
      fileStream.end();
    }

    // Wait for the file stream to finish.
    await new Promise<void>((resolve, reject) => {
      fileStream.on("finish", resolve);
      fileStream.on("error", reject);
    });

    const sha256 = hasher ? hasher.digest("hex") : "";

    if (expectedSha256 && sha256 !== expectedSha256) {
      throw new FalDownloadError(
        url,
        `hash mismatch: expected ${expectedSha256}, got ${sha256}`,
        false,
      );
    }

    return { destPath, contentLength, sha256 };
  }
}
