"""Which FFmpeg and which FFprobe are started: the one place in this package that says it.

The rule is the engine's own (``@av/media-input/programs``, which Python cannot
ask): the first variable that is set and not empty, else the program on the
PATH. Read each time, never kept.
"""

from __future__ import annotations

import os

FFMPEG_VARIABLES = ("FFMPEG_PATH", "FFMPEG_BIN", "QA_FFMPEG")
FFPROBE_VARIABLES = ("FFPROBE_PATH", "FFPROBE_BIN", "QA_FFPROBE")


def _named(variables: tuple[str, ...], otherwise: str) -> str:
    return next((os.environ[name] for name in variables if os.environ.get(name)), otherwise)


def ffmpeg_program() -> str:
    """The FFmpeg to start."""
    return _named(FFMPEG_VARIABLES, "ffmpeg")


def ffprobe_program() -> str:
    """The FFprobe to start."""
    return _named(FFPROBE_VARIABLES, "ffprobe")
