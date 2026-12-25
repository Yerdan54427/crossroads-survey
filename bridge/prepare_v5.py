"""Export the frozen V5 PPO actor and action head, convert the existing 7B LoRA to GGUF.

Run once: python -B bridge/prepare_v5.py [path/to/v5]
The original training project is read only. No training, merging or downloads.
"""
import argparse
import hashlib
import io
import json
from pathlib import Path
import re
import sys
import zipfile

SITE = Path(__file__).resolve().parents[1]
DEST = SITE / ".local-v5"
sys.path.insert(0, str(DEST / "python"))


def sha(path):
    with path.open("rb") as f:
        return hashlib.file_digest(f, "sha256").hexdigest()


def export(source):
    import gguf
    import numpy as np
    import torch
    from safetensors.torch import load_file

    frozen = json.loads((source / "results/freeze.json").read_text(encoding="utf-8"))
    ck = source / "checkpoints"
    paths = {"ppo": ck / "ppo.zip", "lora": ck / "scene_adapter/adapter_model.safetensors",
             "heads": ck / "scene_head.safetensors"}
    hashes = {name: sha(p) for name, p in paths.items()}
    if any(hashes[name] != frozen["weights"][name] for name in hashes):
        raise ValueError("第五轮权重与 freeze.json 不符")
    cfg = json.loads((ck / "scene_adapter/adapter_config.json").read_text(encoding="utf-8"))
    if (Path(cfg["base_model_name_or_path"]).name != "Qwen2.5-7B-Instruct"
            or cfg["r"] != 16 or cfg["lora_alpha"] != 32 or cfg["layers_to_transform"] != [24, 25, 26, 27]):
        raise ValueError("需要第五轮 Qwen2.5-7B-Instruct 的四层 LoRA")
    DEST.mkdir(exist_ok=True)
    with zipfile.ZipFile(paths["ppo"]) as f:
        policy = torch.load(io.BytesIO(f.read("policy.pth")), map_location="cpu", weights_only=True)
        config = json.loads(f.read("data"))
        if config["policy_kwargs"] != {"net_arch": [96, 64]}:
            raise ValueError("不支持的 PPO 策略网络")
    arrays = {k.replace("mlp_extractor.policy_net.", "actor."): v.numpy()
              for k, v in policy.items() if "policy_net." in k or k.startswith("action_net.")}
    arrays.update({k: v.numpy() for k, v in load_file(paths["heads"]).items() if k.startswith("action.")})
    if arrays["actor.0.weight"].shape != (96, 36) or arrays["action.numeric.0.weight"].shape != (64, 44):
        raise ValueError("PPO 或动作头特征维数不符")
    np.savez(DEST / "actor.npz", **arrays)

    names = {"q": "attn_q", "k": "attn_k", "v": "attn_v", "o": "attn_output",
             "up": "ffn_up", "down": "ffn_down", "gate": "ffn_gate"}
    # Qwen2 uses the same projection order as the HF checkpoint (no Llama Q/K permutation).
    w = gguf.GGUFWriter(DEST / "v5-lora.gguf", "qwen2")
    w.add_type("adapter")
    w.add_string("adapter.type", "lora")
    w.add_float32("adapter.lora.alpha", cfg["lora_alpha"])
    tensors = load_file(paths["lora"])
    if len(tensors) != 56:
        raise ValueError("第五轮适配器张量不完整")
    for key, v in sorted(tensors.items()):
        layer, proj, side = re.fullmatch(
            r"base_model\.model\.model\.layers\.(\d+)\.(?:self_attn|mlp)\.(\w+)_proj\.lora_([AB])\.weight", key
        ).groups()
        w.add_tensor(f"blk.{layer}.{names[proj]}.weight.lora_{side.lower()}", v.half().numpy())
    w.write_header_to_file()
    w.write_kv_data_to_file()
    w.write_tensors_to_file()
    w.close()
    manifest = dict(source=hashes, gate=frozen["protocol"]["action_gate"],
                    files={name: sha(DEST / name) for name in ("actor.npz", "v5-lora.gguf")})
    (DEST / "v5.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print("已核对并导出第五轮 PPO、动作头及 7B LoRA。")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("v5", type=Path, nargs="?", default=SITE.parent / "v5")
    export(parser.parse_args().v5)
