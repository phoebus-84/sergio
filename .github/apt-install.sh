#!/bin/sh
# Installs Ubuntu packages on a runner: sh .github/apt-install.sh <package>…
#
# The runner's image lists package sources that have nothing to do with what
# is installed here, and one of them refusing its list fails `apt-get update`.
# That is a warning: the packages are then installed from the lists that are
# there, the other sources' among them. A package that cannot be installed is a failure, of the step that asked
# for it: never `apt-get update && apt-get install`, whose first half failing
# skips the install and, before other commands, does not stop the step.
set -eu
[ $# -gt 0 ] || { echo "usage: sh .github/apt-install.sh <package>…" >&2; exit 2; }
sudo apt-get update || echo "::warning::apt-get update failed: installing $* from the lists there are"
sudo apt-get install -y "$@"
