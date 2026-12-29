# Spark Pulse Recipes

LLM serving recipes for [Spark Pulse](https://github.com/kharkevich-engineering-lab/spark-pulse)
on NVIDIA DGX Spark. Each recipe is a YAML file describing how to serve one
model: which checkpoint, which engine, which container image, which flags, and
how many nodes it needs. They are published to `ghcr.io` as OCI artifacts and
installed from Spark Pulse's OCI browser.

Everything in this repo is data plus a small zero-dependency Node toolchain
that validates, indexes and publishes that data. There is no Python package
here and no runtime code — Spark Pulse itself consumes these files.

## Recipe format

Recipes are written in **v2**, the engine-portable format. A v2 recipe splits
the parameters that mean the same thing on any serving engine from the flags
that belong to one:

```yaml
recipe_version: "2"
name: Qwen3.5-122B-FP8
model: Qwen/Qwen3.5-122B-A10B-FP8   # default checkpoint, overridable at deploy
description: >-
  What this recipe serves and why its numbers are what they are.

engine: vllm                        # default engine when the request names none

constraints:                        # enforced at plan time
  solo_only: false
  cluster_only: true
  min_nodes: 4

params:                             # engine-neutral, shown in the deploy form
  port: 8000
  host: 0.0.0.0
  tensor_parallel: 4
  pipeline_parallel: 1
  gpu_memory_utilization: 0.85
  max_model_len: 262144
  max_num_batched_tokens: 8192
  max_num_seqs: 32

engines:                            # a recipe runs only on the engines it lists
  vllm:
    image: vllm-node
    mods: [mods/fix-qwen3.5-chat-template]
    env: {VLLM_MARLIN_USE_ATOMIC_ADD: "1"}
    args: >-                        # engine-specific tail; may use {params}
      --load-format instanttensor --enable-prefix-caching
  sglang:
    args: --chunked-prefill-size 8192
```

Each engine maps `params` onto its own flags — `tensor_parallel` is
`--tensor-parallel-size` for vLLM and `--tp` for SGLang — then appends that
engine's `args`. A `{placeholder}` in `args` is substituted from the resolved
params, so `{{` and `}}` are literal braces (which is how the JSON blobs in
`--speculative-config` survive).

A v2 recipe may also say what it **serves**: `serves: chat` (the default when
absent), `embedding`, `image`, `video`, `speech`, `transcription`, `music`
or `decision`. spark-pulse renders the
runner the kind needs — `--runner pooling` for an embedding recipe on vLLM —
refuses the recipe on an engine that does not serve that kind, and benchmarks
only chat runs. The index and the published annotations carry `serves` for
every recipe. A v1 recipe serves chat; the schema refuses any other value
there.

`image` is served by an engine whose spec in the engine index claims it
(`capabilities.serves`): `sglang-diffusion` and `vllm-omni`, each the
publisher's own image, one node. An image recipe names one Hugging Face
repository in diffusers layout as its `model` and maps only `port` and
`host`; clients use the OpenAI images API on the run's port. It needs a
spark-pulse that reads the claim; an older one refuses the recipe on every
engine.

`video` is served by the same two engines, once their specs claim it. A video
recipe is shaped like an image one: one repository in diffusers layout, `port`
and `host`. What differs is the client's side. The videos API is three calls
(`POST /v1/videos` answers a job, `GET /v1/videos/{id}` is polled until it is
`completed`, `GET /v1/videos/{id}/content` is the mp4), a clip takes minutes,
and what to ask for — size, frames, frame rate, steps — is in each recipe's
notes, because a recipe cannot change a request. 
`decision` is a System 1 decision model: a state and typed questions
(choice, noul, score) in, probabilities out, in one forward pass and without
text, at `POST /v1/systemone`, TypeSafe Jev's request shape. It is served by
the `sglang/clef` variant (Clef checkpoints) and by the `laya` engine. Each
recipe maps only `port` and `host` (and, on SGLang, the memory fraction and
context); calibration is the server's, and a spark-pulse benchmark of a
decision run reports how well calibrated it is.

An engine block may say what a run takes: `engines.<name>.memory_gib`, in
GiB. It is for engines that have no memory-fraction flag (both image and video
engines): spark-pulse claims that much for the run before it has measured
one, so a model that cannot fit is refused before it starts, and a larger
measured footprint then replaces the figure. Memory is unified on these
machines, so the number is what the **node** loses while the run serves, not
only what the GPU process shows: where the node was read it is the node's
memory in use less the 4 GiB the host itself holds, otherwise the GPU figure
rounded up, and each recipe says which. The field is optional, is ignored for
an engine that takes a fraction, and an older spark-pulse ignores it.

A recipe may name other repositories a run needs beside its model: `downloads`,
a list of `repo` and optional `patterns` (which files; absent is the whole
repository). A spark-pulse that knows the key downloads them with the model
when a deploy finds them missing and waits for all of them; an older one
ignores it, and there they are the operator's to download. The engine finds
them in the Hugging Face cache.

A recipe may list the LoRAs a run can apply: `loras`, each with a `name`, a
`repo` and a `file`, and where they matter a `trigger` and a `scale`.
spark-pulse 2.19.0 and newer download them with the model and have them ready
in the run at `/loras/<name>`; an older one ignores the key. How a client asks
for one depends on the engine, and each recipe says how. `krea-2-turbo.yaml`
is the example.

**Not every image or video model here is open.** Three of the eleven image
recipes and three of the four video recipes are Apache-2.0. The others say so at the top of the file, under `LICENCE AND
ACCESS` (or `LICENCE`): which licence, what it allows as far as the recipe
can say, and whether the repository is gated. A gated repository downloads
only after its licence has been accepted on the model's Hugging Face page
with the account whose token spark-pulse is configured with. The table below
marks them. A recipe is a description of how to serve a model, not a grant of
the right to.

**v1 recipes remain valid.** v1 is the original
[spark-vllm-docker](https://github.com/eugr/spark-vllm-docker) shape: `name`,
`container` and a full vLLM `command` template. The validator accepts both;
new recipes should be v2, because a v1 command template is written in vLLM's
flags and therefore pins the recipe to vLLM.

### Where the schema comes from

`schemas/` holds three JSON Schema files **copied verbatim from spark-pulse**,
which owns the recipe format:

| File | Source |
|---|---|
| `schemas/recipe.schema.json` | `spark_pulse/schemas/recipe.schema.json` |
| `schemas/recipe-v1.schema.json` | `spark_pulse/schemas/recipe-v1.schema.json` |
| `schemas/recipe-v2.schema.json` | `spark_pulse/schemas/recipe-v2.schema.json` |

Do not edit them here. Change them in spark-pulse — where
`spark_pulse/tools/recipe_schema.py` is the matching in-process parser — and
copy the result back. `recipe.schema.json` is the entry point: a `oneOf` over
the two versioned schemas, dispatching on `recipe_version`.

## Recipes

94 recipes: all 36 from upstream spark-vllm-docker, converted to v2 and keeping
upstream's directory layout, plus one new NVFP4 recipe, two llama.cpp ones, three
embeddings ones (Qwen3-Embedding-4B and 8B and bge-m3, each run alone on
one Spark), three Inkling 2 Mini ones on SGLang, eleven written and run
on a two-Spark cluster (three base checkpoints and eight refusal-abliterated
ones), four for Qwen4-35B-A3B on the vLLM project's Qwen4 image (one node
and two; the stock checkpoint and an uncensored one), and eleven that serve
pictures, each run on one Spark on SGLang Diffusion, on vLLM-Omni or on both
(FLUX.2 klein 4B and 9B, Z-Image Turbo, Qwen-Image-2512 and NVIDIA's NVFP4
Qwen-Image, FLUX.1 dev, FLUX 3 Image Klein, FLUX.2 dev in BF16 and in
NVFP4, and Krea 2 Turbo and Raw), and four that serve video, run the same way (Wan 2.2 TI2V-5B,
T2V-A14B and I2V-A14B, and LTX-2.5 with sound), and four more video ones
from the faster variants (FastWan 2.2 TI2V-5B distilled to three steps,
TurboWan 2.2 I2V-A14B distilled to four, Wan-Animate 2 14B distilled, and
NVIDIA's NVFP4 Wan 2.2 T2V-A14B), and eight that speak, listen and sing,
each run on one Spark: three that speak on vLLM-Omni (Qwen3-TTS 1.7B with
named voices and with cloning, and VoxCPM2 in the `vllm-omni/voxcpm` image),
three that transcribe on vLLM (Qwen3-ASR 1.7B, Whisper large-v3-turbo, and
NVIDIA's Nemotron 3.5 Transcribe with speakers), and two that make songs
(MiniMax Music 3 on vLLM-Omni, ACE-Step 1.5 on its own engine), and two
System 1 decision models, each run on one Spark (Cloudflare's Clef-Flash on
the `sglang/clef` variant, Laya on its own engine), and two on the
`tensorfold/dsv41` variant: DeepSeek-V4.1-Flash-1214 and its abliterated twin
as EXL3 2.9 bpw packs, run across two Sparks.
One recipe is for a Mac instead of a Spark: the language model macOS 27 ships,
on the `apple` engine. It says `model: none`, because there is nothing to
download, and its terms are Apple's.
"Engines" is what the recipe declares, not what has been proven on hardware.

| Path | Name | Model | Engines | Topology |
|---|---|---|---|---|
| `2x-spark-cluster/deepseek-v4.1-flash-1214-exl3-tensorfold-tp2.yaml` | DeepSeek-V4.1-Flash-1214 EXL3 2.9bpw (TensorFold, TP=2) | nixlab/DeepSeek-V4.1-Flash-1214-EXL3-2.9bpw | **tensorfold** | cluster, min 2 |
| `2x-spark-cluster/deepseek-v4.1-flash-1214-obliterated-exl3-tensorfold-tp2.yaml` | DeepSeek-V4.1-Flash-1214 Obliterated EXL3 2.9bpw (TensorFold, TP=2) | nixlab/DeepSeek-V4.1-Flash-1214-Obliterated-EXL3-2.9bpw | **tensorfold** | cluster, min 2 |
| `2x-spark-cluster/inkling-2-mini-uncensored-tp2.yaml` | Inkling-2-Mini-Uncensored (TP=2) | OpenUncensored/Inkling-2-Mini-Uncensored | **sglang** | cluster, min 2 |
| `2x-spark-cluster/muse-glimmer-1.5-30b-nvfp4-dflash2-tp2.yaml` | Muse Glimmer 1.5 30B NVFP4 + DFlash-2 draft (TP=2) | meta-models/Muse-Glimmer-1.5-30B-NVFP4 | vllm | cluster, min 2 |
| `2x-spark-cluster/qwen4-35b-a3b-nvfp4-tp2.yaml` | Qwen4-35B-A3B-NVFP4 (TP=2) | local-inference-lab/Qwen4-35B-A3B-NVFP4 | vllm | cluster, min 2 |
| `2x-spark-cluster/qwen4-35b-a3b-uncensored-nvfp4-tp2.yaml` | Qwen4-35B-A3B-Uncensored-NVFP4 (TP=2) (dealignai) | dealignai/Qwen4-35B-A3B-UNCENSORED-NVFP4 | vllm | cluster, min 2 |
| `3x-spark-cluster/qwen3.5-397b-int4-autoround.yaml` | Qwen3.5-397B-INT4-Autoround (PP=3) | Intel/Qwen3.5-397B-A17B-int4-AutoRound | vllm | cluster, min 3 |
| `4x-spark-cluster/minimax-m2.5.yaml` | MiniMax-M2.5 | MiniMaxAI/MiniMax-M2.5 | vllm | cluster, min 4 |
| `4x-spark-cluster/nemotron-3-ultra-nvfp4.yaml` | Nemotron-3-Ultra-NVFP4 | nvidia/NVIDIA-Nemotron-3-Ultra-550B-A55B-NVFP4 | vllm | cluster, min 4 |
| `4x-spark-cluster/qwen3.5-397b-a17B-fp8.yaml` | Qwen3.5-397B-A17B-FP8 | Qwen/Qwen3.5-397B-A17B-FP8 | vllm | cluster, min 4 |
| `4x-spark-cluster/qwen3.5-397b-int4-autoround.yaml` | Qwen3.5-397B-INT4-Autoround | Intel/Qwen3.5-397B-A17B-int4-AutoRound | vllm | cluster, min 4 |
| `8x-spark-cluster/glm-5.2-nvfp4.yaml` | GLM-5.2-NVFP4 (TP=8) | nvidia/GLM-5.2-NVFP4 | vllm | cluster, min 8 |
| `ace-step-1.5.yaml` | ACE-Step 1.5 (**serves music**) | ACE-Music/Ace-Step1.5 | **ace-step** | solo |
| `apple-on-device-model.yaml` | Apple on-device model (macOS 27; Apple's terms, accepted on the Mac) | none (part of macOS) | **apple** | solo, a Mac |
| `bge-m3.yaml` | bge-m3 (**serves embedding**) | BAAI/bge-m3 | vllm | solo |
| `bonsai-2-27b-ternary.yaml` | Bonsai-2-27B (ternary, llama.cpp) | prism-ml/Ternary-Bonsai-2-27B-gguf | **llama-cpp** | any |
| `clef-flash.yaml` | Cloudflare Clef-Flash (**serves decision**) | Cloudflare/clef-flash | **sglang/clef** | solo |
| `deepseek-v4-flash-0731.yaml` | DeepSeek-V4-Flash-0731 | deepseek-ai/DeepSeek-V4-Flash-0731 | vllm | cluster |
| `deepseek-v4-flash.yaml` | DeepSeek-V4-Flash | deepseek-ai/DeepSeek-V4-Flash | vllm | cluster |
| `diffusion-gemma-bf16-thinking.yaml` | Diffusion-Gemma-BF16-Thinking | google/diffusiongemma-26B-A4B-it | vllm | solo |
| `diffusion-gemma-bf16.yaml` | Diffusion-Gemma-BF16 | google/diffusiongemma-26B-A4B-it | vllm | solo |
| `diffusion-gemma-nvfp4-thinking.yaml` | Diffusion-Gemma-NVFP4-Thinking | nvidia/diffusiongemma-26B-A4B-it-NVFP4 | vllm | solo |
| `diffusion-gemma-nvfp4.yaml` | Diffusion-Gemma-NVFP4 | nvidia/diffusiongemma-26B-A4B-it-NVFP4 | vllm | solo |
| `fastwan2.2-ti2v-5b.yaml` | FastWan2.2-TI2V-5B (**serves video**) | FastVideo/FastWan2.2-TI2V-5B-FullAttn-Diffusers | **vllm-omni**, **sglang-diffusion** | solo |
| `flux-3-image-klein.yaml` | FLUX-3-Image-Klein (**serves image**; gated, FLUX Kommunity License) | black-forest-labs/flux-3-image-klein | **sglang-diffusion**, **vllm-omni** | solo |
| `flux.1-dev.yaml` | FLUX.1-dev (**serves image**; gated, non-commercial) | black-forest-labs/FLUX.1-dev | **sglang-diffusion**, **vllm-omni** | solo |
| `flux.2-dev-nvfp4.yaml` | FLUX.2-dev-NVFP4 (**serves image**; non-commercial) | black-forest-labs/FLUX.2-dev-NVFP4 | **sglang-diffusion** | solo |
| `flux.2-dev.yaml` | FLUX.2-dev (**serves image**; gated, non-commercial; takes the whole node) | black-forest-labs/FLUX.2-dev | **vllm-omni** | solo |
| `flux.2-klein-4b.yaml` | FLUX.2-klein-4B (**serves image**; three LoRAs) | black-forest-labs/FLUX.2-klein-4B | **sglang-diffusion**, **vllm-omni** | solo |
| `flux.2-klein-9b.yaml` | FLUX.2-klein-9B (**serves image**; gated, non-commercial; four LoRAs on SGLang Diffusion) | black-forest-labs/FLUX.2-klein-9B | **sglang-diffusion**, **vllm-omni** | solo |
| `gemma4-12b-abliterated-nvfp4.yaml` | Gemma4-12B-Abliterated-NVFP4 (AEON-7) | AEON-7/Gemma-4-12B-it-AEON-Abliterated-K4-NVFP4 | vllm | solo |
| `gemma4-12b-nvfp4-unsloth.yaml` | Gemma4-12B-NVFP4 (Unsloth) | unsloth/gemma-4-12b-it-NVFP4 | vllm | solo |
| `gemma4-26b-a4b-nvfp4-nodraft.yaml` | Gemma4-26B-A4B-NVFP4 (no draft model, fixed KV) | nvidia/Gemma-4-26B-A4B-NVFP4 | vllm | solo |
| `gemma4-26b-a4b-nvfp4.yaml` | Gemma4-26B-A4B-NVFP4 | nvidia/Gemma-4-26B-A4B-NVFP4 | vllm | solo |
| `gemma4-26b-a4b-uncensored-nvfp4.yaml` | Gemma4-26B-A4B-Uncensored-NVFP4 (AEON-7) | AEON-7/Gemma-4-26B-A4B-it-Uncensored-NVFP4 | vllm | solo |
| `gemma4-26b-a4b.yaml` | Gemma4-26B-A4B | google/gemma-4-26B-A4B-it | vllm, **sglang** | any |
| `glm-4.7-flash-awq.yaml` | GLM-4.7-Flash-AWQ | cyankiwi/GLM-4.7-Flash-AWQ-4bit | vllm, **sglang** | any |
| `glm-5.3-flash-uncensored-nvfp4.yaml` | GLM-5.3-Flash-Uncensored-NVFP4 | dealignai/GLM-5.3-Flash-UNCENSORED-NVFP4 | vllm | cluster |
| `inkling-2-mini-uncensored.yaml` | Inkling-2-Mini-Uncensored | OpenUncensored/Inkling-2-Mini-Uncensored | **sglang** | solo |
| `inkling-2-mini.yaml` | Inkling-2-Mini | thinkingmachines/Inkling-2-Mini | **sglang** | solo |
| `inkling-small-nvfp4.yaml` | Inkling-Small-NVFP4 | thinkingmachines/Inkling-Small-NVFP4 | vllm | cluster |
| `krea-2-raw.yaml` | Krea-2-Raw (**serves image**; gated, Krea 2 Community License) | krea/Krea-2-Raw | **vllm-omni** | solo |
| `krea-2-turbo.yaml` | Krea-2-Turbo (**serves image**; gated, Krea 2 Community License; nine LoRAs) | krea/Krea-2-Turbo | **vllm-omni**, **sglang-diffusion** | solo |
| `laya.yaml` | Laya (**serves decision**) | convaiinnovations/laya | **laya** | solo |
| `ltx-2.5.yaml` | LTX-2.5 (**serves video**; gated, LTX-2.x community licence agreement) | Lightricks/LTX-2.5-Diffusers | **sglang-diffusion** | solo |
| `minimax-m2-awq.yaml` | MiniMax-M2-AWQ | QuantTrio/MiniMax-M2-AWQ | vllm, **sglang** | cluster |
| `minimax-m2.5-awq.yaml` | MiniMax-M2.5-AWQ | cyankiwi/MiniMax-M2.5-AWQ-4bit | vllm | cluster |
| `minimax-m2.7-awq.yaml` | MiniMax-M2.7-AWQ | cyankiwi/MiniMax-M2.7-AWQ-4bit | vllm | cluster |
| `minimax-m2.7-uncensored-awq.yaml` | MiniMax-M2.7-Uncensored-AWQ | alonsoko/MiniMax-M2.7-BF16-ultra-uncensored-heretic-AWQ-W4A16 | vllm | cluster |
| `minimax-music3.yaml` | MiniMax Music 3 (**serves music**) | MiniMaxAI/MiniMax-Music3 | **vllm-omni** | solo |
| `muse-glimmer-1.5-30b-nvfp4-dflash2.yaml` | Muse Glimmer 1.5 30B NVFP4 + DFlash-2 draft | meta-models/Muse-Glimmer-1.5-30B-NVFP4 | vllm | solo |
| `nemotron-3-nano-nvfp4.yaml` | Nemotron-3-Nano-NVFP4 | nvidia/NVIDIA-Nemotron-3-Nano-30B-A3B-NVFP4 | vllm | solo |
| `nemotron-3-super-nvfp4.yaml` | Nemotron-3-Super-NVFP4-CUTLASS-Optimized | nvidia/NVIDIA-Nemotron-3-Super-120B-A12B-NVFP4 | vllm | any |
| `nemotron-3.5-lightning.yaml` | NVIDIA-Nemotron-3.5-Lightning-30B-A3B-NVFP4 | nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-NVFP4 | vllm | any |
| `nemotron-3.5-super-vl-nvfp4-abliterated.yaml` | Nemotron-3.5-Super-VL-NVFP4-Abliterated | armin1/Nemotron-3.5-Super-VL-120B-A12B-NVFP4-abliterated | vllm | any |
| `nemotron-3.5-super-vl-nvfp4.yaml` | Nemotron-3.5-Super-VL-NVFP4 | nvidia/NVIDIA-Nemotron-3.5-Super-VL-120B-A12B-NVFP4 | vllm | any |
| `nemotron-3.5-transcribe-nvfp4.yaml` | Nemotron 3.5 Transcribe NVFP4 (**serves transcription**) | nvidia/NVIDIA-Nemotron-3.5-Transcribe-30B-A4B-NVFP4 | vllm | solo |
| `openai-gpt-oss-120b.yaml` | OpenAI-GPT-OSS-120B | openai/gpt-oss-120b | vllm | solo |
| `qwen-image-2512.yaml` | Qwen-Image-2512 (**serves image**; three LoRAs on SGLang Diffusion) | Qwen/Qwen-Image-2512 | **sglang-diffusion**, **vllm-omni** | solo |
| `qwen-image-nvfp4.yaml` | Qwen-Image-NVFP4 (**serves image**; NVIDIA Open Model Agreement) | nvidia/Qwen-Image-NVFP4 | **sglang-diffusion** | solo |
| `qwen2.5-0.5b-instruct-gguf.yaml` | Qwen2.5-0.5B-Instruct (GGUF, llama.cpp) | Qwen/Qwen2.5-0.5B-Instruct-GGUF | **llama-cpp** | solo |
| `qwen3-asr-1.7b.yaml` | Qwen3-ASR 1.7B (**serves transcription**) | Qwen/Qwen3-ASR-1.7B | vllm | solo |
| `qwen3-coder-next-fp8.yaml` | Qwen3-Coder-Next-FP8 | Qwen/Qwen3-Coder-Next-FP8 | vllm | any |
| `qwen3-coder-next-int4-autoround.yaml` | Qwen3-Coder-Next-int4-Autoround | Intel/Qwen3-Coder-Next-int4-AutoRound | vllm | solo |
| `qwen3-embedding-4b.yaml` | Qwen3-Embedding-4B (**serves embedding**) | Qwen/Qwen3-Embedding-4B | vllm | solo |
| `qwen3-embedding-8b.yaml` | Qwen3-Embedding-8B (**serves embedding**) | Qwen/Qwen3-Embedding-8B | vllm | solo |
| `qwen3-tts-1.7b-base.yaml` | Qwen3-TTS 1.7B Base (**serves speech**) | Qwen/Qwen3-TTS-12Hz-1.7B-Base | **vllm-omni** | solo |
| `qwen3-tts-1.7b-customvoice.yaml` | Qwen3-TTS 1.7B CustomVoice (**serves speech**) | Qwen/Qwen3-TTS-12Hz-1.7B-CustomVoice | **vllm-omni** | solo |
| `qwen3.5-122b-abliterated-nvfp4.yaml` | Qwen3.5-122B-Abliterated-NVFP4 | w341e/Qwen3.5-122B-A10B-abliterated-NVFP4 | vllm | cluster |
| `qwen3.5-122b-fp8.yaml` | Qwen3.5-122B-FP8 | Qwen/Qwen3.5-122B-A10B-FP8 | vllm | cluster |
| `qwen3.5-122b-int4-autoround.yaml` | Qwen3.5-122B-INT4-Autoround | Intel/Qwen3.5-122B-A10B-int4-AutoRound | vllm | any |
| `qwen3.5-35b-a3b-fp8.yaml` | Qwen35-35B-A3B | Qwen/Qwen3.5-35B-A3B-FP8 | vllm | any |
| `qwen3.5-397b-heretic-int4-autoround.yaml` | Qwen3.5-397B-Heretic-INT4-Autoround | happypatrick/Qwen3.5-397B-A17B-heretic-int4-AutoRound | vllm | cluster |
| `qwen3.5-397b-int4-autoround.yaml` | Qwen3.5-397B-INT4-Autoround | Intel/Qwen3.5-397B-A17B-int4-AutoRound | vllm | cluster |
| `qwen3.6-35b-a3b-fp8-dflash.yaml` | Qwen36-35B-A3B | Qwen/Qwen3.6-35B-A3B-FP8 | vllm | any |
| `qwen3.6-35b-a3b-fp8.yaml` | Qwen36-35B-A3B | Qwen/Qwen3.6-35B-A3B-FP8 | vllm | any |
| `qwen3.6-35b-a3b-nvfp4-no-mtp.yaml` | Qwen3.6-35B-A3B-NVFP4-Marlin-No-MTP | nvidia/Qwen3.6-35B-A3B-NVFP4 | vllm | any |
| `qwen3.6-35b-a3b-nvfp4.yaml` | Qwen3.6-35B-A3B-NVFP4-Marlin | nvidia/Qwen3.6-35B-A3B-NVFP4 | vllm | any |
| `qwen3.8-27b-abliterated-nvfp4-dflash2.yaml` | Qwen3.8-27B-Abliterated-NVFP4-DFlash2 | sakamakismile/Huihui-Qwen3.8-27B-abliterated-NVFP4 | vllm | any |
| `qwen3.8-27b-nvfp4-dflash2.yaml` | Qwen3.8-27B-NVFP4-DFlash2 | RadixArk/Qwen3.8-27B-NVFP4 | vllm | any |
| `qwen3.8-27b-nvfp4-unsloth.yaml` | Qwen3.8-27B-NVFP4 (Unsloth) | unsloth/Qwen3.8-27B-NVFP4 | vllm | any |
| `qwen4-35b-a3b-nvfp4.yaml` | Qwen4-35B-A3B-NVFP4 | local-inference-lab/Qwen4-35B-A3B-NVFP4 | vllm | solo |
| `qwen4-35b-a3b-uncensored-nvfp4.yaml` | Qwen4-35B-A3B-Uncensored-NVFP4 (dealignai) | dealignai/Qwen4-35B-A3B-UNCENSORED-NVFP4 | vllm | solo |
| `step-3.7-flash-fp8.yaml` | Step-3.7-Flash-FP8 | stepfun-ai/Step-3.7-Flash-FP8 | vllm | cluster |
| `step-3.7-flash-nvfp4.yaml` | Step-3.7-Flash-NVFP4 | stepfun-ai/Step-3.7-Flash-NVFP4 | vllm | cluster |
| `turbowan2.2-i2v-a14b.yaml` | TurboWan2.2-I2V-A14B (**serves video**) | IPostYellow/TurboWan2.2-I2V-A14B-Diffusers | **sglang-diffusion** | solo |
| `voxcpm2.yaml` | VoxCPM2 (**serves speech**) | openbmb/VoxCPM2 | **vllm-omni/voxcpm** | solo |
| `wan2.2-animate-2-14b-distilled.yaml` | Wan2.2-Animate-2-14B-Distilled (**serves video**) | Wan-AI/Wan2.2-Animate-2-14B-Distilled-Diffusers | **sglang-diffusion** | solo |
| `wan2.2-i2v-a14b.yaml` | Wan2.2-I2V-A14B (**serves video**) | Wan-AI/Wan2.2-I2V-A14B-Diffusers | **sglang-diffusion** | solo |
| `wan2.2-t2v-a14b-nvfp4.yaml` | Wan2.2-T2V-A14B-NVFP4 (**serves video**) | nvidia/Wan2.2-T2V-A14B-Diffusers-NVFP4 | **sglang-diffusion** | solo |
| `wan2.2-t2v-a14b.yaml` | Wan2.2-T2V-A14B (**serves video**) | Wan-AI/Wan2.2-T2V-A14B-Diffusers | **sglang-diffusion**, **vllm-omni** | solo |
| `wan2.2-ti2v-5b.yaml` | Wan2.2-TI2V-5B (**serves video**) | Wan-AI/Wan2.2-TI2V-5B-Diffusers | **vllm-omni**, **sglang-diffusion** | solo |
| `whisper-large-v3-turbo.yaml` | Whisper large-v3-turbo (**serves transcription**) | openai/whisper-large-v3-turbo | vllm | solo |
| `z-image-turbo.yaml` | Z-Image-Turbo (**serves image**; four LoRAs on SGLang Diffusion) | Tongyi-MAI/Z-Image-Turbo | **sglang-diffusion**, **vllm-omni** | solo |

Two upstream names repeat (`Qwen3.5-397B-INT4-Autoround`, `Qwen36-35B-A3B`).
They are kept verbatim; the path is what identifies a recipe here, and the
artifact name is derived from it.

### Why almost everything is vLLM only

An `engines.sglang` block is a claim that the recipe would work on SGLang, so
one is only present where that claim is defensible. A recipe stays vLLM only
when it depends on any of:

- **vLLM mods** — patches applied inside the container. SGLang has no mod
  mechanism at all, so a recipe whose chat template, weight loader or kernel
  fix arrives as a mod cannot run anywhere else.
- **A vLLM-only image** — `vllm-node-b12x` or `vllm-node-mxfp4`.
- **B12X kernels** — `--moe-backend b12x`, `--attention-backend B12X`,
  `B12X_MLA_SPARSE`.
- **vLLM-only flags** — `--load-format instanttensor`, `--mxfp4-backend`,
  `--diffusion-config`, `--reasoning-parser-plugin`, `--speculative-config`
  and the `--mamba-*` cache controls.
- **A quantisation path that is vLLM's** — NVFP4 through vLLM's Marlin or
  CUTLASS MoE backends, INT4-AutoRound through Marlin.

One recipe is neither: `bonsai-2-27b-ternary` runs on llama.cpp and nowhere
else. It serves GGUF rather than safetensors, and its ternary packings need
kernels that exist only in PrismML's llama.cpp fork — so it pins the
`llama-cpp-prism` image, and there is no version of it for an engine that
reads safetensors.

`qwen2.5-0.5b-instruct-gguf` is the other llama.cpp recipe, on the stock
image, and the one recipe here that runs on an x86_64 host as well as on a
Spark: the stock `llama-cpp` engine image is published for `linux/arm64` and
`linux/amd64` under one tag, and every other engine image is arm64-only. It
is a 676 MB smoke test for the whole deploy path, not a model to serve.

Three recipes clear that bar: `gemma4-26b-a4b`, `glm-4.7-flash-awq` and
`minimax-m2-awq`. Each is a plain dense or MoE checkpoint in a format SGLang
supports, with no mods, the stock image and no vLLM-only loader. None has been
run on a Spark under SGLang; each block says in a comment what specifically is
unverified about it (usually the parser names, which SGLang spells differently
from vLLM).

### Notes on the conversion from upstream v1

- The engine-neutral values were lifted out of the `command` template into
  `params`, including ones that were literals in the template rather than
  entries in `defaults`.
- Everything else moved under `engines.vllm`: every vLLM flag, `mods`,
  `build_args`, `env`, and `container` as `image`. Non-neutral `defaults`
  (`block_size`, `num_speculative_tokens`, `served_model_name`, …) are inlined
  as literals in `args` rather than exposed as pseudo-neutral params.
- `--distributed-executor-backend ray` is dropped everywhere. Spark Pulse
  never uses Ray and its vLLM engine strips the flag; each affected recipe
  says so.
- `step-3.7-flash-fp8.yaml` sets `gpu_memory_utilization: 108`. That is
  **GiB**, not a fraction: it uses the `gpu-mem-util-gb` mod, which replaces
  the flag with `--gpu-memory-utilization-gb`. It cannot live in `params`,
  where the value means a 0–1 fraction on every engine, so it stays literal in
  the vLLM args. `qwen3.5-397b-int4-autoround.yaml` did the same until the mod
  stopped applying to the current vLLM image; the recipe says what replaced it.
- `deepseek-v4-flash-0731.yaml` sets `max_model_len: auto`, which is not a
  number, so `--max-model-len auto` also stays in the vLLM args.

## Tooling

Zero dependencies, Node 26, run from the repo root.

```bash
node packages/validate/index.mjs                        # validate every recipe
node packages/validate/index.mjs --dir recipes/x.yaml   # or one file/directory
node packages/inventory/index.mjs                       # write index.yaml
node packages/publish/index.mjs --dry-run               # print the OCI manifest
node packages/publish/index.mjs --version 1.2.0         # push to the registry
node --test packages/publish/                           # check the published layout
```

| Package | What it does |
|---|---|
| `packages/lib/yaml.mjs` | YAML subset parser and serializer. Block mappings and sequences at any depth, all six block-scalar headers, flow collections, quoted scalars. Checked against PyYAML over every recipe in this repo, in spark-pulse and upstream. |
| `packages/lib/recipes.mjs` | Recipe discovery and summarising, shared by the other three so they always see the same files and read the same fields. |
| `packages/validate/index.mjs` | Validates against `schemas/recipe.schema.json` with a Draft-07 subset validator (`$ref` via an `$id` registry, `oneOf`, `enum`, `propertyNames`, `dependencies`, `additionalProperties`). Walks the tree by default and reports every failure. |
| `packages/inventory/index.mjs` | Writes `index.yaml`: one entry per recipe with `name`, `artifactName`, `container`, `model`, `description`, `recipe_version`, `engines`, `solo_only`, `cluster_only`, `min_nodes`, `artifactRef` and `path`. Generated, not committed. |
| `packages/publish/index.mjs` | Builds the collection and pushes it to the registry over its HTTP API, eight recipes at a time, in the layout `ds porter` published (it replaced `ds porter push`, which `ds` stops after five minutes). Per-recipe annotations carry the metadata spark-pulse's OCI browser reads without pulling any YAML. |

Artifact names come from the path below `recipes/`, with `/` replaced by `-`,
because three different recipes share the basename
`qwen3.5-397b-int4-autoround.yaml`.

### CI

`validate.yml` runs the validator, the inventory and a publish dry-run on every
pull request. `publish.yml` runs semantic-release on `main` and, when a release
is cut, validates, regenerates `index.yaml` and pushes the collection to
`ghcr.io`.

## Adding a recipe

1. Write `recipes/<name>.yaml` (or `recipes/<Nx-spark-cluster>/<name>.yaml` if
   it needs a fixed node count) in v2.
2. Put only genuinely engine-neutral values in `params`; everything else goes
   under `engines.<engine>`.
3. Add an `engines.sglang` block only if the recipe would really run there —
   and say in a comment what you have not verified.
4. `node packages/validate/index.mjs`.
5. Cross-check against the real parser, which is the authority:
   ```bash
   cd ../spark-pulse && .venv/bin/python -c \
     "from spark_pulse.tools.recipe_schema import validate_recipe_dir; \
      print([r for r in validate_recipe_dir('../spark-pulse-recipes/recipes') if not r['ok']])"
   ```
   A recipe this repo's validator accepts but spark-pulse rejects is a bug.
