#!/usr/bin/env python3
"""Production-build smoke test (CI step). Exits non-zero on any failure.

Serves dist/ with `vite preview` and checks that, under /brain-viz/ :
  * index.html is UTF-8 and its entry script is served as JavaScript,
  * version.json parses and its sha matches `git rev-parse HEAD`,
  * COOP/COEP headers are present (crossOriginIsolated needs them).
Run `npm run build` first. A real browser check lives in verification/.
"""
import json
import re
import subprocess
import sys
import time
import urllib.request

PORT = 4173
BASE = f"http://localhost:{PORT}/brain-viz/"


def get(path):
    with urllib.request.urlopen(BASE + path, timeout=10) as r:
        return r.status, dict(r.headers), r.read()


def main() -> int:
    try:  # refuse a server we did not start: it could be serving another checkout
        get("")
        print(f"FAIL: port {PORT} is already in use; stop that server first")
        return 1
    except Exception:
        pass
    proc = subprocess.Popen(["npx", "vite", "preview", "--port", str(PORT), "--strictPort"],
                            stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(40):
            if proc.poll() is not None:
                print(f"FAIL: vite preview exited early (code {proc.returncode}); did you run `npm run build`?")
                return 1
            try:
                get("")
                break
            except Exception:
                time.sleep(0.5)
        else:
            print("FAIL: vite preview did not come up")
            return 1
        _, headers, body = get("")
        if body[:3] == b"\xef\xbb\xbf" or b"\x00" in body[:64]:
            print("FAIL: index.html is not plain UTF-8"); return 1
        html = body.decode("utf-8")
        m = re.search(r'<script[^>]+src="/brain-viz/(assets/[^"]+\.js)"', html)
        if not m:
            print("FAIL: no /brain-viz/assets/*.js entry script in index.html"); return 1
        _, h, js = get(m.group(1))
        ctype = h.get("Content-Type", "")
        if "javascript" not in ctype or js.lstrip().lower().startswith(b"<!doctype"):
            print(f"FAIL: entry {m.group(1)} served as {ctype!r}"); return 1
        for k in ("Cross-Origin-Opener-Policy", "Cross-Origin-Embedder-Policy"):
            if k not in headers:
                print(f"FAIL: missing header {k}"); return 1
        info = json.loads(get("version.json")[2])
        head = subprocess.run(["git", "rev-parse", "HEAD"], capture_output=True, text=True).stdout.strip()
        if info.get("sha") != head:
            print(f"FAIL: version.json sha {info.get('sha')} != HEAD {head}"); return 1
        print(f"OK: {m.group(1)} ({len(js)} bytes), version {info['version']} @ {head[:9]}")
        return 0
    finally:
        proc.terminate()


if __name__ == "__main__":
    sys.exit(main())
