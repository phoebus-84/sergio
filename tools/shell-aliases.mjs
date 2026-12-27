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
import { basename } from "node:path";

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

/**
 * The aliases of ASKED that run another program, as `{ name, runs }`: none
 * for a shell that is not bash or zsh (the two a harness reads aliases from),
 * or that does not answer. `ls --color=auto` and GNU's `gls` are `ls`.
 */
export function aliasedAway(shell = process.env.SHELL, { env = process.env, timeout = 5000 } = {}) {
  if (!shell || !["bash", "zsh"].includes(basename(shell))) return [];
  // Interactive, as a terminal's: that is where aliases are set; in a session of its own, so that it never takes this terminal. `alias ls` prints `alias ls='…'` in bash, `ls='…'` in zsh.
  const script = ASKED.map((name) => `printf '\\n%s%s\\n' '${MARK}' "$(alias ${name} 2>/dev/null)"`).join("; ");
  const answer = spawnSync(shell, ["-i", "-c", script], { encoding: "utf-8", env, timeout, killSignal: "SIGKILL", stdio: ["ignore", "pipe", "ignore"], detached: true });
  return (answer.stdout ?? "").split("\n").flatMap((line) => {
    const said = line.startsWith(MARK) ? /^(?:alias )?(\w+)=(.*)$/.exec(line.slice(MARK.length)) : null;
    if (!said) return [];
    const [, name, quoted] = said;
    const runs = quoted.replace(/^'(.*)'$/, "$1").replaceAll(`'\\''`, "'");
    const program = programOf(runs);
    return program && program !== name && program !== `g${name}` ? [{ name, runs }] : [];
  });
}

/** What the doctor says of them, one sentence each. */
export const aliasWarnings = (aliases) => aliases.map(({ name, runs }) =>
  `your shell aliases \`${name}\` to \`${runs}\`: an agent's Bash commands run through it, and one that waits for input hangs until it times out. ` +
  `Set the alias only in a terminal (\`[ -t 0 ] && alias ${name}=…\` in your shell's start file), then start the agent again; the producer writes \`command ${name}\`.`);
