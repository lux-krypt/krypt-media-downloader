"""Through-proxy live verification for KRYPT MEDIA DOWNLOADER.

Starts the real backend (uvicorn, port 8002) and the real Vercel
proxy (uvicorn, port 8003) and drives them over HTTP with httpx.
Run manually (not part of pytest — it manages its own servers):

    .venv/bin/python tests/test_proxy_live.py

The client sends NO key to the proxy: the proxy injects its own
environment key. Exit 0 = every check passed.
"""

import os
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import httpx  # noqa: E402

from conftest import TEST_API_KEY  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
BACKEND_PORT = 8002
PROXY_PORT = 8003
YOUTUBE_URL = "https://www.youtube.com/watch?v=jNQXAC9IVRw"

PASSED = []
FAILED = []


def check(label, condition, detail=""):
    (PASSED if condition else FAILED).append(label)
    print(f"  [{'PASS' if condition else 'FAIL'}] {label}"
          + (f" — {detail}" if detail and not condition else ""))


def _wait_ready(url, timeout=30, any_status=False):
    """Wait until the server answers. any_status=True accepts
    any HTTP response (used for misconfigured proxies whose
    /api/health legitimately answers 502)."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            # trust_env=False: the sandbox sets HTTP(S)_PROXY and
            # a NO_PROXY list httpx cannot parse; these clients
            # only ever talk to 127.0.0.1 anyway.
            with httpx.Client(trust_env=False) as probe:
                r = probe.get(url, timeout=2)
            if any_status or r.status_code == 200:
                return True
        except httpx.RequestError:
            pass
        time.sleep(0.5)
    return False


def _start_uvicorn(module_app, port, env_extra):
    env = dict(os.environ)
    for key, value in env_extra.items():
        # A None value REMOVES the variable (needed to start a
        # proxy genuinely without KRYPT_API_KEY: conftest sets
        # one in this process's environment).
        if value is None:
            env.pop(key, None)
        else:
            env[key] = value
    proc = subprocess.Popen(
        [sys.executable, "-m", "uvicorn", module_app,
         "--host", "127.0.0.1", "--port", str(port)],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        env=env, cwd=ROOT)
    return proc


def main():
    backend_env = {
        "KRYPT_API_KEY": TEST_API_KEY,
        "KRYPT_MIN_FREE_MB": "100",
    }
    proxy_env = {
        "KRYPT_BACKEND_URL": f"http://127.0.0.1:{BACKEND_PORT}",
        "KRYPT_API_KEY": TEST_API_KEY,
    }
    servers = []
    try:
        backend = _start_uvicorn("krypt.app:app", BACKEND_PORT, backend_env)
        servers.append(backend)
        proxy = _start_uvicorn("api.proxy:app", PROXY_PORT, proxy_env)
        servers.append(proxy)
        assert _wait_ready(
            f"http://127.0.0.1:{BACKEND_PORT}/api/health"), "backend up"
        assert _wait_ready(
            f"http://127.0.0.1:{PROXY_PORT}/api/health"), "proxy up"
        print("servers up: backend :8002, proxy :8003")

        client = httpx.Client(timeout=120, trust_env=False)
        proxy_base = f"http://127.0.0.1:{PROXY_PORT}"
        backend_base = f"http://127.0.0.1:{BACKEND_PORT}"

        # -- Backend direct: 401 without a key, 200 with one -------
        r = client.get(f"{backend_base}/api/platforms")
        check("backend direct without key -> 401", r.status_code == 401,
              f"got {r.status_code}")
        r = client.get(f"{backend_base}/api/platforms",
                       headers={"X-KRYPT-Api-Key": TEST_API_KEY})
        check("backend direct with key -> 200", r.status_code == 200,
              f"got {r.status_code}")

        # -- Through the proxy, client sends NO key -----------------
        r = client.get(f"{proxy_base}/api/platforms")
        check("proxy /api/platforms (no client key) -> 200",
              r.status_code == 200, f"got {r.status_code}: {r.text[:120]}")
        if r.status_code == 200:
            check("proxy platforms lists 10",
                  len(r.json().get("platforms", [])) == 10)
        check("proxy response carries no key",
              TEST_API_KEY not in r.text
              and TEST_API_KEY not in str(r.headers))

        # A client-supplied WRONG key must not break the proxy:
        # the proxy drops it and uses its own environment key.
        r = client.get(f"{proxy_base}/api/platforms",
                       headers={"X-KRYPT-Api-Key": "wrong-key"})
        check("proxy ignores client-supplied wrong key -> 200",
              r.status_code == 200, f"got {r.status_code}")

        # Health through the proxy, no key anywhere.
        r = client.get(f"{proxy_base}/api/health")
        check("proxy /api/health -> 200 (open)",
              r.status_code == 200, f"got {r.status_code}")
        if r.status_code == 200:
            check("proxy health reports authEnabled",
                  r.json().get("authEnabled") is True)

        # Rewrite path forms: the Vercel rewrite passes the path
        # as ?path=<remainder>; the proxy must resolve it.
        r = client.get(f"{proxy_base}/api/proxy",
                       params={"path": "platforms"})
        check("proxy ?path=platforms rewrite form -> 200",
              r.status_code == 200, f"got {r.status_code}")
        r = client.get(f"{proxy_base}/api/proxy",
                       params={"__krypt_path": "/api/platforms"})
        check("proxy ?__krypt_path= rewrite form -> 200",
              r.status_code == 200, f"got {r.status_code}")

        # Non-whitelisted paths and methods -> 404, never proxied.
        for label, method, url in [
            ("GET /api/admin", "GET", f"{proxy_base}/api/admin"),
            ("GET /api/jobs (no id)", "GET", f"{proxy_base}/api/jobs"),
            ("POST /api/platforms", "POST", f"{proxy_base}/api/platforms"),
            ("GET /api/proxy (no path param)", "GET",
             f"{proxy_base}/api/proxy"),
        ]:
            r = client.request(method, url)
            check(f"proxy {label} -> 404", r.status_code == 404,
                  f"got {r.status_code}")

        # Oversized body through the proxy -> 413.
        big = b'{"url": "' + b"x" * 70000 + b'"}'
        r = client.post(f"{proxy_base}/api/extract", content=big,
                        headers={"Content-Type": "application/json"})
        check("proxy oversized body -> 413", r.status_code == 413,
              f"got {r.status_code}")

        # -- Live extract + job flow THROUGH the proxy --------------
        r = client.post(f"{proxy_base}/api/extract",
                        json={"url": YOUTUBE_URL})
        check("proxy extract YouTube -> 200", r.status_code == 200,
              f"got {r.status_code}: {r.text[:200]}")
        if r.status_code == 200:
            check("proxy extract returns formats",
                  bool(r.json()["items"][0]["formats"]))

        r = client.post(f"{proxy_base}/api/jobs",
                        json={"url": YOUTUBE_URL, "formatId": "best",
                              "title": "Me at the zoo"})
        check("proxy job create -> 202", r.status_code == 202,
              f"got {r.status_code}: {r.text[:200]}")
        job_done = False
        if r.status_code == 202:
            job_id = r.json()["jobId"]
            deadline = time.time() + 420
            while time.time() < deadline:
                s = client.get(f"{proxy_base}/api/jobs/{job_id}")
                if s.status_code != 200:
                    break
                status = s.json()["status"]
                if status in ("done", "error"):
                    break
                time.sleep(5)
            job_done = status == "done"
            check("proxy job reaches done", job_done,
                  f"ended {status}: {s.json()}")
            if job_done:
                d = client.get(f"{proxy_base}/api/jobs/{job_id}/download")
                check("proxy job download -> 200 valid MP4",
                      d.status_code == 200 and len(d.content) > 10_000
                      and d.content[4:8] == b"ftyp",
                      f"got {d.status_code}, {len(d.content)} bytes")
                check("proxy job download carries no key",
                      TEST_API_KEY not in d.text[:1000]
                      and TEST_API_KEY not in str(d.headers))
                time.sleep(1)
                gone = client.get(f"{proxy_base}/api/jobs/{job_id}")
                check("proxy job 404 after serving",
                      gone.status_code == 404, f"got {gone.status_code}")

        # -- Misconfiguration: proxy must fail loudly, never open ---
        bad_key = _start_uvicorn(
            "api.proxy:app", 8004,
            {"KRYPT_BACKEND_URL": f"http://127.0.0.1:{BACKEND_PORT}",
             "KRYPT_API_KEY": None})
        servers.append(bad_key)
        assert _wait_ready("http://127.0.0.1:8004/api/health",
                           timeout=15, any_status=True), "no-key proxy up"
        r = client.get("http://127.0.0.1:8004/api/platforms")
        check("proxy without KRYPT_API_KEY -> 502 (not open)",
              r.status_code == 502, f"got {r.status_code}")
        r = client.get("http://127.0.0.1:8004/api/health")
        check("proxy without key still serves health -> 200",
              r.status_code == 200, f"got {r.status_code}")

        no_url = _start_uvicorn(
            "api.proxy:app", 8005, {"KRYPT_API_KEY": TEST_API_KEY})
        servers.append(no_url)
        assert _wait_ready("http://127.0.0.1:8005/api/health",
                           timeout=15, any_status=True), "no-url proxy up"
        r = client.get("http://127.0.0.1:8005/api/platforms")
        check("proxy without KRYPT_BACKEND_URL -> 502 (not open)",
              r.status_code == 502, f"got {r.status_code}")

        wrong_key = _start_uvicorn(
            "api.proxy:app", 8006,
            {"KRYPT_BACKEND_URL": f"http://127.0.0.1:{BACKEND_PORT}",
             "KRYPT_API_KEY": "a-different-key-0123456789abcdef0123"})
        servers.append(wrong_key)
        assert _wait_ready("http://127.0.0.1:8006/api/health",
                           timeout=15, any_status=True), "wrong-key proxy up"
        r = client.get("http://127.0.0.1:8006/api/platforms")
        check("proxy with mismatched key -> backend 401 forwarded",
              r.status_code == 401, f"got {r.status_code}")

        http_url = _start_uvicorn(
            "api.proxy:app", 8007,
            {"KRYPT_BACKEND_URL": "http://api.example.com",
             "KRYPT_API_KEY": TEST_API_KEY})
        servers.append(http_url)
        assert _wait_ready("http://127.0.0.1:8007/api/health",
                           timeout=15, any_status=True), "http-url proxy up"
        r = client.get("http://127.0.0.1:8007/api/platforms")
        check("proxy refuses non-localhost http backend -> 502",
              r.status_code == 502, f"got {r.status_code}")

        # No temp dirs left behind.
        import tempfile

        leftovers = list(Path(tempfile.gettempdir()).glob("krypt-dl-*"))
        check("no krypt-dl-* temp dirs remain", not leftovers,
              f"left: {leftovers}")

    finally:
        for proc in servers:
            proc.terminate()
        for proc in servers:
            try:
                proc.wait(timeout=10)
            except subprocess.TimeoutExpired:
                proc.kill()
        print(f"\n{len(PASSED)} passed, {len(FAILED)} failed")
        if FAILED:
            print("FAILED:", FAILED)
    return 1 if FAILED else 0


if __name__ == "__main__":
    raise SystemExit(main())
