// Loaded before a gateway in a process of its own (gateway-apart.ts): a disk that
// fails as the test says, by `fails.json` beside its library:
//   name  the end of the path of the file it fails on
//   at    the call that fails: "open", "first" reading, or a reading "midway",
//         once the first bytes were given
//   code  with what
const fs = require("node:fs");
const path = require("node:path");
const { syncBuiltinESMExports } = require("node:module");

const box = process.argv[2];
const { open, read, readFileSync, readlinkSync } = fs;
const { open: openLater } = fs.promises;
/** By when the first bytes are on their way: a reading midway fails no sooner. */
const SENT_MS = 50;
const said = () => { try { return JSON.parse(readFileSync(path.join(box, "fails.json"), "utf-8")); } catch { return null; } };
const failure = ({ code }, syscall, at) => Object.assign(new Error(`${code}: as the test said, ${syscall} '${at}'`), { code, syscall, errno: -5, path: at });
/** What opening, or reading from `position` on, the file at `at` fails with; null where it does not. */
function failing(at, position = null) {
  const how = said();
  if (!how || !String(at).endsWith(how.name)) return null;
  if (how.at === "open" ? position !== null : position === null || (how.at === "midway") !== position > 0) return null;
  return failure(how, position === null ? "open" : "read", at);
}

// A stream reads by descriptor, and with no position from where the last reading ended.
const ended = new Map();
fs.open = (at, ...rest) => {
  const done = rest.pop();
  const error = failing(at);
  if (error) return void process.nextTick(done, error);
  return open(at, ...rest, (failed, fd) => {
    ended.delete(fd);
    done(failed, fd);
  });
};
fs.read = (fd, buffer, offset, length, position, done) => {
  let at = "";
  try { at = readlinkSync(`/proc/self/fd/${fd}`); } catch { /* closed meanwhile */ }
  const from = typeof position === "number" ? position : ended.get(fd) ?? 0;
  const error = at && failing(at, from);
  if (error) return void setTimeout(done, from > 0 ? SENT_MS : 0, error);
  return read(fd, buffer, offset, length, position, (failed, bytes, ...rest) => {
    ended.set(fd, from + (bytes ?? 0));
    done(failed, bytes, ...rest);
  });
};
fs.promises.open = async (at, ...rest) => {
  const error = failing(at);
  if (error) throw error;
  const handle = await openLater(at, ...rest);
  const reading = handle.read.bind(handle);
  let was = 0;
  handle.read = async (...asked) => {
    const position = typeof asked[0] === "object" && !ArrayBuffer.isView(asked[0]) ? asked[0]?.position : asked[3];
    const from = typeof position === "number" ? position : was;
    const bad = failing(at, from);
    if (bad) {
      await new Promise((resolve) => setTimeout(resolve, from > 0 ? SENT_MS : 0));
      throw bad;
    }
    const answer = await reading(...asked);
    was = from + answer.bytesRead;
    return answer;
  };
  return handle;
};
syncBuiltinESMExports();
