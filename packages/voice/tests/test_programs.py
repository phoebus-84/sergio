"""FFmpeg and FFprobe are the ones the environment names, with none on the PATH."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

from qwen_tts_worker import alignment, macos_service, programs
from qwen_tts_worker.models.diagnostics import DepStatus, probe_ffmpeg
from qwen_tts_worker.narration_mastering import MasteringError, NarrationMasterer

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


@pytest.mark.parametrize(("order", "program", "plain"), [
    (("FFMPEG_PATH", "FFMPEG_BIN", "QA_FFMPEG"), programs.ffmpeg_program, "ffmpeg"),
    (("FFPROBE_PATH", "FFPROBE_BIN", "QA_FFPROBE"), programs.ffprobe_program, "ffprobe"),
])
def test_the_names_are_taken_in_the_engines_order_and_never_a_relative_path(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, order, program, plain: str) -> None:
    for name in VARIABLES:
        monkeypatch.delenv(name, raising=False)
    assert program() == plain
    for name in order:
        for relative in (f"./{plain}", f"bin/{plain}"):
            monkeypatch.setenv(name, relative)
            with pytest.raises(programs.ProgramError, match=f'{name} is "{relative}", a path that begins at whichever folder a program is started in'):
                program()
        monkeypatch.setenv(name, "")
    for name in reversed(order):
        monkeypatch.setenv(name, str(tmp_path / name))
        assert program() == str(tmp_path / name)


def test_a_relative_path_is_said_by_each_that_starts_one(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.setenv("FFMPEG_PATH", "./ffmpeg")
    monkeypatch.setenv("FFPROBE_PATH", "./ffprobe")
    found = probe_ffmpeg()
    assert found.status == DepStatus.ERROR and "FFMPEG_PATH" in (found.detail or "")
    with pytest.raises(MasteringError, match="FFMPEG_PATH"):
        NarrationMasterer()
    sound = tmp_path / "sound.wav"
    sound.write_bytes(b"sound")
    with pytest.raises(alignment.AlignError, match="FFPROBE_PATH"):
        alignment.audio_seconds(str(sound))
    monkeypatch.setattr(macos_service.sys, "platform", "darwin")
    with pytest.raises(macos_service.ServiceError, match="FFMPEG_PATH"):
        macos_service.install(home=tmp_path)
    assert not (tmp_path / "Library").exists()


@pytest.mark.skipif(sys.platform == "win32", reason="the stand-ins are shell scripts")
def test_an_empty_name_is_none(stand_ins: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for name in VARIABLES:
        monkeypatch.setenv(name, "")
    assert probe_ffmpeg().status == DepStatus.MISSING
    (stand_ins / "my-ffmpeg").rename(stand_ins / "ffmpeg")
    monkeypatch.setenv("PATH", str(stand_ins))
    assert probe_ffmpeg().version == "9.0 a stand-in"
