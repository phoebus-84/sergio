#!/usr/bin/env python3
"""Batched Qwen3-TTS on a rented GPU (ADR-0057): the pod's side of pva_synthesize_speech provider "qwen".

The studio installs this file on the machine and runs it once per batch:

    python qwen_tts_batch.py < request.json

request.json = {
  "out": "<directory on the machine>",
  "repos": {"voice": "<repo>@<revision>", "clone": "<repo>@<revision>"},   # pinned in torch-catalog.json
  "jobs": [{"name", "mode": "voice"|"clone", "text", "language",
            "speaker"?, "instruct"?, "ref_audio_b64"?, "ref_text"?, "seed"?}]
}

"voice" lines speak with a CustomVoice preset (generate_custom_voice); "clone" lines with the Base model,
a reference recording and its transcript (generate_voice_clone, x_vector_only_mode False). Each model is
loaded once and warmed up with one short line (its time apart); then every line of a mode that shares a
seed goes in ONE call: batched, Qwen3-TTS runs at RTF ~0.7 on a small GPU, against ~1.7 one line at a time.

Writes <out>/<name>.wav (mono, the model's rate) and prints, as the LAST stdout line, "RESULTS <json>"
with each file's sha256, seconds and the batch's timings. Progress goes to stderr, one line per step.
A name the checkpoint does not know (speaker, language) fails the batch before anything is generated.
"""
import base64
import hashlib
import json
import os
import sys
import tempfile
import time


def say(*parts):
    print(" ".join(str(p) for p in parts), file=sys.stderr, flush=True)


def pick(value, supported, what):
    """The name as the checkpoint spells it (case-insensitive); an unknown name stops the batch."""
    if value is None or not supported:
        return value
    for s in supported:
        if s.lower() == str(value).lower():
            return s
    raise SystemExit(f"{what} '{value}' is not supported by this checkpoint: {sorted(supported)}")


def main():
    import soundfile as sf
    import torch
    from huggingface_hub import snapshot_download
    from qwen_tts import Qwen3TTSModel

    def sync():
        if torch.cuda.is_available():
            torch.cuda.synchronize()

    request = json.load(sys.stdin)
    out = os.path.expanduser(request["out"])
    os.makedirs(out, exist_ok=True)
    refs = tempfile.mkdtemp(prefix="qwen-refs-")
    jobs = request["jobs"]
    gpu = torch.cuda.get_device_name(0) if torch.cuda.is_available() else "cpu"
    result = {"gpu": gpu, "torch": torch.__version__, "models": {}, "files": []}
    say(f"GPU {gpu}, torch {torch.__version__}, {len(jobs)} line(s)")
    for mode in ("voice", "clone"):
        mine = [j for j in jobs if j["mode"] == mode]
        if not mine:
            continue
        repo, revision = request["repos"][mode].split("@", 1)
        t = time.perf_counter()
        path = snapshot_download(repo, revision=revision)
        model = Qwen3TTSModel.from_pretrained(path, device_map="cuda:0", dtype=torch.bfloat16, attn_implementation="sdpa")
        sync()
        load_s = time.perf_counter() - t
        speakers = model.get_supported_speakers() if hasattr(model, "get_supported_speakers") else None
        langs = model.get_supported_languages() if hasattr(model, "get_supported_languages") else None
        # Every name checked before the GPU is spent on any line.
        for j in mine:
            pick(j.get("language", "auto"), langs, "language")
            if mode == "voice":
                pick(j["speaker"], speakers, "speaker")
        say(f"MODEL {repo}@{revision[:12]} loaded in {load_s:.1f} s")

        def ref_path(j):
            p = os.path.join(refs, hashlib.sha256(j["ref_audio_b64"].encode()).hexdigest()[:16] + ".wav")
            if not os.path.exists(p):
                with open(p, "wb") as f:
                    f.write(base64.b64decode(j["ref_audio_b64"]))
            return p

        def gen(js):
            lang = [pick(j.get("language", "auto"), langs, "language") for j in js]
            text = [j["text"] for j in js]
            if mode == "voice":
                return model.generate_custom_voice(text=text, language=lang,
                                                   speaker=[pick(j["speaker"], speakers, "speaker") for j in js],
                                                   instruct=[j.get("instruct") or "" for j in js])
            return model.generate_voice_clone(text=text, language=lang, ref_audio=[ref_path(j) for j in js],
                                              ref_text=[j["ref_text"] for j in js], x_vector_only_mode=False)

        t = time.perf_counter()
        gen([dict(mine[0], text="One short line to warm up.")])
        sync()
        warm_s = time.perf_counter() - t
        result["models"][mode] = {"repo": repo, "revision": revision, "load_s": round(load_s, 1), "warmup_s": round(warm_s, 1)}
        say(f"   warm-up {warm_s:.1f} s")
        seeds = sorted({int(j.get("seed", 7)) for j in mine})
        for seed in seeds:
            group = [j for j in mine if int(j.get("seed", 7)) == seed]
            torch.manual_seed(seed)
            if torch.cuda.is_available():
                torch.cuda.manual_seed(seed)
            t = time.perf_counter()
            wavs, sr = gen(group)
            sync()
            gen_s = time.perf_counter() - t
            total = sum(len(w) for w in wavs) / sr
            for j, wav in zip(group, wavs):
                file = os.path.join(out, j["name"] + ".wav")
                sf.write(file, wav, sr)
                with open(file, "rb") as f:
                    digest = hashlib.sha256(f.read()).hexdigest()
                seconds = len(wav) / sr
                result["files"].append({"name": j["name"], "mode": mode, "seed": seed, "sha256": digest, "seconds": round(seconds, 3),
                                        "sampleRate": sr, "batch": len(group), "batchSeconds": round(gen_s, 2),
                                        "rtf": round(gen_s / total, 3) if total else None})
                say(f"LINE {j['name']} ({mode}): {seconds:.1f} s of audio")
            say(f"BATCH {mode} seed {seed}: {len(group)} line(s), {total:.1f} s of audio in {gen_s:.1f} s (RTF {gen_s / total if total else 0:.2f})")
        result["models"][mode]["peak_vram_gb"] = round(torch.cuda.max_memory_allocated() / 1e9, 2) if torch.cuda.is_available() else None
        del model
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    print("RESULTS " + json.dumps(result, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    main()
