"""Build /loras/<name> for every LoRA in LORA_ADAPTERS. See run.sh."""

import glob
import json
import os
import struct
import sys

HUB = os.path.join(os.environ.get("HF_HOME") or "/home/spark/.cache/huggingface", "hub")
OUT = os.environ.get("LORA_DIR", "/loras")


def describe(path):
    """Rank and target module names, from the safetensors header."""
    with open(path, "rb") as f:
        header = json.loads(f.read(struct.unpack("<Q", f.read(8))[0]))
    header.pop("__metadata__", None)
    down = {k: v["shape"] for k, v in header.items() if ".lora_A." in k}
    if not down:
        raise SystemExit(f"{path}: no lora_A tensors, so this is not a LoRA in the layout the engine reads")
    ranks = {shape[0] for shape in down.values()}
    if len(ranks) != 1:
        raise SystemExit(f"{path}: more than one rank ({sorted(ranks)}); one config cannot describe it")
    return ranks.pop(), sorted({k.split(".lora_A.")[0].split(".")[-1] for k in down})


def main():
    entries = os.environ.get("LORA_ADAPTERS", "").split()
    if not entries:
        raise SystemExit("LORA_ADAPTERS is empty: the recipe's env names no LoRA")
    for entry in entries:
        name, _, rest = entry.partition("=")
        repo, _, filename = rest.partition(":")
        if not (name and repo and filename):
            raise SystemExit(f"LORA_ADAPTERS entry {entry!r} is not name=owner/repo:file")
        found = glob.glob(os.path.join(HUB, "models--" + repo.replace("/", "--"), "snapshots", "*", filename))
        if not found:
            raise SystemExit(f"{repo}: {filename} is not in the Hugging Face cache; is it in the recipe's downloads?")
        rank, modules = describe(found[0])
        target = os.path.join(OUT, name)
        os.makedirs(target, exist_ok=True)
        link = os.path.join(target, "adapter_model.safetensors")
        if os.path.lexists(link):
            os.remove(link)
        os.symlink(found[0], link)
        with open(os.path.join(target, "adapter_config.json"), "w") as f:
            # alpha = rank: strength 1.0, which is what a LoRA file with no alpha of its own means.
            json.dump({"peft_type": "LORA", "r": rank, "lora_alpha": rank, "bias": "none", "target_modules": modules}, f)
        print(f"=====> {target}: {repo}/{filename}, rank {rank}, {len(modules)} module names")
    os.chmod(OUT, 0o755)


def demo():
    """python3 adapters.py demo: a made-up cache with one LoRA, then the two files it must yield."""
    import tempfile

    global HUB, OUT
    with tempfile.TemporaryDirectory() as tmp:
        HUB, OUT = os.path.join(tmp, "hub"), os.path.join(tmp, "loras")
        snap = os.path.join(HUB, "models--o--r", "snapshots", "abc")
        os.makedirs(snap)
        header = json.dumps({
            "transformer.blocks.0.attn.to_q.lora_A.weight": {"shape": [8, 64]},
            "transformer.blocks.0.attn.to_q.lora_B.weight": {"shape": [64, 8]},
        }).encode()
        with open(os.path.join(snap, "x.safetensors"), "wb") as f:
            f.write(struct.pack("<Q", len(header)) + header)
        os.environ["LORA_ADAPTERS"] = "x=o/r:x.safetensors"
        main()
        config = json.load(open(os.path.join(OUT, "x", "adapter_config.json")))
        assert (config["r"], config["lora_alpha"], config["target_modules"]) == (8, 8, ["to_q"]), config
        assert os.path.realpath(os.path.join(OUT, "x", "adapter_model.safetensors")) == os.path.realpath(
            os.path.join(snap, "x.safetensors")
        )
        print("demo ok")


if __name__ == "__main__":
    demo() if sys.argv[1:] == ["demo"] else main()
