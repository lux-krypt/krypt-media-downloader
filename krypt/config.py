"""Environment-based configuration for KRYPT MEDIA DOWNLOADER.

Every tunable limit lives here and is read from the environment,
with the documented defaults. Nothing is hardcoded elsewhere in
the app except these defaults — see .env.example and README.md.

Defaults are production-safe: no cross-origin access unless
CORS_ORIGINS names it, and the disk guard assumes a real host
disk (the sandbox's /tmp is only 512 MB, so local verification
runs with KRYPT_MIN_FREE_MB lowered — see README.md).
"""

from __future__ import annotations

import os


def _int(name: str, default: int) -> int:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    try:
        return int(raw)
    except ValueError:
        return default


def _str(name: str, default: str) -> str:
    raw = os.environ.get(name)
    if raw is None or raw.strip() == "":
        return default
    return raw.strip()


# Deployment environment: "development" relaxes CORS to include
# local origins (127.0.0.1:8000, localhost:8000). Anything else
# behaves as production.
KRYPT_ENV: str = _str("KRYPT_ENV", "production").lower()

# Comma-separated exact origins allowed to call the API
# cross-origin, e.g. "https://krypt-media-downloader.vercel.app".
# Empty = same-origin only (no cross-origin access at all).
CORS_ORIGINS: list[str] = [
    o.strip() for o in os.environ.get("CORS_ORIGINS", "").split(",")
    if o.strip()
]

# Download size cap (megabytes). Enforced with yt-dlp's
# max_filesize (aborts early) and a post-download size check.
KRYPT_MAX_DOWNLOAD_MB: int = _int("KRYPT_MAX_DOWNLOAD_MB", 400)
MAX_BYTES: int = KRYPT_MAX_DOWNLOAD_MB * 1024 * 1024

# Per-request timeouts (seconds).
KRYPT_EXTRACT_TIMEOUT_S: int = _int("KRYPT_EXTRACT_TIMEOUT_S", 30)
KRYPT_DOWNLOAD_TIMEOUT_S: int = _int("KRYPT_DOWNLOAD_TIMEOUT_S", 600)

# How many downloads (legacy endpoint + jobs) may run at once.
# Further attempts get 429 with Retry-After.
KRYPT_MAX_CONCURRENT_DOWNLOADS: int = _int("KRYPT_MAX_CONCURRENT_DOWNLOADS", 2)

# Rate limits, per IP per minute.
KRYPT_RATE_LIMIT_EXTRACT_PER_MIN: int = _int("KRYPT_RATE_LIMIT_EXTRACT_PER_MIN", 20)
KRYPT_RATE_LIMIT_DOWNLOAD_PER_MIN: int = _int("KRYPT_RATE_LIMIT_DOWNLOAD_PER_MIN", 5)
# Job-status polling is a cheap dict lookup, but it is still
# bounded so a tight loop cannot hammer the process. The frontend
# polls once a second (60/min) per active download.
KRYPT_RATE_LIMIT_JOB_STATUS_PER_MIN: int = _int(
    "KRYPT_RATE_LIMIT_JOB_STATUS_PER_MIN", 180)

# How many extractions may run at once (yt-dlp runs in threads;
# unbounded concurrent extraction would exhaust threads/CPU).
KRYPT_MAX_CONCURRENT_EXTRACTS: int = _int("KRYPT_MAX_CONCURRENT_EXTRACTS", 4)

# API-key authentication — REQUIRED, fail-closed.
# KRYPT_API_KEY is the shared secret the Vercel proxy sends as
# the X-KRYPT-Api-Key header on every protected request. The
# browser never sees it: the proxy holds it server-side (Vercel
# dashboard env vars) and the backend holds it in its own
# environment. Minimum 32 characters. The app refuses to start
# without it — require_api_key() is called at import time by
# krypt/app.py, so uvicorn exits before serving anything when
# the key is missing or too short. No open/dev bypass: local
# development sets a dev key in .env (generate one with the
# command below; never reuse a test or example value).
#   python -c "import secrets; print(secrets.token_urlsafe(32))"
KRYPT_API_KEY: str = os.environ.get("KRYPT_API_KEY", "").strip()
MIN_API_KEY_LENGTH: int = 32


def require_api_key() -> str:
    """Fail-closed startup check. Raises RuntimeError unless a
    key of at least MIN_API_KEY_LENGTH characters is configured.
    Called once at app import; never logs the key."""
    key = KRYPT_API_KEY
    if not key:
        raise RuntimeError(
            "KRYPT_API_KEY is not set. Generate one with: "
            'python -c "import secrets; print(secrets.token_urlsafe(32))" '
            "and set it in the backend environment (and in Vercel, "
            "for the proxy). The backend refuses to start without it."
        )
    if len(key) < MIN_API_KEY_LENGTH:
        raise RuntimeError(
            f"KRYPT_API_KEY is too short ({len(key)} characters; "
            f"minimum {MIN_API_KEY_LENGTH}). Generate a fresh one with: "
            'python -c "import secrets; print(secrets.token_urlsafe(32))"'
        )
    return key


# KRYPT_TRUSTED_PROXIES was removed 5 Dec 2026: X-Forwarded-For
# trust is now governed by API-key authentication instead (see
# krypt/app.py _client_ip) — a valid key is the only thing that
# makes the backend trust the header, because the key
# authenticates the proxy that set it. A stale setting in an
# old .env is ignored; this warning says so rather than failing
# silently.
if os.environ.get("KRYPT_TRUSTED_PROXIES", "").strip():
    import sys

    print(
        "krypt.config: KRYPT_TRUSTED_PROXIES is no longer used "
        "(removed 5 Dec 2026 — X-Forwarded-For trust is now "
        "governed by API-key authentication). The setting is ignored.",
        file=sys.stderr,
    )

# Temp-file lifetime (seconds). The janitor deletes registered
# temp dirs older than this, and purges expired jobs. Must stay
# safely above KRYPT_DOWNLOAD_TIMEOUT_S (600 s) or the janitor
# can sweep a temp dir mid-download — default 900 s.
KRYPT_TEMP_TTL_SECONDS: int = _int("KRYPT_TEMP_TTL_SECONDS", 900)
KRYPT_JOB_TTL_SECONDS: int = _int("KRYPT_JOB_TTL_SECONDS", 1800)

# Minimum free space (MB) on the temp filesystem before a
# download may start; below it the API answers 507.
KRYPT_MIN_FREE_MB: int = _int("KRYPT_MIN_FREE_MB", 1024)

# In-memory job store cap (oldest job evicted first).
MAX_JOBS: int = 100
