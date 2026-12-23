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
}


def test_every_kind_in_the_catalogues_is_described_and_no_other() -> None:
    data = model_profiles()
    assert set(data["profiles"]) == {spec.profile for spec in (*MODEL_SPECS, *TORCH_MODEL_SPECS)} == {*REQUESTS, "voice_design"}
    folder = Path(cloning.__file__).parent / "models"
    assert all((folder / backend["catalog"]).is_file() for backend in data["backends"].values())


# What a request has and a profile does not say, with why.
UNSAID = {
    "custom_voice": {"voice_description", "ref_audio"},  # refused by this model whatever they hold
    "base": {"model_size"},  # which checkpoint: each is a profile of its own
}
LIMITS = ("minimum", "maximum", "exclusiveMinimum", "minLength", "maxLength", "enum", "default")


def fields_of(profile: str) -> dict[str, dict]:
    """Each field of the worker's requests as its JSON Schema says it; the request that speaks goes first."""
    fields: dict[str, dict] = {}
    for request in REQUESTS[profile]:
        schema = request.model_json_schema()
        for name, field in schema["properties"].items():
            # An optional field is itself or null: what it is when given is what is described.
            given = next((kind for kind in field.get("anyOf", []) if kind.get("type") != "null"), {})
            merged = {**field, **given, "needed": name in schema.get("required", [])}
            fields.setdefault(name, {key: value for key, value in merged.items() if not (key == "default" and value is None)})
    return fields


@pytest.mark.parametrize("profile", ["custom_voice", "base"])
def test_all_the_worker_takes_is_said_with_its_limits_and_no_more(profile: str) -> None:
    fields, described = fields_of(profile), model_profiles()["profiles"][profile]
    inputs = {item["name"]: item for item in described["inputs"]}
    assert set(inputs) | set(described["parameters"]) == set(fields) - UNSAID[profile]
    for name, item in inputs.items():
        assert item["required"] == fields[name]["needed"], name
        if item["kind"] == "text":
            held = {"min": fields[name].get("minLength"), "max": fields[name].get("maxLength")}
            assert item["characters"] == {key: value for key, value in held.items() if value is not None}, name
    for name, schema in described["parameters"].items():
        said = {key: schema[key] for key in LIMITS if key in schema}
        assert said == {key: fields[name][key] for key in LIMITS if key in fields[name]}, name
        if "type" in fields[name]:
            assert schema["type"] == fields[name]["type"], name


def test_the_one_speed_said_is_the_one_taken() -> None:
    assert model_profiles()["profiles"]["custom_voice"]["parameters"]["speed"]["const"] == SynthesizeRequest(text="a", speed=1.0).speed
    with pytest.raises(ValueError, match="speed must be 1.0"):
        SynthesizeRequest(text="a", speed=1.1)


def test_a_kind_the_worker_does_not_speak_with_is_not_closed() -> None:
    design = model_profiles()["profiles"]["voice_design"]
    assert design["parameters"] == {} and design["moreParameters"] is True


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
