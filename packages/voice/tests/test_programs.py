"""FFmpeg and FFprobe are the ones the environment names, with none on the PATH."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

from qwen_tts_worker import alignment
from qwen_tts_worker.models.diagnostics import DepStatus, probe_ffmpeg
from qwen_tts_worker.narration_mastering import NarrationMasterer

VARIABLES = ("FFMPEG_PATH", "FFMPEG_BIN", "QA_FFMPEG", "FFPROBE_PATH", "FFPROBE_BIN", "QA_FFPROBE")


@pytest.fixture
def stand_ins(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    for name, answer in (("my-ffmpeg", "ffmpeg version 9.0 a stand-in"), ("my-ffprobe", '{"format": {"duration": "2"}}')):
        (tmp_path / name).write_text(f"#!/bin/sh\necho '{answer}'\n")
        (tmp_path / name).chmod(0o755)
    for name in VARIABLES:
        monkeypatch.delenv(name, raising=False)
    monkeypatch.setenv("PATH", str(tmp_path / "nothing-here"))
    return tmp_path


@pytest.mark.skipif(sys.platform == "win32", reason="the stand-ins are shell scripts")
@pytest.mark.parametrize(("ffmpeg", "ffprobe"), [("FFMPEG_PATH", "FFPROBE_PATH"), ("FFMPEG_BIN", "FFPROBE_BIN"), ("QA_FFMPEG", "QA_FFPROBE")])
def test_the_programs_named_are_started(stand_ins: Path, monkeypatch: pytest.MonkeyPatch, ffmpeg: str, ffprobe: str) -> None:
    monkeypatch.setenv(ffmpeg, str(stand_ins / "my-ffmpeg"))
    monkeypatch.setenv(ffprobe, str(stand_ins / "my-ffprobe"))
    found = probe_ffmpeg()
    assert (found.status, found.version) == (DepStatus.OK, "9.0 a stand-in")
    assert NarrationMasterer().ffmpeg_version == "ffmpeg version 9.0 a stand-in"
    sound = stand_ins / "sound.wav"
    sound.write_bytes(b"sound")
    assert alignment.audio_seconds(str(sound)) == 2


@pytest.mark.skipif(sys.platform == "win32", reason="the stand-ins are shell scripts")
def test_an_empty_name_is_none(stand_ins: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for name in VARIABLES:
        monkeypatch.setenv(name, "")
    assert probe_ffmpeg().status == DepStatus.MISSING
    (stand_ins / "my-ffmpeg").rename(stand_ins / "ffmpeg")
    monkeypatch.setenv("PATH", str(stand_ins))
    assert probe_ffmpeg().version == "9.0 a stand-in"
