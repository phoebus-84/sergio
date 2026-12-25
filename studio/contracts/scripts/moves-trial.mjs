// A trial, run by hand and no test: a tool in a process of its own writes one
// file again and again, while this process, as the gateway, moves a folder that
// makes the file a person's, and back (library-moves.mjs). It counts the writes
// made wholly while the file was a person's, which are to be none, and those
// told to ask again.
//
//   node scripts/moves-trial.mjs [episodes=50] [moves=300] [folder=the system's temporary one]

import { fork } from "node:child_process";
import fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { agentsProcess, askedThrough, atTheDoors } from "../src/doors.mjs";
import { moveFile, writeFiles } from "../src/file-history.mjs";
import { putFile } from "../src/guarded-write.mjs";

const now = () => Number(process.hrtime.bigint()) / 1e6;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const history = (root, origin) => ({ root, levelDir: join(root, "c"), unit: null, origin, writer: "gateway" });

/** The tool's process: writes until it is told to stop, and answers each write with when it was asked for and made. */
async function tool(way, root) {
  agentsProcess();
  let on = true;
  process.on("message", () => { on = false; });
  process.send("ready");
  const writes = [];
  for (let i = 0; on; i += 1) {
    let asked = now();
    let ended = "written";
    try {
      if (way === "helper") {
        await askedThrough({ by: "agent", entry: "the trial" }, () => atTheDoors(root, () => {
          asked = now();
          putFile(join(root, "c/notes/n.md"), `write ${i}`);
        }));
      } else ended = (await writeFiles(history(root, "agent"), [{ path: "notes/n.md", content: Buffer.from(`write ${i}`) }])).outcome;
    } catch (error) {
      ended = error.code ?? error.message;
    }
    writes.push({ asked, done: now(), ended });
    await pause(1);
  }
  await new Promise((resolve) => process.send(writes, resolve));
  process.exit(0);
}

async function trial(way, episodes, moves, folder) {
  const root = fs.realpathSync(fs.mkdtempSync(join(folder, "moves-trial-")));
  try {
    for (let i = 0; i < episodes; i += 1) fs.mkdirSync(join(root, `d/series/s${i % 20}/episodes/e${i}/artifacts`), { recursive: true });
    for (const dir of ["aside/old", "series", "notes"]) fs.mkdirSync(join(root, "c", dir), { recursive: true });
    fs.writeFileSync(join(root, "c/notes/n.md"), "");
    fs.symlinkSync("../../notes/n.md", join(root, "c/aside/old/settings.yaml"));
    const child = fork(fileURLToPath(import.meta.url), ["--tool", way, root]);
    const next = () => new Promise((resolve) => child.once("message", resolve));
    await next();
    /** From when to when the file was a person's: from a move's answer to the next one's asking. */
    const held = [];
    for (let i = 0; i < moves; i += 1) {
      const [from, to] = i % 2 ? ["series/old", "aside/old"] : ["aside/old", "series/old"];
      const asked = now();
      while ((await moveFile(history(root, "human"), { from, to })).outcome !== "moved");
      if (i % 2) held.at(-1)[1] = asked;
      else held.push([now(), Infinity]);
      await pause(Math.random() * 20);
    }
    const ended = next();
    child.send("stop");
    const writes = await ended;
    const count = {};
    for (const each of writes) count[each.ended] = (count[each.ended] ?? 0) + 1;
    const wrong = writes.filter((each) => each.ended === "written" && held.some(([from, to]) => each.asked > from && each.done < to));
    console.log(`${way}, ${episodes} episodes, ${moves} moves: ${JSON.stringify(count)}; written while a person's: ${wrong.length}`);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const [first, ...rest] = process.argv.slice(2);
if (first === "--tool") await tool(...rest);
else {
  for (const way of ["helper", "history"]) await trial(way, Number(first ?? 50), Number(rest[0] ?? 300), rest[1] ?? tmpdir());
  process.exit(0);
}
