#!/bin/bash
# Makes the LoRA files a recipe names usable through vLLM-Omni's per-request `lora` field.
# vLLM-Omni wants a directory with adapter_config.json and adapter_model.safetensors; a LoRA repository usually
# ships one <name>.safetensors and no config. For every entry of LORA_ADAPTERS ("name=owner/repo:file", separated
# by spaces, set in the recipe's env) this makes /loras/<name>: a link to the file in the Hugging Face cache and a
# config read from the file itself. Nothing is written into the cache. A request then names "path": "/loras/<name>".
set -euo pipefail
exec python3 "$(dirname "$0")/adapters.py"
