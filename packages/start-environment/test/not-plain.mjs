// What a .env of a folder can be that is not a small, plain file of text: how
// each is made, and what is said of it. Used by the gateway's tests too.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const KEYS = "FAL_KEY=made-up\n";
/** `size` bytes that take none on the disk: a line, a `#`, then nothing. */
const sparse = (/** @type {string} */ file, /** @type {number} */ size) => {
  writeFileSync(file, "HTTPS_PROXY=http://127.0.0.1:9\n#");
  truncateSync(file, size);
};

/** @type {Record<string, { make(file: string): void, says: string }>} */
export const NOT_PLAIN = {
  "540 MB": { make: (file) => sparse(file, 540 * 2 ** 20), says: "is larger than 64 KB" },
  "2.2 GB": { make: (file) => sparse(file, 2200 * 2 ** 20), says: "is larger than 64 KB" },
  "one byte over 64 KB": { make: (file) => writeFileSync(file, `${KEYS}#`.padEnd(64 * 1024 + 1, "x")), says: "is larger than 64 KB" },
  "a link to keys": {
    make: (file) => {
      writeFileSync(join(dirname(file), "keys.txt"), KEYS);
      symlinkSync(join(dirname(file), "keys.txt"), file);
    }, says: "is a link",
  },
  "a link to nothing": { make: (file) => symlinkSync("not-there", file), says: "is a link" },
  "a link to a folder": { make: (file) => symlinkSync(dirname(file), file), says: "is a link" },
  "a link by the folder of whoever reads it": {
    make: (file) => {
      writeFileSync(join(dirname(file), "notes.txt"), "HTTPS_PROXY=http://127.0.0.1:9\n");
      symlinkSync("/proc/self/cwd/notes.txt", file);
    }, says: "is a link",
  },
  "a link whose middle part is a link": {
    make: (file) => {
      const middle = join(dirname(file), "middle");
      rmSync(middle, { force: true });
      symlinkSync("/proc/self/cwd", middle);
      symlinkSync("middle/notes.txt", file);
    }, says: "is a link",
  },
  "a pipe": { make: (file) => void execFileSync("mkfifo", [file]), says: "is not a plain file" },
  "bytes that are no text": { make: (file) => writeFileSync(file, Buffer.concat([Buffer.from(KEYS), Buffer.from([0xa0]), Buffer.from("HTTP_PROXY=x\n")])), says: "is not plain text (UTF-8)" },
};

/** Makes `folder` anew with nothing but `file` in it, as `kind` says. */
export function made(/** @type {string} */ folder, /** @type {string} */ kind, file = ".env") {
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder);
  NOT_PLAIN[kind]?.make(join(folder, basename(file)));
}
