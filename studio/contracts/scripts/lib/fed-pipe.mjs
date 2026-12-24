// For the tests of what is no regular file (file-history.test.mjs, and
// @studio/episode's fed-pipe.ts): writes a content to whoever reads a pipe, as
// often as one does, until it is killed. One who waits on the pipe is so let go,
// with the content of an ordinary file, and what it then does tells that it
// read; one who looks at what it opened, and closes it, gets nothing. Its
// arguments: the pipe, and the content in base64.

import fs from "node:fs";

const [pipe, content] = process.argv.slice(2);
const bytes = Buffer.from(content, "base64");
setInterval(() => {
  let fd;
  // Refused (ENXIO) while nobody reads; gone once the test is over.
  try { fd = fs.openSync(pipe, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK); } catch { return; }
  try { fs.writeSync(fd, bytes); } catch { /* whoever opened it has closed it */ }
  fs.closeSync(fd);
}, 2);
