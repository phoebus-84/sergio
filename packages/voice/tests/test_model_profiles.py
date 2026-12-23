"""What model-profiles.json says of each kind of checkpoint is what the worker's requests take."""

from __future__ import annotations

import subprocess
from pathlib import Path
from types import SimpleNamespace

import pytest

from qwen_tts_worker import cloning
from qwen_tts_worker.cloning import CloneError, CloneSynthesisRequest
from qwen_tts_worker.models.catalog import MODEL_SPECS, TORCH_MODEL_SPECS, model_profiles, reference_seconds
from qwen_tts_worker.models.voices import CloneEnrollmentRequest
from qwen_tts_worker.routes.synthesis import SynthesizeRequest

REQUESTS = {
    "custom_voice": (SynthesizeRequest,),
    "base": (CloneSynthesisRequest, CloneEnrollmentRequest),
    "voice_design": (SynthesizeRequest,),
}


def test_every_kind_in_the_catalogues_is_described_and_no_other() -> None:
    data = model_profiles()
    assert set(data["profiles"]) == {spec.profile for spec in (*MODEL_SPECS, *TORCH_MODEL_SPECS)} == set(REQUESTS)
    folder = Path(cloning.__file__).parent / "models"
    assert all((folder / backend["catalog"]).is_file() for backend in data["backends"].values())


@pytest.mark.parametrize("profile", sorted(REQUESTS))
def test_each_name_is_a_field_of_the_worker_s_requests_with_its_default(profile: str) -> None:
    # The first request that has a field is the one that speaks.
    fields = {name: field for request in reversed(REQUESTS[profile]) for name, field in request.model_fields.items()}
    described = model_profiles()["profiles"][profile]
    for item in described["inputs"]:
        assert item["name"] in fields
        # voice_design's description is a field the worker has and does not speak with yet.
        if profile != "voice_design":
            assert item["required"] == fields[item["name"]].is_required()
    for name, schema in described["parameters"].items():
        assert name in fields
        if "default" in schema:
            assert schema["default"] == fields[name].default


@pytest.mark.parametrize(("seconds", "accepted"), [(2.9, False), (3.0, True), (30.0, True), (30.1, False)])
def test_a_recording_is_held_to_the_length_the_profile_says(tmp_path: Path, monkeypatch, seconds: float, accepted: bool) -> None:
    assert reference_seconds() == (3, 30)
    source = tmp_path / "reference.wav"
    source.write_bytes(b"sound")

    def ffmpeg(command, **_kwargs):
        Path(command[-1]).write_bytes(b"canonical")
        return subprocess.CompletedProcess(command, 0, "", "")

    monkeypatch.setattr(cloning.subprocess, "run", ffmpeg)
    monkeypatch.setattr(cloning, "validate_live_wav", lambda _data: SimpleNamespace(duration_seconds=seconds))
    monkeypatch.setattr(cloning, "VoiceStore", lambda _root: SimpleNamespace(create=lambda profile, _data: profile))
    payload = CloneEnrollmentRequest(
        name="A voice", reference_audio_path=str(source), reference_text="What it says.",
        consent={"confirmed": True, "source": "synthetic", "statement": "A sound made for this test", "license_or_terms": "test only"},
    )
    settings = SimpleNamespace(voices_dir=tmp_path)
    if accepted:
        assert cloning.enroll_clone(payload, settings).reference_duration_seconds == seconds
    else:
        with pytest.raises(CloneError, match="reference duration must be 3-30 seconds"):
            cloning.enroll_clone(payload, settings)
