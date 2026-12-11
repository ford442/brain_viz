#!/usr/bin/env python3
"""
deploy.py — brain_viz

Deploy the Vite build to test.1ink.us/brain-viz via storage.noahcohn.com.
No SFTP credentials are stored in this repo.

Usage (the ONLY deploy command; there is no second script):
  npm ci && npm run build
  DEPLOY_TOKEN=... DEPLOY_TARGET=test npm run deploy     # test.1ink.us/brain-viz/
  DEPLOY_TOKEN=... DEPLOY_TARGET=go   npm run deploy     # go.1ink.us/brain-viz/

Refuses to upload unless (see preflight()):
  * the git working tree is clean (no modified or untracked files),
  * dist/version.json exists, was built from the current HEAD on a clean tree,
  * dist/index.html is UTF-8 (no BOM / UTF-16) and every asset URL it
    references is under /brain-viz/ and exists in dist/.
After upload it fetches <site>/brain-viz/version.json and checks the SHA.
`--skip-live-check` / DEPLOY_SKIP_LIVE_CHECK=1 turns off that last step only.

Requirements:
  pip install requests

Production server requirement — cross-origin isolation:
  The app needs `crossOriginIsolated === true` for SharedArrayBuffer,
  multi-threaded ONNX Runtime and WASM pthreads. Vite sets these headers for
  `npm run dev` and `npm run preview` (see vite.config.js), but a static host
  serving dist/ must send them itself or those paths silently degrade to
  single-threaded/synthetic fallbacks:

      Cross-Origin-Opener-Policy: same-origin
      Cross-Origin-Embedder-Policy: require-corp

  Note that require-corp also blocks cross-origin subresources that do not send
  `Cross-Origin-Resource-Policy` / CORS headers.

  This script cannot set them: it uploads files, and response headers are the
  serving host's configuration. Until a deployed page reports
  `crossOriginIsolated === true`, keep WASM pthreads off (the default). A
  WASM_PTHREADS=1 build is refused at runtime on a non-isolated page — see
  docs/wasm-engine.md, "Threads and cross-origin isolation", for the check and
  an nginx snippet.

Redirects — also server config, not something this script can ship:
  deploy/nginx-redirects.conf sends /brain_viz, /brain_viz/* and /brain-viz to
  /brain-viz/. It has to be included in the test.1ink.us server block by hand.
"""

import io
import json
import os
import re
import subprocess
import sys
import time
import zipfile
from pathlib import Path
from typing import Optional

import requests

# ============================================================
# PER-PROJECT CONFIGURATION
# ============================================================
PROJECT_NAME: str = "brain-viz"
BUILD_DIR: str = "dist"
CONTABO_BASE_URL: str = "https://storage.noahcohn.com"

# Legacy SFTP path was test.1ink.us/brain-viz
TARGET_FOLDER: str = os.getenv("TARGET_FOLDER", "brain-viz")

# Set via environment: export DEPLOY_TOKEN="your_long_token_from_vps_env"
DEPLOY_TOKEN: Optional[str] = os.getenv("DEPLOY_TOKEN")

# Default test site; set DEPLOY_TARGET=go to deploy under go.1ink.us instead.
DEPLOY_TARGET: str = os.getenv("DEPLOY_TARGET", "test")

DEPLOY_MAX_RETRIES: int = int(os.getenv("DEPLOY_MAX_RETRIES", "3"))
DEPLOY_TIMEOUT: int = int(os.getenv("DEPLOY_TIMEOUT", "600"))
# ============================================================



# Files that must always be re-uploaded: the size-skip below would otherwise
# drop them whenever the new content happens to have the same byte length
# (version.json differs only in the sha/timestamp digits).
ALWAYS_UPLOAD = {"index.html", "version.json"}


def _git(*args: str) -> str:
    return subprocess.run(
        ["git", *args], check=True, capture_output=True, text=True
    ).stdout.strip()


def preflight(build_path: Path) -> list:
    """Return a list of reasons the deploy must be refused (empty = OK)."""
    problems = []

    try:
        head = _git("rev-parse", "HEAD")
        dirty = _git("status", "--porcelain", "--untracked-files=normal")
    except Exception as exc:
        return [f"cannot read git state ({exc}); deploy from a git checkout"]
    if dirty:
        lines = dirty.splitlines()
        problems.append(
            f"working tree is dirty ({len(lines)} change(s), e.g. {lines[0].strip()!r}); "
            "commit or stash, then rebuild"
        )

    vfile = build_path / "version.json"
    if not vfile.is_file():
        problems.append("dist/version.json is missing - dist/ was not produced by `npm run build`")
    else:
        try:
            info = json.loads(vfile.read_text(encoding="utf-8"))
        except Exception as exc:
            info = None
            problems.append(f"dist/version.json is unreadable: {exc}")
        if info is None:
            pass
        elif not isinstance(info, dict) or not info:
            problems.append("dist/version.json must be a non-empty JSON object")
        else:
            if info.get("sha") != head:
                problems.append(
                    f"dist/ was built from {str(info.get('sha'))[:9]}, but HEAD is {head[:9]}; run `npm run build`"
                )
            if info.get("dirty") is not False:
                problems.append("dist/ was not marked as built from a clean tree (dirty != false); rebuild after committing")

    index = build_path / "index.html"
    if not index.is_file():
        problems.append("dist/index.html is missing")
    else:
        raw = index.read_bytes()
        if raw[:2] in (b"\xff\xfe", b"\xfe\xff") or raw[:3] == b"\xef\xbb\xbf" or b"\x00" in raw[:64]:
            problems.append(
                "dist/index.html has a BOM or is not UTF-8 (UTF-16 from a Windows shell redirect or editor "
                "re-save?); never edit or re-encode dist/ by hand - rebuild"
            )
        else:
            try:
                html = raw.decode("utf-8")
            except UnicodeDecodeError as exc:
                problems.append(f"dist/index.html is not valid UTF-8 ({exc})")
                html = None
            if html is not None:
                urls = re.findall(r'(?:src|href)="([^"]+)"', html)
                # Only same-origin references matter: skip schemes (https:, data:, mailto:),
                # protocol-relative URLs and fragments. Everything else (/x, ./x, x) is local.
                local = [u for u in urls if not re.match(r"^([a-zA-Z][a-zA-Z0-9+.-]*:|//|#)", u)]
                for u in local:
                    if not u.startswith("/brain-viz/"):
                        problems.append(f"index.html references {u!r}, outside /brain-viz/")
                    elif not (build_path / u[len("/brain-viz/"):].split("?")[0].split("#")[0]).exists():
                        problems.append(f"index.html references {u}, which is not in dist/")
    return problems


def live_check(target_host: str, remote_folder: str, expected_sha: str) -> bool:
    url = f"https://{target_host}/{remote_folder}/version.json"
    try:
        r = requests.get(url, timeout=30, headers={"Cache-Control": "no-cache"})
        got = r.json().get("sha")
    except Exception as exc:
        print(f"  ! live check failed: {url}: {exc}")
        return False
    ok = got == expected_sha
    print(f"  {'OK' if ok else 'MISMATCH'}: {url} reports {str(got)[:9]} (expected {expected_sha[:9]})")
    return ok


def fetch_remote_sizes(target_folder, target_site="test"):
    """Ask the VPS for {rel_path: bytes} already on the deploy target."""
    base = CONTABO_BASE_URL.rstrip("/")
    url = f"{base}/api/deploy/{PROJECT_NAME}/sizes"
    headers = {}
    token = globals().get("DEPLOY_TOKEN")
    if token:
        headers["X-Deploy-Token"] = token
    params = {"target_site": target_site or "test"}
    if target_folder:
        params["target_folder"] = target_folder
    try:
        response = requests.get(url, params=params, headers=headers, timeout=60)
        if response.status_code == 200:
            files = response.json().get("files") or {}
            print(f"Remote size map: {len(files)} file(s)")
            return {str(k).replace("\\", "/"): int(v) for k, v in files.items()}
        print(f"  ! sizes HTTP {response.status_code}; uploading all files")
    except Exception as exc:
        print(f"  ! Could not fetch remote sizes ({exc}); uploading all files")
    return {}


def build_zip(build_path: Path, skip_sizes=None) -> bytes:
    """Zip the contents of build_path into an in-memory archive."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        for file in sorted(build_path.rglob("*")):
            if file.is_dir():
                continue
            rel = file.relative_to(build_path)
            parts = rel.parts
            if any(p in (".git", "node_modules", "__pycache__") for p in parts):
                continue
            rel_s = str(rel).replace("\\", "/")
            local_size = file.stat().st_size
            if rel_s not in ALWAYS_UPLOAD and (skip_sizes or {}).get(rel_s) == local_size:
                print(f"  = {rel} ({local_size} bytes, unchanged)")
                continue
            zf.write(file, rel_s)
            print(f"  + {rel}")
    return buf.getvalue()


def _print_partial_failures(data: dict) -> None:
    print(f"  ✓ {data.get('uploaded', 0)} files uploaded")
    if data.get("failed"):
        print("  Failures:")
        for f in data["failed"]:
            print(f"    ✗ {f['path']}: {f['error']}")


def deploy_bundle(build_path: Path) -> bool:
    """Zip the build and upload it as a single archive."""
    url = f"{CONTABO_BASE_URL}/api/deploy/{PROJECT_NAME}/zip"
    headers = {}
    if DEPLOY_TOKEN:
        headers["X-Deploy-Token"] = DEPLOY_TOKEN

    form_data = {"target_site": DEPLOY_TARGET}
    target_folder = TARGET_FOLDER.strip()
    if target_folder:
        form_data["target_folder"] = target_folder

    print("Building zip archive...")
    target_folder_for_sizes = globals().get("DEPLOY_FOLDER") or globals().get("TARGET_FOLDER") or PROJECT_NAME
    if "target_folder" in locals() and target_folder:
        target_folder_for_sizes = target_folder
    target_site_for_sizes = globals().get("DEPLOY_TARGET", "test")
    print("Checking remote file sizes...")
    skip_sizes = fetch_remote_sizes(target_folder_for_sizes, target_site_for_sizes)
    zip_bytes = build_zip(build_path, skip_sizes)
    print(f"Archive size: {len(zip_bytes) / 1024:.1f} KB\n")

    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as _zf:
        if not _zf.namelist():
            print("All files identical in size on the target; nothing to upload.")
            return True

    for attempt in range(1, DEPLOY_MAX_RETRIES + 1):
        if attempt > 1:
            wait = min(2 ** (attempt - 2), 8)
            print(f"Retry {attempt}/{DEPLOY_MAX_RETRIES} (waiting {wait}s)...")
            time.sleep(wait)

        print(f"Uploading to target '{DEPLOY_TARGET}' ...")
        try:
            response = requests.post(
                url,
                files={"archive": ("build.zip", zip_bytes, "application/zip")},
                data=form_data,
                headers=headers,
                timeout=DEPLOY_TIMEOUT,
            )
        except Exception as exc:
            print(f"  ✗ Upload exception: {exc}")
            if attempt == DEPLOY_MAX_RETRIES:
                return False
            continue

        if response.status_code == 403:
            print("  ✗ 403 Forbidden: invalid or missing DEPLOY_TOKEN.")
            print('    Set: export DEPLOY_TOKEN="<value from VPS DEPLOY_AUTH_TOKEN>"')
            return False

        if response.status_code == 200:
            data = response.json()
            if not data.get("failed"):
                _print_partial_failures(data)
                return True
            _print_partial_failures(data)
            if attempt < DEPLOY_MAX_RETRIES:
                print(f"  Partial upload — will retry ({len(data['failed'])} file(s) failed).")
                continue
            return False

        if response.status_code >= 500:
            print(f"  ✗ Server error {response.status_code}: {response.text[:400]}")
            if attempt < DEPLOY_MAX_RETRIES:
                continue
            return False

        print(f"  ✗ {response.status_code}: {response.text[:400]}")
        return False

    return False


def main():
    target_host = "go.1ink.us" if DEPLOY_TARGET == "go" else "test.1ink.us"
    remote_folder = TARGET_FOLDER or PROJECT_NAME
    print(
        f"\n=== Deploying '{PROJECT_NAME}' via Contabo -> {target_host}/{remote_folder} "
        f"(target={DEPLOY_TARGET}) ===\n"
    )

    build_path = Path(BUILD_DIR)
    if not build_path.exists() or not build_path.is_dir():
        print(f"ERROR: Build directory '{BUILD_DIR}/' does not exist.")
        print("Please run your build command first (e.g. `npm run build`).")
        sys.exit(1)

    try:
        health = requests.get(f"{CONTABO_BASE_URL}/api/deploy/health", timeout=10)
        if health.status_code == 200:
            data = health.json()
            status = data.get("status", "unknown")
            print(f"Contabo deploy service: {status}")
            if status != "ok":
                print("ERROR: Deploy service is not configured on the VPS.")
                sys.exit(1)
            if data.get("has_token") and not DEPLOY_TOKEN:
                print("ERROR: VPS requires DEPLOY_TOKEN but it is not set.")
                print('  export DEPLOY_TOKEN="<value from VPS DEPLOY_AUTH_TOKEN>"')
                sys.exit(1)
    except Exception as exc:
        print(f"Warning: Could not contact deploy health endpoint ({exc}); continuing anyway.")

    problems = preflight(build_path)
    if problems:
        print("ERROR: refusing to deploy:")
        for p in problems:
            print(f"  - {p}")
        sys.exit(2)
    print("Preflight OK: clean tree, dist/ built from HEAD, index.html is UTF-8 with /brain-viz/ assets.")

    print()
    success = deploy_bundle(build_path)
    if success and not (
        "--skip-live-check" in sys.argv or os.getenv("DEPLOY_SKIP_LIVE_CHECK") == "1"
    ):
        print("Verifying live version.json ...")
        success = live_check(target_host, remote_folder, _git("rev-parse", "HEAD"))

    print(f"\n=== {'Deployment complete' if success else 'Deployment finished with errors'} ===")
    sys.exit(0 if success else 1)


if __name__ == "__main__":
    main()
