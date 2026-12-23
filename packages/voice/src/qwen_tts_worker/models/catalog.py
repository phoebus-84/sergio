"""Pinned Qwen3-TTS model catalogues, one a backend, shared by downloads and runtime diagnostics."""

from __future__ import annotations

import json
from dataclasses import dataclass
from pathlib import Path
from typing import Literal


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
        profile_slug = {"custom_voice": "customvoice", "voice_design": "voicedesign", "base": "base"}[self.profile]
        return f"qwen3-tts-{self.size.casefold()}-{profile_slug}-{'8bit' if self.backend == 'mlx' else 'torch'}"

    def path_under(self, root: Path) -> Path:
        return root / self.directory_name


def _specs_of(file: str, backend: Literal["mlx", "torch"]) -> tuple[ModelSpec, ...]:
    """A backend's checkpoints, from the file beside this one: data, so that a reader that is not Python has them too."""
    return tuple(
        ModelSpec(**{**item, "verified_files": tuple(VerifiedFile(**verified) for verified in item["verified_files"])}, backend=backend)
        for item in json.loads(Path(__file__).with_name(file).read_text(encoding="utf-8"))
    )


MODEL_SPECS: tuple[ModelSpec, ...] = _specs_of("mlx-catalog.json", "mlx")
TORCH_MODEL_SPECS: tuple[ModelSpec, ...] = _specs_of("torch-catalog.json", "torch")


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
