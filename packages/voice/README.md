# qwen-tts-worker

Persistent local Qwen3-TTS service: MLX/Metal on Apple Silicon, or official Qwen/PyTorch on CPU, CUDA and ROCm. Backend-specific checkpoints, one shared API and warm-model lifecycle.

For Linux, Windows, Intel Mac or non-Metal GPU execution, see **[Portable backends](docs/backends.md)**. It includes installation, tuning, readiness, tested scope and the GGUF assessment.

## Owns

Model discovery/download state, load and unload lifecycle, one reusable model cache, voice profiles, synthesis job queue, progress, cancellation, segment outputs, health/resource diagnostics, and canonical WAV metadata.

With the MLX backend it also aligns: `POST /align` returns when each word of a known text is said in an audio file, with Qwen3-ForcedAligner (`QTW_ALIGN_MODEL`, default `mlx-community/Qwen3-ForcedAligner-0.6B-8bit`, downloaded and loaded on first use). See [the API contract](docs/API.md#forced-alignment).

On a rented GPU the studio does not run this worker: `rented/qwen_tts_batch.py` is the machine's side of `pva_synthesize_speech` provider `qwen` (ADR-0060). It reads a batch of lines on stdin, loads the CustomVoice and Base checkpoints at the revisions [`torch-catalog.json`](src/qwen_tts_worker/models/torch-catalog.json) pins, with `qwen-tts` at this package's pin, warms each model once and speaks every line of a mode and seed in one batched call (RTF ~0.7 against ~1.7 one line at a time). Change a pin here and the rented runs follow.

## Design correction over the prototype

The worker does not spawn and reload Python for every Pi tool call. A typed local API keeps models warm and makes narration jobs resumable and observable. Audio transcoding and final mixing remain FFmpeg composer responsibilities.

## Apple Silicon quick start

```bash
python3.12 -m venv .venv
.venv/bin/pip install --require-hashes -r requirements.txt
.venv/bin/pip install --no-deps -e .
.venv/bin/qwen-tts install 1.7B --profile custom_voice
.venv/bin/qwen-tts serve
```

**Python 3.12 specifically.** `requirements.txt` is hash-pinned and was
compiled with `uv pip compile --python-version 3.12`; those hashes are for
cp312 wheels. On any other interpreter the install dies partway through with
`No matching distribution found` for whichever pin lacks a wheel for your
version — a message that reads like a broken dependency rather than a wrong
`python3`. If `python3.12` is not on your machine, `mise install` in the
repository root fetches it.

API docs: `http://127.0.0.1:8000/docs`. For a private per-user LaunchAgent, diagnostics, synthesis, and cloning commands, follow [the macOS CLI guide](docs/MACOS-CLI.md).

## Tests

```bash
pytest
pytest --cov=src/qwen_tts_worker --cov-report=term-missing
QTW_ALIGN_LIVE=1 pytest tests/test_alignment.py   # also a real alignment (macOS `say` speaks Italian)
```

## Documentation

- [Portable backends](docs/backends.md) — CPU/CUDA/ROCm/MLX selection, tuning, provenance and limitations
- [API Contract](docs/API.md) — public HTTP API reference
- [Operator Guide](docs/OPERATOR.md) — deployment, configuration, monitoring
- [macOS CLI](docs/MACOS-CLI.md) — installation, LaunchAgent lifecycle, diagnostics, synthesis, and recovery
- [Local voice cloning](docs/VOICE-CLONING.md) — consented Base enrollment, private references, synthesis, revocation, and limitations
- [Contributing](docs/CONTRIBUTING.md) — development setup and conventions
- [Changelog](CHANGELOG.md) — production release capabilities, security boundary, and explicit quality limitations
- [TTS quality pipeline](docs/TTS-QUALITY-PIPELINE.md) — investigation, architecture, evaluation design, and implementation plan
- [English normalization](docs/NORMALIZATION.md) — supported spoken forms, lexicon policy, diagnostics, and source mapping
- [Dialogue turns](docs/DIALOGUE.md) — narration/character separation, attribution policy, ambiguity, and conservation
- [Semantic segmentation](docs/SEGMENTATION.md) — measured limits, protected boundaries, stable IDs, pauses, and reporting
- [Voice direction](docs/VOICE-DIRECTION.md) — stable preset identity, bounded delivery deltas, and continuity rules
- [Native batching evaluation](docs/BATCHING.md) — measured speed benefit, segment-seed coupling, and no-adoption decision
- [Signal validation](docs/SIGNAL-VALIDATION.md) — calibrated objective checks, rejection, review, and quality retry
- [Advisory diagnostics](docs/ADVISORY-DIAGNOSTICS.md) — local ASR/boundary evaluation, calibration evidence, bias, and no-gate decision
- [Audio processing](docs/AUDIO-PROCESSING.md) — non-destructive edge trim, exact pauses, provenance, and fade decision
- [Narration mastering](docs/MASTERING.md) — manifest order, boundary checks, two-pass loudness, and final provenance
- [Narration migration](docs/NARRATION-MIGRATION.md) — canonical workspace contract, compatibility readers, timing, and staleness
- [Production acceptance](docs/PRODUCTION-ACCEPTANCE.md) — controlled candidate, production runs, listener workflow, findings, and limitations
- [Blinded review publication](docs/LISTENING-REVIEW.md) — key-free packaging, deferred GitHub Pages deployment, collection, and analysis

## Plan

Work is tracked once, for the whole repository, at its root; this module keeps no plan of its own.
