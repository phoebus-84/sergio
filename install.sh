#!/bin/sh
# ---------------------------------------------------------------------------
# Sergio's installer
# ---------------------------------------------------------------------------
# One line puts Sergio on a machine:
#
#   curl -fsSL https://raw.githubusercontent.com/phoebus-84/sergio/main/install.sh | sh
#
# or, to read it first:
#
#   curl -fsSL https://raw.githubusercontent.com/phoebus-84/sergio/main/install.sh -o install.sh
#   sh install.sh [--dir=~/sergio] [--studio=~/sergio-studio] [--library=<path>]
#                 [--ref=vX.Y.Z] [--no-studio]
#
# What it does, and nothing else:
#   1. checks the system (macOS, Windows in Git Bash, WSL2; Linux is
#      experimental) and the runtimes (mise, or Node 22+ and Bun);
#   2. clones Sergio into --dir at the newest release tag (or --ref), or, when
#      --dir is a checkout it made before, runs `sergio update` there;
#   3. installs the runtimes (mise install) and the dependencies (bun install);
#   4. checks the machine (bun run doctor): it reports, it installs nothing;
#   5. makes a studio folder (sergio init --studio, linking --library).
# It never asks for a password and installs nothing outside --dir and --studio
# but what mise and bun put in their own folders.
# ---------------------------------------------------------------------------

set -eu

REPO="${SERGIO_REPO:-https://github.com/phoebus-84/sergio.git}"
DIR="$HOME/sergio"
STUDIO="$HOME/sergio-studio"
LIBRARY=""
REF=""
MAKE_STUDIO=1

say() { printf '%s\n' "$*"; }
warn() { printf 'sergio install: %s\n' "$*" >&2; }
die() { warn "$*"; exit 1; }

for arg in "$@"; do
  case "$arg" in
    --dir=*) DIR="${arg#--dir=}" ;;
    --studio=*) STUDIO="${arg#--studio=}" ;;
    --library=*) LIBRARY="${arg#--library=}" ;;
    --ref=*) REF="${arg#--ref=}" ;;
    --no-studio) MAKE_STUDIO=0 ;;
    -h|--help) sed -n '2,25p' "$0" 2>/dev/null | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) die "unknown option $arg (see --help)" ;;
  esac
done

# A leading ~ in an option, as a shell would have expanded it.
case "$DIR" in "~"/*) DIR="$HOME/${DIR#"~/"}" ;; esac
case "$STUDIO" in "~"/*) STUDIO="$HOME/${STUDIO#"~/"}" ;; esac
case "$LIBRARY" in "~"/*) LIBRARY="$HOME/${LIBRARY#"~/"}" ;; esac

# ── 1. The system and the runtimes ─────────────────────────────────────────

os="$(uname -s)"
case "$os" in
  Darwin)
    [ "$(uname -m)" = "arm64" ] || warn "macOS on Intel should work, but only Apple Silicon has been tried."
    ;;
  Linux)
    case "$(uname -r)" in
      *[Mm]icrosoft*) warn "WSL2 works, but Sergio runs faster on Windows itself: run this in Git Bash there." ;;
      *) warn "Linux is experimental: the tests run there, a whole production has not been made there yet." ;;
    esac
    ;;
  MINGW*|MSYS*|CYGWIN*)
    ;;
  *)
    die "$os is not supported. Sergio runs on macOS, on Windows (in Git Bash, or WSL2) and on Linux (experimental)."
    ;;
esac

command -v git >/dev/null 2>&1 || die "git is needed: install it, then run this again."

if command -v mise >/dev/null 2>&1; then
  MISE=1
else
  MISE=0
  node_major="$(node --version 2>/dev/null | sed -n 's/^v\([0-9]*\).*/\1/p')"
  if [ -z "$node_major" ] || [ "$node_major" -lt 22 ] || ! command -v bun >/dev/null 2>&1; then
    die "Sergio's runtimes come from mise (https://mise.jdx.dev): curl https://mise.run | sh, open a new shell, and run this again. Without mise: Node 22 or newer, Bun 1.2, and Python 3.12 for local speech."
  fi
  warn "no mise: using the Node and Bun on PATH; local speech needs Python 3.12."
fi

# Run a tool with the checkout's runtimes. Its stdin is /dev/null: under
# `curl … | sh` this script is stdin, and a tool reading it would eat the rest.
in_checkout() {
  if [ "$MISE" = 1 ]; then (cd "$DIR" && mise exec -- "$@") </dev/null; else (cd "$DIR" && "$@") </dev/null; fi
}
export GIT_TERMINAL_PROMPT=0

# ── 2. The checkout ────────────────────────────────────────────────────────

if [ -e "$DIR" ]; then
  [ -x "$DIR/bin/sergio" ] && [ -d "$DIR/.git" ] || die "$DIR is there and is not a Sergio checkout: choose another --dir."
  say "Sergio is already in $DIR: updating it."
  [ "$MISE" = 1 ] && mise trust --quiet "$DIR/mise.toml" </dev/null >/dev/null 2>&1 || true
  in_checkout "$DIR/bin/sergio" update
else
  say "Getting Sergio into $DIR …"
  git clone --quiet "$REPO" "$DIR" </dev/null
  if [ -z "$REF" ]; then
    REF="$(git -C "$DIR" tag --list 'v*' --sort=-v:refname | head -n 1)"
  fi
  if [ -n "$REF" ]; then
    git -C "$DIR" -c advice.detachedHead=false checkout --quiet "$REF" || die "no release $REF in $REPO"
    say "  release $REF"
  else
    warn "the repository has no release yet: installing its default branch."
  fi

  # ── 3. Runtimes and dependencies ─────────────────────────────────────────
  if [ "$MISE" = 1 ]; then
    mise trust --quiet "$DIR/mise.toml" </dev/null >/dev/null
    say "Installing the runtimes (mise install) …"
    (cd "$DIR" && mise install) </dev/null
  fi
  say "Installing the dependencies (bun install) …"
  in_checkout bun install --frozen-lockfile
fi

# ── 4. The machine ─────────────────────────────────────────────────────────

say "Checking this machine (bun run doctor) …"
if ! in_checkout bun run doctor; then
  warn "bun run doctor found something missing (above): Sergio runs without it, but not the tools that need it."
fi

# ── 5. The studio folder ───────────────────────────────────────────────────

say ""
if [ "$MAKE_STUDIO" = 1 ]; then
  if [ -n "$LIBRARY" ]; then
    in_checkout "$DIR/bin/sergio" init "$STUDIO" "--library=$LIBRARY"
  else
    in_checkout "$DIR/bin/sergio" init "$STUDIO"
  fi
  say ""
  say "Put your keys (FAL_KEY, …) in $STUDIO/.env, then start Sergio:"
  say "  cd '$STUDIO' && claude      (or pi, or codex)"
else
  say "No studio folder made: make one with $DIR/bin/sergio init <folder>"
fi
say ""
say "Keep it current: $DIR/bin/sergio update   (the newest release, and what changed)"
say "Put $DIR/bin on your PATH to type sergio alone."
