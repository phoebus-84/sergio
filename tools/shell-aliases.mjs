// ---------------------------------------------------------------------------
// The operator's aliases that a harness's Bash calls run through (#179)
// ---------------------------------------------------------------------------
// Claude Code runs its Bash commands with the aliases of the operator's shell
// and a stdin that never ends. An `ls` that is really another program can wait
// there for ever (eza reads file names from a stdin that is no terminal), and
// the call hangs until its time-out. The doctor asks the shell for the aliases
// of these commands, and says which stand for another program.
// ---------------------------------------------------------------------------

import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";

/** The commands an agent calls most, which people alias to other programs. */
const ASKED = ["ls", "cat"];

/** What a line of the answer begins with: a shell's start files may print anything around it. */
const MARK = "sergio-doctor-alias:";

/** The program an alias runs: its first word that is no variable set, no `command`, and no backslash. */
export function programOf(alias) {
  const words = alias.trim().split(/\s+/);
  const program = words.find((word) => !/^[A-Za-z_]\w*=/.test(word) && word !== "command" && word !== "builtin");
  return program ? basename(program.replace(/^\\/, "").replace(/^(['"])(.*)\1$/, "$2")) : null;
}

/** An alias, when it runs another program: `ls --color=auto` and GNU's `gls` are `ls`. */
const away = (name, runs) => {
  const program = programOf(runs);
  return program && program !== name && program !== `g${name}` ? [{ name, runs }] : [];
};

/** The two shells a harness reads aliases from. */
export const isAsked = (shell = process.env.SHELL) => !!shell && ["bash", "zsh"].includes(basename(shell));

/**
 * The aliases of ASKED that run another program, as `{ aliases }`; or
 * `{ aliases: [], failed }` with why the shell did not say. The shell is
 * started once, interactive, since that is where aliases are set: it runs the
 * person's start file, with the environment given and nothing added. What it
 * prints is read for the lines asked and never shown; its time and its bytes
 * are bounded.
 */
export function aliasedAway(shell = process.env.SHELL, { env = process.env, timeout = 5000, maxBuffer = 1024 * 1024 } = {}) {
  if (!isAsked(shell)) return { aliases: [] };
  // `alias ls` prints `alias ls='…'` in bash, `ls='…'` in zsh. A session of its own: it never takes this terminal.
  const script = ASKED.map((name) => `printf '\\n%s%s\\n' '${MARK}' "$(alias ${name} 2>/dev/null)"`).join("; ");
  const answer = spawnSync(shell, ["-i", "-c", script], { encoding: "utf-8", env, timeout, maxBuffer, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "ignore"], detached: true });
  const lines = (answer.stdout ?? "").split("\n").filter((line) => line.startsWith(MARK));
  if (answer.error || lines.length < ASKED.length) {
    const why = { ETIMEDOUT: `it did not end within ${timeout / 1000} s`, ENOBUFS: "its start file prints too much" }[answer.error?.code] ?? "it did not answer";
    return { aliases: [], failed: why };
  }
  return { aliases: lines.flatMap((line) => {
    const said = /^(?:alias )?(\w+)=(.*)$/.exec(line.slice(MARK.length));
    return said ? away(said[1], unquoted(said[2])) : [];
  }) };
}

const unquoted = (word) => word.replace(/^(['"])(.*)\1$/, "$2").replaceAll(`'\\''`, "'");

/** The start files of each shell, in the order it reads them. */
const START_FILES = { bash: [".bash_profile", ".profile", ".bashrc", ".bash_aliases"], zsh: [".zshenv", ".zprofile", ".zshrc"] };

/** The same, read from the start files as text, starting nothing: an alias set by a framework or another file is missed. */
export function aliasesWritten(shell = process.env.SHELL, { env = process.env } = {}) {
  if (!isAsked(shell)) return { aliases: [] };
  const found = new Map();
  for (const file of START_FILES[basename(shell)]) {
    let text = "";
    try {
      text = readFileSync(join((basename(shell) === "zsh" && env.ZDOTDIR) || env.HOME || homedir(), file), "utf-8");
    } catch {
      continue; // not every one is there
    }
    for (const [, name, runs] of text.matchAll(/^[ \t]*alias[ \t]+(\w+)=('[^'\n]*'|"[^"\n]*"|[^\s;#]+)/gm)) if (ASKED.includes(name)) found.set(name, unquoted(runs));
  }
  return { aliases: ASKED.flatMap((name) => (found.has(name) ? away(name, found.get(name)) : [])) };
}

/** What the doctor says of them, one sentence each. */
export const aliasWarnings = (aliases) => aliases.map(({ name, runs }) =>
  `your shell aliases \`${name}\` to \`${runs}\`: an agent's Bash commands run through it, and one that waits for input hangs until it times out. ` +
  `Set the alias only in a terminal (\`[ -t 0 ] && alias ${name}=…\` in your shell's start file), then start the agent again; the producer writes \`command ${name}\`.`);
