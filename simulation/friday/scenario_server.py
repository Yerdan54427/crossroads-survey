"""Serve only the built survey and the two fixed local scenario operations."""
import argparse
import json
import os
import shutil
import subprocess
import threading
import webbrowser
from http.client import HTTPConnection
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from scenario import compare, prepare

ROOT = Path(__file__).resolve().parents[2]
HTML = ROOT / "十字路口交通调查.html"
HOST = "127.0.0.1"
HEALTH = b"friday-sumo-v1"


def sumo_binary():
    name = "sumo.exe" if os.name == "nt" else "sumo"
    if os.environ.get("SUMO_BINARY"):
        binary = os.environ["SUMO_BINARY"]
    else:
        home = Path(os.environ.get("SUMO_HOME") or ROOT / ".local-sumo")
        if (home / "bin" / name).is_file():
            binary = str(home / "bin" / name)
            os.environ["SUMO_HOME"] = str(home.resolve())
        else:
            binary = name
    binary = shutil.which(binary)
    if not binary:
        raise SystemExit("找不到 SUMO。请设置 SUMO_BINARY 指向 sumo 可执行文件，或配置 SUMO_HOME。")
    version = subprocess.check_output([binary, "--version"], timeout=10).decode(errors="replace").splitlines()[0]
    print(version, flush=True)
    return str(Path(binary).resolve())


class LocalHandler(BaseHTTPRequestHandler):
    def headers_for(self, code, size, mime):
        self.send_response(code)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(size))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("X-Frame-Options", "DENY")
        self.end_headers()

    def reply(self, code, data):
        raw = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode()
        self.headers_for(code, len(raw), "application/json; charset=utf-8")
        self.wfile.write(raw)

    def do_GET(self):
        if self.headers.get("Host") != self.server.host:
            return self.send_error(403)
        if self.path == "/health":
            self.headers_for(200, len(HEALTH), "text/plain")
            return self.wfile.write(HEALTH)
        if self.path == "/favicon.ico":
            return self.headers_for(204, 0, "image/x-icon")
        if self.path not in ("/friday", "/"):
            return self.send_error(404)
        if self.path == "/":
            self.send_response(302)
            self.send_header("Location", "/friday#/control")
            return self.end_headers()
        with HTML.open("rb") as f:
            self.headers_for(200, os.fstat(f.fileno()).st_size, "text/html; charset=utf-8")
            shutil.copyfileobj(f, self.wfile)

    def do_POST(self):
        if (self.headers.get("Host") != self.server.host
                or self.headers.get("Origin") != "http://" + self.server.host
                or self.headers.get("X-Sumo-Local") != "v1"):
            return self.reply(403, {"error": "仅允许本机页面提交。"})
        if self.path not in ("/api/scenario/preview", "/api/scenario/run"):
            return self.send_error(404)
        size = self.headers.get("Content-Length", "")
        if (self.headers.get_content_type() != "application/json" or not size.isdecimal()
                or len(size) > 4 or not 1 <= int(size) <= 2048 or "Transfer-Encoding" in self.headers):
            return self.reply(400, {"error": "请提交一条简短的文字指令。"})
        try:
            body = json.loads(self.rfile.read(int(size)).decode("utf-8"))
        except (ValueError, RecursionError):
            return self.reply(400, {"error": "指令格式有误。"})
        if not isinstance(body, dict) or set(body) != {"text"} or not isinstance(body["text"], str):
            return self.reply(400, {"error": "请只提交文字指令。"})
        try:
            if self.path.endswith("/preview"):
                result = prepare(body["text"])[0]
            elif not self.server.running.acquire(blocking=False):
                return self.reply(409, {"error": "本机正在推演另一组车流，请稍后再试。"})
            else:
                try:
                    result = compare(body["text"], self.server.binary)
                finally:
                    self.server.running.release()
        except ValueError as exc:
            return self.reply(422, {"error": str(exc)})
        except subprocess.TimeoutExpired:
            return self.reply(504, {"error": "本机 SUMO 运行超时，请缩短推演时段。"})
        except subprocess.CalledProcessError as exc:
            print(exc.stderr.decode(errors="replace")[-1500:], flush=True)
            return self.reply(500, {"error": "SUMO 运行失败，详情见启动窗口。"})
        except (OSError, KeyError) as exc:
            print(exc, flush=True)
            return self.reply(500, {"error": "无法读取本机 SUMO 文件，详情见启动窗口。"})
        self.reply(200, result)


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--no-browser", action="store_true")
    cli.add_argument("--port", type=int, default=8770)
    args = cli.parse_args()
    if not HTML.is_file():
        raise SystemExit("缺少十字路口交通调查.html，请先运行 npm run build。")
    host = f"{HOST}:{args.port}"
    url = f"http://{host}/friday#/control"
    try:
        server = ThreadingHTTPServer((HOST, args.port), LocalHandler)
    except OSError:
        try:
            conn = HTTPConnection(HOST, args.port, timeout=2)
            conn.request("GET", "/health")
            if conn.getresponse().read(64) == HEALTH:
                print("服务已启动", url)
                if not args.no_browser:
                    webbrowser.open(url)
                return
        except OSError:
            pass
        raise SystemExit(f"端口 {args.port} 不可用，可通过 --port 指定其他端口。")
    with server:
        server.host = host
        server.binary = sumo_binary()
        server.running = threading.Lock()
        print("周五车流推演", url, "\n使用期间请保持此窗口开启，按 Ctrl+C 结束。", flush=True)
        if not args.no_browser:
            webbrowser.open(url)
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
