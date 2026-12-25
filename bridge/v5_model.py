"""In-process Qwen2.5-7B-Instruct for the Windows demo. ABI pinned to llama.cpp b13708."""
import atexit
import ctypes as C
import hashlib
import json
import os
from pathlib import Path
import threading
import numpy as np

RUNTIME = Path(__file__).resolve().parents[1] / ".local-v5"
BASE = "qwen2.5-7b-instruct-q4_k_m-00001-of-00002.gguf"
DLL_SHA = "eaa8ac9a4148809b7c42b470ca1418d2306094be244148391aca7cfae346481a"
P, I, F, B, Z, S = C.c_void_p, C.c_int32, C.c_float, C.c_bool, C.c_size_t, C.c_char_p


class InferenceError(RuntimeError):
    pass


def fields(names, t):
    return [(k, t) for k in names.split()]


class ModelParams(C.Structure):
    _fields_ = (fields("devices overrides", P) + fields("n_gpu_layers split load lazy main_gpu", I)
                + fields("tensor_split progress progress_data kv", P)
                + fields("vocab_only check extra no_host no_alloc mtp", B))


class ContextParams(C.Structure):
    _fields_ = (fields("n_ctx n_batch n_ubatch n_seq_max n_rs_seq n_outputs_max n_outputs_max_per_seq "
                       "n_threads n_threads_batch ctx_type rope_scaling_type pooling_type attention flash", I)
                + fields("freq_base freq_scale ext attn beta_fast beta_slow", F)
                + fields("orig_ctx", I) + fields("eval data", P) + fields("type_k type_v", I)
                + fields("moe_size", Z) + fields("moe_share", F) + fields("offload_dir abort abort_data", P)
                + fields("embeddings offload_kqv no_perf op_offload swa_full kv_unified", B)
                + fields("samplers", P) + fields("n_samplers", Z) + fields("ctx_other", P))


class Batch(C.Structure):
    _fields_ = fields("n_tokens", I) + fields("token embd pos n_seq_id seq_id logits", P)


def bind(dll, name, result, *args):
    func = getattr(dll, name)
    func.argtypes, func.restype = args, result
    return func


class Model:
    def __init__(self):
        self.model = self.ctx = self.adapter = self.lib = None
        self.mutex = threading.RLock()
        self.timer = None
        self.generations = self.evaluations = 0
        self.scores = {}
        atexit.register(self.stop)

    def ready(self):
        return self.ctx is not None

    def stop(self):
        with self.mutex:
            if self.timer:
                self.timer.cancel()
            if self.ctx:
                self.lib.llama_free(self.ctx)
            if self.adapter:
                self.lib.llama_adapter_lora_free(self.adapter)
            if self.model:
                self.lib.llama_model_free(self.model)
            self.model = self.ctx = self.adapter = None
            self.scores.clear()

    def _library(self):
        dll = RUNTIME / "llama.dll"
        if C.sizeof(P) != 8 or hashlib.sha256(dll.read_bytes()).hexdigest() != DLL_SHA:
            raise InferenceError("本机运行库版本不匹配，需要指定的 64 位 b13708 版本。")
        self.dll_dir = os.add_dll_directory(str(RUNTIME))
        g = self.ggml = C.CDLL(str(RUNTIME / "ggml.dll"))
        lib = self.lib = C.CDLL(str(dll))
        bind(g, "ggml_backend_load_all_from_path", None, S)(str(RUNTIME).encode())
        bind(g, "ggml_backend_dev_by_name", P, S)
        base = self.ggml_base = C.CDLL(str(RUNTIME / "ggml-base.dll"))
        bind(base, "ggml_backend_dev_description", S, P)
        bind(base, "ggml_backend_dev_memory", None, P, P, P)
        bind(lib, "llama_backend_init", None)()
        for name, result, args in (
            ("model_default_params", ModelParams, []), ("context_default_params", ContextParams, []),
            ("model_load_from_file", P, [S, ModelParams]), ("init_from_model", P, [P, ContextParams]),
            ("model_get_vocab", P, [P]), ("model_n_embd", I, [P]), ("vocab_n_tokens", I, [P]),
            ("adapter_lora_init", P, [P, S]), ("set_adapters_lora", I, [P, P, Z, P]),
            ("tokenize", I, [P, S, I, P, I, B, B]), ("token_to_piece", I, [P, I, P, I, I, B]),
            ("set_embeddings", None, [P, B]), ("get_memory", P, [P]), ("memory_clear", None, [P, B]),
            ("batch_get_one", Batch, [P, I]), ("decode", I, [P, Batch]),
            ("get_logits_ith", C.POINTER(F), [P, I]), ("get_embeddings_ith", C.POINTER(F), [P, I]),
            ("adapter_lora_free", None, [P]), ("free", None, [P]), ("model_free", None, [P]),
        ):
            bind(lib, "llama_" + name, result, *args)

    def _start(self):
        if not self.lib:
            self._library()
        g, lib = self.ggml, self.lib
        meta = json.loads((RUNTIME / "v5.json").read_text())
        for name in ("v5-lora.gguf", "actor.npz"):
            if hashlib.sha256((RUNTIME / name).read_bytes()).hexdigest() != meta["files"][name]:
                raise InferenceError("第五轮模型校验失败，请重新导出。")
        with np.load(RUNTIME / "actor.npz", allow_pickle=False) as data:
            self.weights = dict(data)
        params = lib.llama_model_default_params()
        params.n_gpu_layers = 0
        self.device = "CPU"
        for i in range(8):
            gpu = g.ggml_backend_dev_by_name(f"Vulkan{i}".encode())
            if not gpu or b"NVIDIA" not in self.ggml_base.ggml_backend_dev_description(gpu):
                continue
            free, total = Z(), Z()
            self.ggml_base.ggml_backend_dev_memory(gpu, C.byref(free), C.byref(total))
            if free.value > (5000 << 20):
                self.device = self.ggml_base.ggml_backend_dev_description(gpu).decode()
                devices = (P*2)(gpu, None)
                params.devices, params.n_gpu_layers, params.split = C.addressof(devices), 99, 0
                break
        self.model = lib.llama_model_load_from_file(str(RUNTIME / BASE).encode(), params)
        if not self.model or lib.llama_model_n_embd(self.model) != 3584:
            raise InferenceError("Qwen2.5-7B-Instruct 未能加载。")
        self.vocab = lib.llama_model_get_vocab(self.model)
        self.n = lib.llama_vocab_n_tokens(self.vocab)
        self.adapter = lib.llama_adapter_lora_init(self.model, str(RUNTIME / "v5-lora.gguf").encode())
        if not self.adapter:
            raise InferenceError("无法加载第五轮 LoRA。")
        cfg = lib.llama_context_default_params()
        cfg.n_ctx = cfg.n_batch = cfg.n_ubatch = 1024
        cfg.pooling_type = 0
        cfg.n_threads = cfg.n_threads_batch = 6
        self.ctx = lib.llama_init_from_model(self.model, cfg)
        self.mode = None
        if not self.ctx:
            raise InferenceError("7B 推理环境初始化失败。")

    def _prompt(self, prompt, action):
        if not self.ready():
            try:
                self._start()
            except Exception:
                self.stop()
                raise
        if self.timer:
            self.timer.cancel()
        self.timer = threading.Timer(180, self.stop)
        self.timer.daemon = True
        self.timer.start()
        lib = self.lib
        lib.llama_memory_clear(lib.llama_get_memory(self.ctx), True)
        if self.mode != action:
            adapters, scales = (P*1)(self.adapter), (F*1)(1.0)
            if lib.llama_set_adapters_lora(self.ctx, adapters, int(action), scales) != 0:
                raise InferenceError("7B 适配器切换失败。")
            lib.llama_set_embeddings(self.ctx, action)
            self.mode = action
        buf = prompt.encode()
        ids = (I*1000)()
        count = lib.llama_tokenize(self.vocab, buf, len(buf), ids, 1000, False, not action)
        if count <= 0 or (action and count > 96):
            raise InferenceError("指令或动作状态超长，请缩短指令。")
        self._decode(ids, count)

    def _decode(self, ids, count):
        if self.lib.llama_decode(self.ctx, self.lib.llama_batch_get_one(ids, count)):
            raise InferenceError("7B 前向推理失败。")

    def classify(self, system, text):
        with self.mutex:
            prompt = ("<|im_start|>system\n" + system + "<|im_end|>\n<|im_start|>user\n"
                      + text + "<|im_end|>\n<|im_start|>assistant\n")
            self._prompt(prompt, False)
            self.generations += 1
            out = bytearray()
            for _ in range(18):
                logits = self.lib.llama_get_logits_ith(self.ctx, -1)
                tok = int(np.ctypeslib.as_array(logits, shape=(self.n,)).argmax())
                if tok in (151643, 151645):
                    break
                piece = C.create_string_buffer(128)
                length = self.lib.llama_token_to_piece(self.vocab, tok, piece, 128, 0, False)
                if length < 0:
                    raise InferenceError("指令编码无效。")
                out.extend(piece.raw[:length])
                if b"\n" in out:
                    break
                self._decode((I*1)(tok), 1)
            return out.decode(errors="replace").strip()

    def embedding(self, prompt):
        with self.mutex:
            self._prompt(prompt, True)
            z = self.lib.llama_get_embeddings_ith(self.ctx, -1)
            if not z:
                raise InferenceError("7B 未返回动作向量。")
            vector = np.ctypeslib.as_array(z, shape=(3584,)).copy()
            if not np.isfinite(vector).all() or not np.any(vector):
                raise InferenceError("7B 动作特征无效。")
            self.evaluations += 1
            return vector
