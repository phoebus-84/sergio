# Cloud machines: which machine for which job

Measured on 2026-11-29 (AWS Skeleton runs: 2026-11-27/28). Every cloud script starts a **new** machine, installs,
works, brings back only the results (never overwriting) and deletes the machine and its disk, also on errors or
Ctrl-C. The scripts are production tools and live in the library, next to the data: `library/.cloud/` (README
there in Italian, same table); the full reports are in `library/production-tests/lab/liveportrait-cloud-01`,
`ace-cloud-01`, `wan-cloud-01`, `qwen-tts-cloud-01` and `blender-cloud-01`. RunPod key: env `Runpod_Api_Key`; AWS: `~/.aws/credentials`.

## Machines

| Name in the table | Model | Price |
|---|---|---|
| RunPod RTX 2000 Ada | NVIDIA RTX 2000 Ada 16 GB, 6 vCPU | 0,24 $/h |
| RunPod A4000 | NVIDIA RTX A4000 16 GB, 25 vCPU | 0,25 $/h |
| RunPod RTX 4000 Ada | NVIDIA RTX 4000 Ada 20 GB, 16 vCPU | 0,28 $/h |
| RunPod PRO 4000 | NVIDIA RTX PRO 4000 Blackwell 24 GB, 9–32 vCPU | 0,57 $/h |
| RunPod RTX 4090 | NVIDIA GeForce RTX 4090 24 GB, 16–36 vCPU (Secure Cloud) | 0,89 $/h |
| RunPod RTX 5090 | NVIDIA GeForce RTX 5090 32 GB, 15 vCPU | 1,39 $/h |
| RunPod 6000 Ada / L40S | NVIDIA RTX 6000 Ada or L40S, 48 GB, 16 vCPU | 1,09 $/h |
| RunPod A40 | NVIDIA A40 48 GB, 9 vCPU | 0,59 $/h |
| AWS g6.xlarge | NVIDIA L4 24 GB, 4 vCPU, on-demand | 0,80 $/h |
| AWS c8a.24xlarge | AMD EPYC Turin, 96 cores, 192 GB, spot | ~0,77 $/h |
| fixed render workstation | AMD Ryzen 9 9950X3D (16 cores / 32 threads), 251 GB, AMD Radeon RX 7900 XTX 24 GB, Ubuntu | electricity only |

## The table

| Job | Script (`library/.cloud/` unless said) | Cloud machine | Cloud: time (machine up) | Cloud: cost | fixed render workstation: time | fal: price | fal: time |
|---|---|---|---|---|---|---|---|
| ACE-Step 1.5 music, 4 tracks of 2–3 min | `cloud_ace.sh OUT cfg.json...` | RunPod PRO 4000 | 3,5 min (15 s a track, with composer 27 s) | 0,034 $ | 34 s a track, composer ~5 min | ~0,22 $ | — |
| ACE, album of 13 tracks (estimate) | `cloud_ace.sh` | RunPod PRO 4000 | ~8 min | ~0,06 $ | ~1 h with the composer | ~2,1 $ | — |
| LivePortrait **keyframed** (no driving video), 1 close-up | `cloud_gpu.sh` + `ultima-corsa/tools/anim25d/expr_anim.py --engine local` | RunPod PRO 4000 | 1,5 min (compute 19–30 s) | 0,014 $ | not measured alone (ComfyUI) | none | — |
| LivePortrait keyframed, fallback | `CLOUD_GPU_PROVIDER=aws cloud_gpu.sh` | AWS g6.xlarge | 5,6 min (compute 34–40 s) | 0,075 $ | — | — | — |
| LivePortrait **driven by a video**, 30 s at 1254² | `cloud_liveportrait_video.sh OUT portrait guide.mp4` | RunPod PRO 4000 | 3,4 min (compute 140 s) | 0,032 $ | not tried | not shown on the page | ~2 min |
| Ultima corsa render (2.5D + effects + edit + LivePortrait), whole episode | `ultima-corsa/tools/ultima/cloud_render.sh` | RunPod PRO 4000, 32 vCPU | 12 min (119 s film) | 0,12 $ | 10,5 min (93 s film) | none | — |
| Wan 2.2 turbo (4 steps), 2 clips of 5 s (480p + 720p) | `cloud_wan_turbo.sh` | RunPod 6000 Ada | 6 min (67 s + 180 s) | 0,11 $ | not tried | 0,15 $ | — |
| Wan 2.2 (20 steps), 5 s 480p | `cloud_wan.sh` | RunPod A40 | 15,5 min (compute 13 min) | 0,15 $ | not tried | 0,20 $ | — |
| Wan Animate **move**, 10 s 480p | `cloud_animate_move.sh` | RunPod L40S | 11,5 min (compute 5 min) | 0,21 $ | not tried | 0,40 $ | ~3 min |
| Wan Animate **replace**, 10 s 480p | `cloud_animate_replace.sh` | RunPod L40S | 10,5 min (compute 6 min) | 0,19 $ | not tried | 0,40 $ | ~3 min |
| Wan2.2-Animate-2 (Aug 2026), 10 s 480p | `cloud_animate2.sh` | RunPod 6000 Ada | 17,6 min (compute 13 min) | 0,32 $ | not tried | none | — |
| Remotion, short of 1121 frames (drawing) | the studio's engine, `hosts:["runpod"]` | RunPod RTX 4090, 36 vCPU EPYC 7763, GPU active | 132 s drawing | ~0,03 $ | **14 s** (31 s in all) | none | — |
| Qwen3-TTS 1.7B preset voice (CustomVoice), 3 Italian sentences, 26 s of audio, **batched** | `QWENTTS_BATCH=1 cloud_qwentts.sh OUT jobs.json` | RunPod RTX 2000 Ada (0,24 $/h) | 3,5 min (compute 18 s, RTF 0,70) | 0,014 $ (with the clone jobs) | not tried | ElevenLabs v3 ~0,28 $/min (studio's estimate) | — |
| Qwen3-TTS 1.7B voice cloning (Base + 7,6 s reference wav + transcript), 2 sentences, 16 s, **batched** | same | same | (same run; compute 12,5 s, RTF 0,77) | (included) | not tried | ElevenLabs v3 ~0,28 $/min (studio's estimate) | — |
| Qwen3-TTS 1.7B, preset + clone, one job at a time (5 sentences, 45 s) | `cloud_qwentts.sh OUT jobs.json` | RunPod PRO 4000 | 3,9 min (compute 79 s, RTF ~1,7) | 0,037 $ | not tried | — | — |
| Vapor-skeleton long, 90 min (Python/OpenCV, CPU only) | `vapor-skeleton/.../cloud_long.sh` | AWS c8a.24xlarge spot | ~24 min | ~0,60 $ | ~56 min | none | — |
| Blender **Eevee** 1080p (Versailles scene), 48 f + 8 f Cycles in one run | `cloud_blender.sh OUT scene.blend...` | **RunPod RTX 4090** (0,89 $/h), 3 Eevee processes | ~2,5 min (up 25 s, Blender 13 s, first Eevee frame 15 s of shaders); Eevee **0,31 s/frame** (one process 0,49) | ~0,08 $ per 1000 frames | ~0,2–0,4 s/frame (2026-11-14, another scene; not measurable on 11-29: ssh refused) | none | — |
| Blender **Cycles** 1080p, 128 samples + OptiX denoise | `cloud_blender.sh` | **RunPod RTX 4090** | 3,7 s/frame (RTX 5090 at 1,39 $/h: 3,6, not worth it; PRO 4000: 7,7) | ~0,91 $ per 1000 frames | to measure (HIP) | none | — |
| Blender, same (fallback) | `CLOUD_GPU_RUNPOD_TYPES='NVIDIA RTX PRO 4000 Blackwell' cloud_blender.sh` | RunPod PRO 4000, 12 vCPU | 3,7 min whole run (shaders 37 s); Eevee ~0,64 s/frame, Cycles 7,7 | 0,035 $ a run | — | — | — |
| MiniMax H3 / H3 turbo | `pva_generate_minimax_h3_video` | **fal only** (licence, see below) | — | — | — | ~0,48 $ a clip | ~5 min |
| Remotion, short of 1121 frames (drawing) | the studio's engine, `hosts:["<aws engine>"]` | **AWS c8a.24xlarge spot** (96 vCPU Turin 4.5 GHz) | 29 s drawing (+3–4 min start and install) | ~0,13 $ a run | 14 s | none | — |
| Remotion, same | same | AWS m8azn.12xlarge spot (48 vCPU Turin 5.0 GHz) | 38 s drawing | ~0,15 $ a run | 14 s | none | — |
| Remotion (studio renders) | the studio's render engine | **on a fixed workstation**; online the best is c8a.24xlarge spot | — | — | short 31 s | none | — |
| **Through the tools** (2026-11-30): Qwen3-TTS 0.6B preset voice, 3 Italian lines, 10 s of audio | `pva_synthesize_speech` provider `qwen` + rented `machine` | RunPod RTX 2000 Ada | 114 s (up 19 s, install + weights 70 s, speech 8 s, RTF 0,79) | 0,0076 $ | — | ElevenLabs | — |
| **Through the tools**: ComfyUI z-image-turbo, 2 images 768² (20 GB of models from zero) | `pva_comfyui_run` with `batch` + rented `machine` | RunPod RTX 4000 Ada | 277 s (up 33 s, models 165 s, ComfyUI ready +240 s, images 28 s + 7 s) | 0,022 $ | — | — | — |
| **Through the tools**: LivePortrait driven by a video, 1 close-up of 4 s | `pva_run_job job=liveportrait-video` | **RunPod RTX 2000 Ada** or A4000 | 85–95 s (up 10–14 s, install 38–48 s, LivePortrait 29–31 s) | 0,006–0,007 $ | — | — | — |
| same, on the PRO 4000 (only when the cheap cards are out of stock) | same | RunPod PRO 4000 | 175 s (LivePortrait **91 s**: ~75 s before the first frame, animation 6 s) | 0,028 $ | — | — | — |

## Who does what

- **RunPod**: the GPU models (ACE, LivePortrait, Wan, Animate, Qwen3-TTS), the Ultima corsa episodes and Blender
  (RTX 4090; Eevee stays on a fixed workstation first, it is free).
- **AWS c8a spot**: long Python renders that use only the CPU (vapor-skeleton).
- **fixed render workstation and the other fixed workstations**: Remotion; everything else for free when it is reachable.
- **fal**: only MiniMax H3.

## Learned the hard way

- **LivePortrait is 3× slower on the RTX PRO 4000 (Blackwell) than on an RTX 2000 Ada or A4000** (2026-11-30, same 4 s
  close-up: 91 s against 29–31 s, animation itself 6 s on both): put the cheap 16 GB cards first in the machine's
  `gpuTypes` and keep the PRO 4000 as the last fallback. Cause not verified (probably first-run kernel compilation).
- **Inside a RunPod container `nproc` is the host's cores** (48–128): `pva_run_job` reads the cgroup quota/cpuset
  instead, so a 6 vCPU pod gets 5–6 threads, not 48.

- **RunPod pods with 48+ vCPU are slower, not faster**: inside the container torch/OpenCV size their thread pools on
  the whole host (load 115 on 48 vCPU; 0,98 $ lost). `render.py` now caps threads per process
  (`ULTIMA_THREADS_PER_JOB`). Keep to PRO 4000 with 12–32 vCPU.
- **RunPod is no use for CPU renders** (at most 32 vCPU, and a GPU paid for nothing).
- **Remotion on RunPod with the GPU** (2026-11-29): the pod must be created with `NVIDIA_DRIVER_CAPABILITIES=all`, and
  Chrome must be `AVG_CHROME_MODE=chrome-for-testing` + `AVG_CHROMIUM_GL=angle-egl` (headless-shell cannot start the
  NVIDIA GPU: Vulkan wants VK_EXT_headless_surface, EGL finds no display; Vulkan in chrome-for-testing hangs). Even
  then the drawing takes 132 s against 14 s on a fixed workstation: the bottleneck is CPU speed per core, not the GPU. Rejected.
  The FFmpeg pinned in `packages/render-worker/engine.env` (n9.0.2) no longer exists upstream: the pin needs a bump.
- **Remotion in the cloud loses for a single render** (2026-11-27/28): AWS CPU-only is 2× slower than the fixed workstation, with minutes of start; on RunPod
  Chrome does not see the GPU inside the container (177 s); AWS Lambda timed out (0,75 $ for no video). Untested
  candidate: AWS g6e.16xlarge spot (L40S + 64 vCPU, ~2 $/h), the GPU quota is missing. What changed afterwards (ADR-0060): large spot CPU instances are worth it for **batches**,
  where one start is shared by many renders and the fixed workstation would be busy for hours (the 90-minute long
  took ~24 min for ~0,60 $ against ~56 min); a single render stays on the fixed workstation.
- **Wan Animate**: DWPose must use the torchscript detector (`yolox_l.torchscript.pt`). The onnx one falls back to the
  CPU (current onnxruntime-gpu wants CUDA 13): ~3 s a frame instead of ~10 ms, and a replace run stopped after
  20 min without a video. SageAttention + `--fast` add ~12% on Wan turbo.
- **Qwen3-TTS** (2026-11-29, `library/production-tests/lab/qwen-tts-cloud-01`): same `qwen-tts==0.1.1` and pinned
  revisions as `packages/voice`, 5 GB of VRAM, 9 GB of weights in ~20 s. One job at a time it is slower than real
  time (RTF ~1,7, even on Blackwell: the autoregressive loop is the limit, not the GPU); a batch takes about as long
  as its longest sentence (RTF 0,7 with 3 sentences). Always `QWENTTS_BATCH=1`, on the cheapest GPU.
- **Install time** depends on the data centre: 43–113 s near Hugging Face, 230–340 s in Australia/Texas.
- **A shared network volume for the models does not pay** now: ~5 $/month for ~70 GB, and it ties every run to one
  data centre while the GPUs we want are often out of stock.
- **Wan does not make sound.** fal retires Wan turbo and Animate on 2027-01-04: the RunPod scripts replace them.
- **MiniMax H3**: the weights are public (Hugging Face `MiniMaxAI/MiniMax-H3`) but the MiniMax H3 Community License
  excludes the EU, the UK, Korea and the USA, outputs included. From Italy, and on EU/US machines, it cannot be run
  in-house; it would also need 4 GPUs (33B + a Qwen3-VL-32B encoder). Use it through fal.
- **Blender on RunPod** (2026-11-29, `library/production-tests/lab/blender-cloud-01`): the official Blender 5.2.5 LTS is
  downloaded every run (13–25 s, sha256 checked). Eevee starts headless in the RunPod container when the pod is created
  with `NVIDIA_DRIVER_CAPABILITIES=all` (OpenGL over NVIDIA EGL, no X server), so no AWS VM is needed. The NVIDIA shader
  disk cache must be enlarged (`__GL_SHADER_DISK_CACHE_SIZE`): this scene fills ~110 MB of the default 128 MB and
  parallel processes recompiled from scratch. A fresh machine compiles Eevee's shaders on its first frame (15–37 s, fewer
  vCPU = slower). Eevee: 3 processes per GPU (6 and 8 are no faster); Cycles: one (two are slower).

- **Blender through the tools** (2026-11-29, ADR-0060 phase 2a, `production-tests/lab/blender-cloud-01`): a RunPod
  RTX PRO 4000 pod took ~255 s to give its SSH address (the image was not on the node; 35–47 s in the prototype),
  so a start can cost 4–5 minutes. The pinned BtbN FFmpeg build of `engine.env` is gone (404): a Blender engine
  now uses the system FFmpeg; a new Remotion engine needs a new pin.
