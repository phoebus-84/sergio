"""Pinned Qwen3-TTS model catalogues, one a backend, shared by downloads and runtime diagnostics."""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Literal, Mapping


ModelSizeName = Literal["0.6B", "1.7B"]
ModelProfileName = Literal["custom_voice", "base", "voice_design"]


@dataclass(frozen=True)
class VerifiedFile:
    path: str
    size_bytes: int
    sha256: str


@dataclass(frozen=True)
class ModelSpec:
    size: ModelSizeName
    profile: ModelProfileName
    repository: str
    revision: str
    expected_disk_bytes: int
    verified_files: tuple[VerifiedFile, ...]
    backend: Literal["mlx", "torch"] = "mlx"

    @property
    def directory_name(self) -> str:
        pattern = model_profiles()["backends"][self.backend]["folder"]
        return pattern.format(size=self.size.casefold(), kind=self.profile.replace("_", ""))

    def path_under(self, root: Path) -> Path:
        return root / self.directory_name


@dataclass(frozen=True)
class CheckpointSource:
    """Which checkpoint files are, for a record of what they made.

    ``verified``: they are, by their hashes, the ones a catalogue pins, and the
    repository and revision are that entry's. Otherwise those are only what the
    folder's download record says, or None when it has none: nobody checked them.
    """

    repository: str | None
    revision: str | None
    verified: bool


def _specs_of(file: str, backend: Literal["mlx", "torch"]) -> tuple[ModelSpec, ...]:
    """A backend's checkpoints, from the file beside this one: data, so that a reader that is not Python has them too."""
    return tuple(
        ModelSpec(**{**item, "verified_files": tuple(VerifiedFile(**verified) for verified in item["verified_files"])}, backend=backend)
        for item in json.loads(Path(__file__).with_name(file).read_text(encoding="utf-8"))
    )


MODEL_SPECS: tuple[ModelSpec, ...] = _specs_of("mlx-catalog.json", "mlx")
TORCH_MODEL_SPECS: tuple[ModelSpec, ...] = _specs_of("torch-catalog.json", "torch")


def source_of(directory: Path, sha256: Mapping[str, str]) -> CheckpointSource:
    """The checkpoint in a folder, by the hashes of its files, whatever the folder is called."""
    for spec in (*MODEL_SPECS, *TORCH_MODEL_SPECS):
        if spec.verified_files and all(sha256.get(file.path) == file.sha256 for file in spec.verified_files):
            return CheckpointSource(spec.repository, spec.revision, True)
    try:
        record = json.loads((directory / ".download.json").read_text(encoding="utf-8"))
    except (OSError, ValueError):
        record = None
    said = record if isinstance(record, dict) else {}
    repository, revision = (value if isinstance(value := said.get(name), str) else None for name in ("repository", "revision"))
    return CheckpointSource(repository, revision, False)


def model_profiles() -> dict:
    """What each kind of checkpoint takes and makes, and where it runs: data, for a reader that is not Python too."""
    return json.loads(Path(__file__).with_name("model-profiles.json").read_text(encoding="utf-8"))


def reference_seconds() -> tuple[int, int]:
    """How long a recording a voice is learned from may be, at least and at most."""
    sample = next(item for item in model_profiles()["profiles"]["base"]["inputs"] if item["name"] == "reference_audio_path")
    return sample["seconds"]["min"], sample["seconds"]["max"]


def model_specs(backend: str | None = None) -> tuple[ModelSpec, ...]:
    from qwen_tts_worker.backends import backend_name

    return MODEL_SPECS if backend_name(backend) == "mlx" else TORCH_MODEL_SPECS


def get_model_spec(size: str, profile: str, *, backend: str | None = None) -> ModelSpec:
    for spec in model_specs(backend):
        if spec.size == size and spec.profile == profile:
            return spec
    available = ", ".join(f"{item.size}/{item.profile}" for item in MODEL_SPECS)
    raise KeyError(f"unsupported model {size}/{profile}; available: {available}")
