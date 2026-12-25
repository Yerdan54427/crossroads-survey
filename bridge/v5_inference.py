"""Keep the Vulkan and PyTorch OpenMP runtimes in separate processes."""
import atexit
import json
from pathlib import Path
import queue
import subprocess
import sys
import threading
from v5_model import RUNTIME, InferenceError


class Client:
    def __init__(self):
        self.process = None
        self.timer = None
        self.lock = threading.RLock()
        self.cache = {}
        self.count = 0
        self.device = ""
        atexit.register(self.stop)

    def ready(self):
        return bool(self.process and self.process.poll() is None)

    def stop(self):
        with self.lock:
            if self.timer:
                self.timer.cancel()
            p = self.process
            self.process = None
            self.cache.clear()
            if p:
                try:
                    p.stdin.close()
                    p.wait(timeout=6)
                except (OSError, subprocess.TimeoutExpired):
                    p.kill()
                    p.wait()

    def _start(self):
        with (RUNTIME / "inference.log").open("wb") as log:
            p = subprocess.Popen([sys.executable, "-B", "-u", "-X", "utf8", str(Path(__file__).resolve())],
                stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=log,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        self.process = p
        self.responses = responses = queue.Queue()

        def pump():
            try:
                for line in p.stdout:
                    if line.startswith(b"V5 "):
                        responses.put(json.loads(line[3:]))
            finally:
                responses.put(None)
        threading.Thread(target=pump, daemon=True).start()

    def request(self, req):
        with self.lock:
            if self.timer:
                self.timer.cancel()
            if not self.ready():
                self.stop()
                self._start()
            try:
                self.process.stdin.write(json.dumps(req, allow_nan=False).encode() + b"\n")
                self.process.stdin.flush()
                reply = self.responses.get(timeout=150)
                if not reply:
                    self.stop()
                    raise InferenceError("7B 推理中断，请查看本机 .local-v5/inference.log。")
                if "error" in reply:
                    raise InferenceError(reply["error"])
                self.device = reply["device"]
                return reply["value"]
            except (OSError, queue.Empty) as e:
                self.stop()
                raise InferenceError("7B 未能及时返回，请重试。") from e
            finally:
                self.timer = threading.Timer(180, self.stop)
                self.timer.daemon = True
                self.timer.start()

    def classify(self, system, text):
        return self.request(dict(system=system, text=text))

    def score(self, state):
        from scene_v5 import action_text
        from v5_score import features
        prompt = action_text(state)
        x = features(state, "action").tolist()
        key = (prompt, tuple(x))
        if key not in self.cache:
            if len(self.cache) > 2048:
                self.cache.clear()
            self.cache[key] = self.request(dict(prompt=prompt, x=x))
            self.count += 1
        return self.cache[key]


if __name__ == "__main__":
    from v5_model import Model
    from v5_score import evaluate
    import numpy as np
    model = Model()
    for line in sys.stdin:
        try:
            cmd = json.loads(line)
            if "text" in cmd:
                result = model.classify(cmd["system"], cmd["text"])
            else:
                z = model.embedding(cmd["prompt"])
                result = evaluate(model.weights, z, np.array(cmd["x"], dtype=np.float32))
            data = dict(value=result, device=model.device)
        except InferenceError as e:
            data = dict(error=str(e))
        print("V5 " + json.dumps(data, allow_nan=False), flush=True)
    model.stop()
