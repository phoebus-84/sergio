"""Which FFmpeg and which FFprobe are started: the one place in this package that says it.

The rule is the engine's own (``@av/media-input/programs``, which Python cannot
ask): the first variable that is set and not empty, else the program on the
PATH. Read each time, never kept. A relative path is refused: programs are
started in folders of their own, and it would be another file in each.
"""

from __future__ import annotations

import os
import re

FFMPEG_VARIABLES = ("FFMPEG_PATH", "FFMPEG_BIN", "QA_FFMPEG")
FFPROBE_VARIABLES = ("FFPROBE_PATH", "FFPROBE_BIN", "QA_FFPROBE")


_SEPARATOR = re.compile(r"[\\/]" if os.name == "nt" else "/")


class ProgramError(RuntimeError):
    """The environment names a program by a relative path."""


def _named(variables: tuple[str, ...], otherwise: str) -> str:
    variable = next((name for name in variables if os.environ.get(name)), None)
    if variable is None:
        return otherwise
    program = os.environ[variable]
    if _SEPARATOR.search(program) and not os.path.isabs(program):
        raise ProgramError(
            f'{variable} is "{program}", a path that begins at whichever folder a program is started in: '
            "give it from the root of the disk, or name a program that is on the PATH"
        )
    return program


def ffmpeg_program() -> str:
    """The FFmpeg to start."""
    return _named(FFMPEG_VARIABLES, "ffmpeg")


def ffprobe_program() -> str:
    """The FFprobe to start."""
    return _named(FFPROBE_VARIABLES, "ffprobe")
