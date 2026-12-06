# KRYPT MEDIA DOWNLOADER — Project Handover

**Date:** 5 December 2026
**Version:** 1.0.0 (`krypt/__init__.py`)
**Status:** Feature-complete and verified in this workspace. **Not deployed, not pushed to GitHub.** The requirements blocker is fixed and API-key authentication plus the Vercel proxy are implemented and verified (see §8, §10). Docker build and real Vercel deploy remain unverified — see [Pre-hosting checklist](#pre-hosting-checklist) before deploying anything.

> Source of truth for this document is the workspace at `~/workspace/krypt-wa-pic-downloader/` as inspected on 5 Dec 2026. Nothing in this document is invented: where something could not be verified in this sandbox it says so explicitly.

---

## 1. Project overview and architecture

**What it is.** KRYPT MEDIA DOWNLOADER is an all-in-one social media image/video downloader. A user pastes a media link, the server extracts real metadata (platform, title, thumbnail, media type, quality/format options) with yt-dlp, the user picks a quality, and the server downloads it and streams the file back. No fake results: when a platform refuses (private, login-gated, removed, DRM-protected, IP-blocked), the API returns an honest error.

**Design.** Minimal black-and-white glassmorphism: wordmark-only header, headline "Download Anything. Simply.", one URL input with Paste and Download buttons, a result card (preview, title, quality options, download action), a compact platform row with honest status dots, and a minimal footer (Privacy / Terms). No dashboards, no feature cards, no statistics.

**Architecture — split deployment.**

```
Browser ──HTTPS──> Vercel (static frontend, public/ only)
                          │
                          │ same-origin /api/* → rewrite /api/:path*
                          │ to the proxy function (api/proxy.py)
                          ▼
                   Vercel proxy function (raw ASGI + httpx only)
                          │ injects X-KRYPT-Api-Key server-side
                          │ (Vercel dashboard env vars)
                          ▼
                   Docker host (FastAPI backend, this repo)
                          │
                          ├─ yt-dlp (extraction + download, Python library)
                          ├─ yt-dlp-ejs (pure-Python JS challenge solver)
                          └─ FFmpeg (system, via apt; merging + MP3)
```

- **Frontend:** static files in `public/`, deployed on Vercel, plus one serverless function: the proxy (`api/proxy.py`). The browser calls `/api` same-origin; `vercel.json` rewrites `/api/:path*` to `/api/proxy` (the named parameter passes through as `?path=...`). `KRYPT_API_BASE_URL` is only a development override pointing at a LOCAL PROXY — never at the backend directly, and never carrying a key. Empty value = same-origin.
- **Proxy:** `api/proxy.py` — a raw ASGI app (httpx only, `api/requirements.txt`). It forwards a whitelist of (method, path) pairs to the Docker backend, injects the API key from its own server-side environment, forwards the client IP in `X-Forwarded-For`, streams responses (including file downloads), caps bodies at 64 KiB, and answers 502 rather than proxying unauthenticated requests when its backend URL or key is unset. It holds no state.
- **Backend:** this same repository as a FastAPI app in a Docker container (`python:3.12-slim` + apt FFmpeg, non-root user, HEALTHCHECK). It also serves the frontend from `public/` for local development and same-origin deployments. It requires a valid API key on every non-health endpoint and refuses to start without one (fail-closed).
- **Why the full backend is not on Vercel serverless:** the earlier `api/index.py` serverless entry was removed. Measured 5 Dec 2026, the full backend bundle is **200.7 MB uncompressed / 79.0 MB compressed** (imageio-ffmpeg's static ffmpeg binary alone is 164.8 MB); Vercel's Python bundle limit is 500 MB uncompressed, so size fits — but Vercel's Python runtime ships no ffmpeg, so there would be no merging and no MP3; functions default to 300 s (Hobby max 300 s, Pro max 800 s) while downloads run up to 600 s; `/tmp` is 512 MB. The tiny proxy (one file + httpx) is the only server-side code on Vercel. Downloads are worker-only by design (see `Dockerfile`).
- **No Node.js anywhere.** Extraction is Python + yt-dlp + FFmpeg. The only Node-related line in the project is the `node_modules/` entry in `.dockerignore` (an exclusion, not a dependency). yt-dlp-ejs is pure Python — its `.py` files contain no `subprocess`/Node references; its two `.js` files are solver data executed by yt-dlp's pure-Python JS interpreter.
- **No third-party downloader APIs, no platform APIs, no Telegram bot.** The extraction engine is yt-dlp's own extractors, following the user's Termux `download_video()` reference: four format fallbacks tried in order (`bestvideo[ext=mp4]+bestaudio[ext=m4a]/best[ext=mp4]/best`, `best[ext=mp4]/best`, `bestvideo+bestaudio/best`, `best`), merged to MP4, output to a temp directory, newest file returned. Implemented with yt-dlp's Python library rather than the CLI (same engine, same format strings) — this keeps the TLS fix (`no-certifi`, verification stays on) and avoids subprocess path issues.

**Key design decisions (do not reverse without understanding them).**

- The API is **authenticated with a server-side API key**. Every non-health endpoint requires `X-KRYPT-Api-Key` (constant-time compare); the backend refuses to start without `KRYPT_API_KEY` (fail-closed, minimum 32 characters) and the Vercel proxy answers 502 rather than proxying unauthenticated requests when its key or backend URL is unset. The browser never holds or sends the key — the proxy injects it server-side. Health endpoints stay open (metadata only). See [Security](#8-security-requirements).
- **CORS is a browser convenience, not a security boundary.** It only controls whether a web page on another origin may read API responses in the browser. It cannot stop direct calls (`curl`, scripts, other servers). The key is the access control.
- **State is in-memory and per-instance** (rate-limit buckets, job store). A restart loses queued jobs; a second replica doubles the effective limits. The tested shape is one replica.
- **Downloads are synchronous or job-based, never stored.** Every download goes to a `krypt-dl-*` temp dir and is deleted after serving, on failure, or on expiry (janitor backstop). Nothing is kept on disk.

---

## 2. Project folder structure

```
krypt-wa-pic-downloader/
├── HANDOVER.md                  This document.
├── README.md                    Project readme: run instructions, API table,
│                                platform table, Hosting guide, Security,
│                                troubleshooting, Design.
├── Dockerfile                   Backend image: python:3.12-slim, apt ffmpeg,
│                                non-root krypt user, HEALTHCHECK.
├── docker-compose.yml           One-command backend deploy (docker compose up).
├── .dockerignore                Excludes .venv, __pycache__, .git, .next,
│                                node_modules, tests/, .env from the image.
├── .env.example                 Every environment variable, documented.
├── .gitignore                   .env, .env.local, .vercel, node_modules,
│                                .next, auth_info_baileys/, .DS_Store.
│                                NOTE: this directory is NOT a git repo
│                                (no .git). See §13.
├── vercel.json                  Static deploy + proxy function:
│                                outputDirectory public, buildCommand
│                                "python3 scripts/build-config.py",
│                                security headers, cleanUrls,
│                                framework null (Other), rewrite
│                                /api/:path* → /api/proxy, functions
│                                api/proxy.py maxDuration 300.
├── requirements.txt             Python dependencies (see §3).
├── api/                         Vercel proxy function (server-side only).
│   ├── proxy.py                 Raw ASGI proxy: whitelist, key injection,
│   │                            X-Forwarded-For, streaming, 64 KiB body
│   │                            cap, fail-loud 502s. Imports httpx only.
│   └── requirements.txt         Proxy dependencies: httpx==0.29.0 only.
├── krypt/                       Backend package (version 1.0.0).
│   ├── __init__.py              Package version.
│   ├── app.py                   FastAPI app: all /api/* routes, API-key
│   │                            auth (fail-closed startup), CORS,
│   │                            body-size limit, rate limiting, download
│   │                            slots, janitor thread, static frontend.
│   ├── config.py                ALL env-based settings + defaults. No
│   │                            hardcoded limits elsewhere (except
│   │                            MAX_JOBS=100, a constant in this file).
│                                KRYPT_API_KEY lives here (required).
│   ├── platforms.py             Platform registry (10 platforms), URL
│   │                            detection, Vimeo player-embed rewrite.
│   ├── extractor.py             yt-dlp as a library: metadata, format
│   │                            curation, normalisation to structured JSON,
│   │                            friendly error mapping, ffmpeg detection.
│   ├── downloader.py            Downloads via the Termux fallback chain;
│   │                            try/finally temp cleanup; size checks;
│   │                            progress hook for jobs.
│   ├── tempstore.py             Central temp-dir registry + janitor purge.
│   └── jobs.py                  In-memory background-job store (uuid4 ids,
│                                100-job cap, TTL expiry, one-time serving).
├── public/                      Static frontend (deployed to Vercel as-is).
│   ├── index.html               Wordmark header, hero, URL form, result
│   │                            area, compact platform row, minimal footer.
│   ├── privacy.html             Privacy page.
│   ├── terms.html               Terms page.
│   └── assets/
│       ├── css/style.css        Black-and-white glassmorphism.
│       └── js/
│           ├── config.js        GENERATED by scripts/build-config.py.
│           │                    window.KRYPT_CONFIG = { apiBaseUrl: "" }
│           │                    ("" = same-origin /api, i.e. the Vercel
│           │                    proxy). KRYPT_API_BASE_URL is a dev
│           │                    override pointing at a LOCAL PROXY only.
│           │                    Do not edit by hand for deployments.
│           └── app.js           Extract → result card → job flow
│                                (create → poll 1/s → download URL),
│                                mixed-content guard, platform row,
│                                localStorage/?api= proxy override.
│                                Sends no key (the proxy injects it).
├── scripts/
│   └── build-config.py          Writes config.js from KRYPT_API_BASE_URL
│                                (Vercel build step). Validates http(s) URL.
└── tests/
    ├── conftest.py              Test API key (fake, test-only) set before
    │                            any krypt import; AUTH_HEADERS.
    ├── test_unit.py             43 unit tests, no network.
    ├── test_auth.py             12 auth tests, no network (401 matrix,
    │                            fail-closed startup, rate-limit/XFF).
    ├── test_proxy_live.py       28 through-proxy live checks (run manually:
    │                            .venv/bin/python tests/test_proxy_live.py).
    │                            Starts real backend + proxy on localhost.
    └── test_live.py             11 live tests (opt-in: RUN_LIVE_TESTS=1).
                                Downloads real media; takes minutes.
```

Deleted on purpose during the hosting preparation: `api/index.py` (Vercel Python serverless entry for the FULL backend) and the old `/api` rewrite in `vercel.json`. The old WhatsApp profile-picture lookup (OmegaTech) was removed completely in an earlier transformation. The `api/` directory now holds only the proxy (`proxy.py` + `requirements.txt`) — it is not the backend.

---

## 3. Technologies and dependencies

| Technology | Version verified 5 Dec 2026 | Role |
|---|---|---|
| Python | 3.12.3 | Backend runtime |
| FastAPI | **0.115.6** (installed, works) | Web framework |
| Uvicorn | 0.55.0 | ASGI server |
| yt-dlp | **2026.11.23** (latest on PyPI at check time) | Extraction + download engine |
| yt-dlp-ejs | **0.8.0** (latest available) | Pure-Python JS challenge solver for yt-dlp (YouTube signature deciphering). No Node, no subprocess. |
| curl-cffi | 0.17.0 | Browser impersonation for yt-dlp (Dailymotion extractor needs it). Not imported by `krypt/` directly — yt-dlp uses it when installed. |
| imageio-ffmpeg | 0.8.2 (bundles ffmpeg binary v9.0.2, 164.8 MB) | **Fallback only.** Used only when no system ffmpeg is found. |
| httpx | 0.29.0 | Imported by `api/proxy.py` (the Vercel proxy) and by FastAPI's TestClient in tests. Pinned to `==0.29.0` in `api/requirements.txt` (the proxy's only dependency). |
| pytest | 9.2.0 | Test runner |
| FFmpeg (system) | **8.1.2** | Preferred by the app (`shutil.which("ffmpeg")` first, imageio fallback second). Installed via apt in Docker. |
| Docker base image | `python:3.12-slim` | Backend container |
| Vercel | static hosting only | Frontend hosting (no functions) |

### `requirements.txt` — fixed 5 Dec 2026 (was blocking)

The file previously did **not** install cleanly from scratch: `yt-dlp-ejs>=2024.1.1` is unsatisfiable (PyPI versions only go `0.1.0` … `0.8.0`; pip reported `ERROR: Could not find a version that satisfies the requirement yt-dlp-ejs>=2024.1.1`), so a fresh Docker build failed at `pip install`. The spec was evidently copied from yt-dlp's CalVer line. **Fixed:** the line is now `yt-dlp-ejs==0.8.0`. `fastapi` is now pinned to `fastapi==0.115.6` — the version the full test suite passes against. (FastAPI 0.165.1, which `fastapi>=0.115` resolved to, was observed broken on 4 Dec 2026 but re-tested working in a clean venv on 5 Dec 2026; the suite was never re-run against it, so the pin stays conservative.)

Verified 5 Dec 2026 with a clean install from scratch (`python3 -m venv /tmp/krypt-clean-venv && /tmp/krypt-clean-venv/bin/pip install -r requirements.txt` → exit 0). Resolved versions: fastapi 0.115.6, uvicorn 0.55.0, yt-dlp 2026.11.23, yt-dlp-ejs 0.8.0, curl-cffi 0.17.0, imageio-ffmpeg 0.8.2, httpx 0.29.0, pytest 9.2.0. The app started from that venv and answered `/api/health` and `/api/health/ready` with HTTP 200 (see §10).

Actual `requirements.txt` (verified 5 Dec 2026):

```
# KRYPT MEDIA DOWNLOADER — Python backend dependencies
# Pinned to 0.115.6: the full test suite passes against it. 0.165.1
# was recorded as broken on 4 Dec 2026 (telemetry crash on every
# request) but later re-tested working in a clean venv; the suite
# was never re-run against it, so the pin stays conservative.
fastapi==0.115.6
uvicorn[standard]>=0.30
yt-dlp>=2024.1.1
yt-dlp-ejs==0.8.0
curl-cffi>=0.10
imageio-ffmpeg>=0.5.1
httpx>=0.27
pytest>=8.0
```


---

## 4. Environment variables

Every variable is optional except `KRYPT_API_KEY` (required — the backend refuses to start without it). All backend limits live in `krypt/config.py` (read once at import); the frontend build variable is read by `scripts/build-config.py`; the proxy reads its two variables per request from its own server-side environment. Invalid integer values fall back to the default. Full documentation is in `.env.example`.

| Variable | Default | What it controls |
|---|---|---|
| `KRYPT_API_KEY` | *(none — required)* | **Server-side only, secret.** The shared key the Vercel proxy sends as `X-KRYPT-Api-Key`. Minimum 32 chars; generate with `python -c "import secrets; print(secrets.token_urlsafe(32))"`. Same value in the backend env and in Vercel. Never in frontend JS. |
| `KRYPT_BACKEND_URL` | *(none)* | **Server-side only (Vercel proxy).** Public HTTPS URL of the Docker backend, e.g. `https://api.example.com`. `http:` refused unless localhost. Read by `api/proxy.py` only — not used by the backend image. |
| `KRYPT_API_BASE_URL` | `""` (same-origin) | **Frontend build (Vercel), public, dev override only.** URL of a LOCAL PROXY baked into `public/assets/js/config.js` at build time. Empty = same-origin (the Vercel proxy). Never the backend directly — the browser holds no key. |
| `KRYPT_ENV` | `production` | `development` also allows `http://127.0.0.1:8000` and `http://localhost:8000` through CORS. Anything else behaves as production. |
| `CORS_ORIGINS` | `""` (same-origin only) | Comma-separated **exact** origins allowed to call the API cross-origin, e.g. `https://krypt-media-downloader.vercel.app`. No wildcards. |
| `KRYPT_MAX_DOWNLOAD_MB` | `400` | Maximum download size in MB. Enforced by yt-dlp `max_filesize` (aborts early) and a post-download size check. |
| `KRYPT_EXTRACT_TIMEOUT_S` | `30` | Extraction timeout in seconds (queue + work, via the extract semaphore). |
| `KRYPT_DOWNLOAD_TIMEOUT_S` | `600` | Download timeout in seconds (sync endpoint and jobs). |
| `KRYPT_MAX_CONCURRENT_DOWNLOADS` | `2` | Simultaneous downloads across the sync endpoint and jobs (one shared counter). Further attempts get HTTP 429 + `Retry-After: 30`. |
| `KRYPT_MAX_CONCURRENT_EXTRACTS` | `4` | Simultaneous extractions (async semaphore). |
| `KRYPT_RATE_LIMIT_EXTRACT_PER_MIN` | `20` | Extract requests per IP per minute (429 + `Retry-After: 60`). |
| `KRYPT_RATE_LIMIT_DOWNLOAD_PER_MIN` | `5` | Download + job-creation requests per IP per minute. |
| `KRYPT_RATE_LIMIT_JOB_STATUS_PER_MIN` | `180` | Job-status polls per IP per minute (the frontend polls once per second). |
| `KRYPT_TEMP_TTL_SECONDS` | `900` | Temp-dir lifetime in seconds. The janitor deletes registered temp dirs older than this. **Must stay safely above `KRYPT_DOWNLOAD_TIMEOUT_S` (600 s) — never set it to 600 s or below** (see §8). |
| `KRYPT_JOB_TTL_SECONDS` | `1800` | Job lifetime in seconds. Expired jobs (and their files) are purged; working jobs are never purged. Must exceed the download timeout plus the time a user needs to fetch the finished file. |
| `KRYPT_MIN_FREE_MB` | `1024` | Minimum free space (MB) on the temp filesystem before a download may start; below it the API answers HTTP 507 and `/api/health/ready` reports 503 (`diskSpace`). |

Constants that are **not** environment variables (in `krypt/config.py`): `MAX_JOBS = 100` (in-memory job-store cap, oldest evicted first); `MAX_BODY_BYTES = 64 * 1024` (in `krypt/app.py` — POST `/api/*` bodies over 64 KiB get 413); `MAX_URL_CHARS = 2048`, `MAX_TITLE_CHARS = 120` (in `krypt/app.py`); `MIN_API_KEY_LENGTH = 32` (in `krypt/config.py`).

**Removed 5 Dec 2026:** `KRYPT_TRUSTED_PROXIES` no longer exists. `X-Forwarded-For` trust is now governed by API-key authentication (a valid key is the only thing that makes the backend trust the header). A stale setting in an old `.env` is ignored (the backend prints a warning at startup).

**Consistency note:** `docker-compose.yml` lists all 14 backend variables in its `environment:` block with the same defaults as `krypt/config.py` (`KRYPT_API_KEY` replaces the removed `KRYPT_TRUSTED_PROXIES`, keeping the count at 14; the key entry uses `${KRYPT_API_KEY:?KRYPT_API_KEY is required}` so compose fails fast when it is missing). `KRYPT_BACKEND_URL` is proxy-only and is NOT in compose — it lives in Vercel dashboard env vars. The variables also still reach the container through the optional `.env` file (`env_file`); if a variable is set in both places, the explicit `environment:` value wins.

---

## 5. Vercel frontend hosting instructions

Exact steps (verified locally: `vercel.json` is valid JSON, `build-config.py` was run against a test output path, and the proxy was verified with uvicorn against a live backend — see §10 — but the real Vercel deploy itself cannot be run from this sandbox):

1. Create the Vercel project from this repository. Framework: **Other / static**. Root directory: the repository root.
2. `vercel.json` already configures the deployment — do not add settings:
   - `outputDirectory`: `public`
   - `buildCommand`: `python3 scripts/build-config.py`
   - `cleanUrls`: `true`
   - `framework`: `null` (explicitly "Other" — this stops Vercel detecting a FastAPI preset from the root `requirements.txt`, which contains `fastapi`, and swallowing the file-based proxy function; per the Python runtime docs a framework preset takes precedence over `/api` file-based functions)
   - `rewrites`: `/api/:path*` → `/api/proxy` (the named parameter passes through in the query string as `?path=...`, which the proxy reads; see `api/proxy.py`)
   - `functions`: `api/proxy.py` with `maxDuration: 300` (the Hobby maximum; Pro can raise it to 800) and `excludeFiles: "{tests/**,krypt/**,public/**,scripts/**}"` (the function needs only `api/proxy.py` + httpx)
   - Security headers on all paths: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=()`.
3. Set these **server-side** environment variables in the Vercel dashboard (Project Settings → Environment Variables; never `NEXT_PUBLIC_*`, never in frontend JS), for Production (and Preview if previews should work against the same backend):
   - **`KRYPT_API_KEY`** — the same key as the backend (generate it first: `python -c "import secrets; print(secrets.token_urlsafe(32))"`).
   - **`KRYPT_BACKEND_URL`** — the backend's public **HTTPS** URL, e.g. `https://api.example.com`. The proxy refuses a non-localhost `http:` URL.
   - `KRYPT_API_BASE_URL` is **not** set for production: the frontend calls `/api` same-origin (the proxy). It is only a development override pointing at a LOCAL PROXY.
4. Deploy. Verify on first deploy (do all of these before announcing the site):
   - `curl https://<domain>/api/health` → 200 with `"authEnabled": true`.
   - `curl https://<domain>/api/platforms` → 200, 10 platforms (proves the proxy injects the key).
   - `curl https://api.example.com/api/platforms` (direct backend, no key) → 401.
   - Paste a YouTube link in the page → extract works → download a quality → the file arrives.
   - Download via the job flow end to end (create → poll → file) and confirm no temp dirs remain on the backend host.
   - If `/api/download?url=...` answers 400 `URL_REQUIRED` through the proxy while the same call works against the backend directly, the rewrite dropped the original query string — the proxy cannot recover it; fix the rewrite first (see `api/proxy.py`).

**Vercel limits that bite this deployment** (official docs, fetched 5 Dec 2026 — Python runtime, Functions limits, vercel.json reference; plan-dependent, re-check at deploy time):

| Limit | Value | Consequence here |
|---|---|---|
| `maxDuration` | 300 s default and max on Hobby; 300 s default, 800 s max on Pro/Enterprise (1800 s extended beta) | Bounds the whole proxy invocation **including streamed responses**. A file download streaming longer than `maxDuration` is cut off with 504 `FUNCTION_INVOCATION_TIMEOUT`. On Hobby, large/slow downloads through the proxy can fail even though the backend would have finished them. Job creation and polling are short calls and are unaffected. |
| Response body | 4.5 MB for non-streamed responses; **streamed responses exempt** | The proxy streams file downloads, so the cap does not apply to them. A buffered response over 4.5 MB fails with `FUNCTION_RESPONSE_PAYLOAD_TOO_LARGE`. |
| Request body | 4.5 MB (20 MiB in public beta with Fluid + Performance memory + `VERCEL_SUPPORT_LARGE_REQUEST_BODY=1`) | The API only takes tiny JSON (the proxy itself caps bodies at 64 KiB), so this never binds. |
| Bundle size | 500 MB uncompressed (Python) | The proxy is one file + httpx (~1 MB). The full backend (~200 MB) would fit on size but has no ffmpeg and no persistent state — it stays on Docker. |
| Framework preset | A detected preset takes precedence over `/api` file-based functions | Mitigated with `"framework": null` in `vercel.json`. If the first deploy still fails on preset detection (root `requirements.txt` contains `fastapi`), read the build error before changing anything — the candidate fallback is a root entrypoint re-exporting the proxy ASGI app (`from api.proxy import app`), which is **untested** and must be verified on deploy, not assumed. |

Local override (no rebuild needed): in the browser console set `localStorage.krypt_api_base = "http://127.0.0.1:8001"` (a LOCAL PROXY), or open the page with `?api=http://127.0.0.1:8001`. Resolution order in `app.js`: `config.js` → `localStorage` override → `?api=` query parameter. Never point these at the backend directly — the browser holds no key, so direct backend calls answer 401.

---

## 6. Docker backend hosting instructions

Exact steps (Dockerfile and compose file verified by inspection + YAML parse only — **the image build was not run here: no Docker exists in this sandbox**; see §12):

```bash
python -c "import secrets; print(secrets.token_urlsafe(32))"  # generate the key
cp .env.example .env        # edit: paste the key as KRYPT_API_KEY; set
                            # CORS_ORIGINS to the exact Vercel domain,
                            # e.g. https://krypt-media-downloader.vercel.app
docker compose up --build -d   # compose refuses to start without KRYPT_API_KEY
curl http://127.0.0.1:8000/api/health/ready   # expect {"ready": true, ...}
curl http://127.0.0.1:8000/api/platforms      # expect 401 (no key)
curl -H "X-KRYPT-Api-Key: <key>" http://127.0.0.1:8000/api/platforms  # expect 200
```

Or without compose:

```bash
docker build -t krypt-media .
docker run -p 8000:8000 --env-file .env krypt-media
```

A container started without `KRYPT_API_KEY` (or with a key shorter than 32 characters) exits immediately — the app refuses to start without a key. Check `docker logs <container>` for the exact error. `KRYPT_API_KEY` is never baked into the image: it comes from the runtime environment (`.env` is docker-ignored).

**What the image is (`Dockerfile`, verified line by line).**

- Base `python:3.12-slim`; `ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1`; `WORKDIR /app`.
- `apt-get install ffmpeg ca-certificates curl` (system FFmpeg — the image does **not** rely on the 164.8 MB imageio-ffmpeg binary, though the package stays installed as a fallback if no system ffmpeg is found).
- Non-root user: `groupadd -r krypt && useradd -r -g krypt -d /app krypt`, `chown -R krypt:krypt /app`, `USER krypt`. The app never runs as root.
- `COPY requirements.txt` + `pip install --no-cache-dir -r requirements.txt`, then `COPY . .` (`.dockerignore` excludes `.venv/`, `__pycache__/`, `*.pyc`, `.git/`, `.next/`, `node_modules/`, `tests/`, `.env`).
- `EXPOSE 8000`. `CMD ["uvicorn", "krypt.app:app", "--host", "0.0.0.0", "--port", "8000"]` — no `--reload`, no debug mode.
- `HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD curl -fsS http://127.0.0.1:8000/api/health/ready || exit 1`.

**What compose adds (`docker-compose.yml`, parsed and verified).**

- One service, `backend`: `build: .`, port mapping `8000:8000`, `env_file: .env` (optional, `required: false`), `environment:` with all 14 variables and their defaults — `KRYPT_API_KEY` uses `${KRYPT_API_KEY:?KRYPT_API_KEY is required}`, so compose fails fast when the key is missing (the app would refuse to start anyway) — `/tmp` as a **1 GB tmpfs** (`tmpfs: - /tmp:size=1g`), the same healthcheck as the Dockerfile, `restart: unless-stopped`.
- The tmpfs is sized for two concurrent downloads at the default 400 MB cap (2 × 400 MB + working room). Lower `KRYPT_MAX_DOWNLOAD_MB` if you shrink it.

**First-run verification on the host** (do this before pointing the frontend at it):

```bash
curl http://127.0.0.1:8000/api/health/ready   # {"ready": true, "checks": {...}}
curl http://127.0.0.1:8000/api/platforms      # 401 without a key
curl -H "X-KRYPT-Api-Key: <key>" http://127.0.0.1:8000/api/platforms  # 200
docker exec <container> whoami                     # must print: krypt
docker exec <container> ffmpeg -version            # must print a version
docker ps                                          # healthcheck must show (healthy)
curl http://127.0.0.1:8000/api/health | python3 -m json.tool   # ffmpeg source: system
```

---

## 7. Reverse proxy and HTTPS configuration

- **HTTPS on both ends is mandatory.** Vercel is HTTPS by definition. The Docker host must be behind TLS — platform ingress (Railway / Render / Fly) or a reverse proxy (Caddy / nginx / Traefik). The frontend refuses to call an `http:` backend from an `https:` page: `app.js` detects mixed content and shows a clear error instead of calling it.
- **Backend port:** in `docker-compose.yml` the mapping `8000:8000` is for local testing. In production, bind the backend to the internal network or `127.0.0.1:8000` behind the proxy — do not expose port 8000 publicly. The API now requires the key, but the port should still be reachable only through the proxy/platform.
- **Proxy headers:** `X-Forwarded-For` trust is now governed by API-key authentication — a valid key is the only thing that makes the backend trust the header, because the key authenticates the proxy that set it. There is no proxy allowlist to set (`KRYPT_TRUSTED_PROXIES` was removed 5 Dec 2026). The Vercel proxy forwards the client IP in `X-Forwarded-For`; the backend uses the first entry for per-client rate limiting. Without a valid key the header is ignored entirely and the limiter keys on the direct peer IP. Preferably rate-limit at the proxy as well.
- **Proxy timeouts:** the proxy must allow long-lived responses — downloads can run up to `KRYPT_DOWNLOAD_TIMEOUT_S` (600 s default). Set the proxy's read/send timeout above that (e.g. 660 s), and disable response buffering for `/api/download` and `/api/jobs/*/download` if the proxy buffers (buffering a 400 MB file in the proxy is wasteful and can fail). The Vercel proxy function itself is bounded by `maxDuration: 300` on Hobby (800 s on Pro) — see §5.
- **No TLS termination inside the container.** The image serves plain HTTP on 8000; TLS is the platform's or proxy's job.

---

## 8. Security requirements

**Threat model (from `README.md` "Security", verified against the code).** The API is authenticated: every non-health endpoint requires a valid API key (`X-KRYPT-Api-Key`), and the backend refuses to start without one. The browser holds no key — the only way a legitimate user reaches the API is through the Vercel proxy, which holds the key server-side and injects it. The goal is to keep the key server-side and bound what any caller can do, and to make abuse expensive and short-lived. There are no user accounts and no logins. This handover describes only this workspace deployment; the hosted preview is a separate artifact runtime and any access controls it may have are not part of this deployment and are not described here.

**What CORS does — and does not do.** `CORS_ORIGINS` is a browser convenience, **not authentication and not a security boundary**. It only controls whether a web page on another origin may read the API's responses. It does nothing against direct calls. A missing `Access-Control-Allow-Origin` header is not a failed attack. Verified live 5 Dec 2026: an allowlisted origin receives the header; any other origin does not; preflight returns `GET, POST, OPTIONS` + `Content-Type`. The key is the access control — CORS is not.

**Controls in place (all verified in code; the security-relevant ones also covered by unit tests).**

| Control | Implementation | Verified |
|---|---|---|
| API-key authentication | `X-KRYPT-Api-Key` header, constant-time compare (`secrets.compare_digest`) against `KRYPT_API_KEY`; missing/wrong → 401 `UNAUTHORIZED` (generic, never echoes the key). Attached to all six non-health endpoints (`GET /api/platforms`, `POST /api/extract`, `POST /api/jobs`, `GET /api/jobs/{id}`, `GET /api/jobs/{id}/download`, `GET /api/download`). Health endpoints stay open (metadata only; `/api/health` reports `authEnabled: true`). | Code + unit tests (401 matrix per endpoint) + live (backend 401 without key, 200 with key) |
| Fail-closed startup | `krypt/config.py::require_api_key()` raises unless the key is set and ≥ 32 chars; called at import in `krypt/app.py`, so uvicorn exits before serving. No open/dev bypass. Compose fails fast too (`${KRYPT_API_KEY:?KRYPT_API_KEY is required}`). | Code + unit tests (subprocess: no key → non-zero exit + clear error; short key → refused; uvicorn boot without key → exits) |
| Key handling | The key lives in exactly two places: the backend environment and Vercel dashboard env vars (for the proxy). Never in frontend JS, `config.js`, public build files, or `NEXT_PUBLIC_*`. Never logged. The proxy reads it per request (rotation needs no proxy redeploy) and drops any client-supplied key header. The proxy connects to the backend directly (`trust_env=False`) so an ambient HTTP proxy can never carry the key-bearing request. | Code + grep (no key in `public/`, `scripts/`, `config.js`, `vercel.json`, compose, Dockerfile, `.env.example`) + live (proxy responses carry no key) |
| Key rotation | Generate (`python -c "import secrets; print(secrets.token_urlsafe(32))"`) → set in backend env **and** Vercel → restart the backend. Old key stops working on restart; in-flight jobs unaffected (the key only gates access). While the sides disagree, the proxy forwards the backend's 401 — misconfiguration surfaces, never an open API. | Documented; rotation itself not live-tested (needs a real deploy) |
| Vercel proxy (BFF) | `api/proxy.py` forwards only a whitelist of (method, path) pairs; injects the key; forwards the client IP in `X-Forwarded-For`; caps bodies at 64 KiB; streams responses; strips hop-by-hop headers; answers 502 (never an open passthrough) when its backend URL or key is unset; refuses a non-localhost `http:` backend URL. | Code + live (28/28 through-proxy checks: whitelist 404s, 502s on missing config, 401 forwarded on key mismatch, client-supplied wrong key ignored, job flow end to end) |
| SSRF allowlist | `_validate_url` → `detect_platform` on `/api/extract`, `POST /api/jobs`, `GET /api/download`; `download_media` and `extract_info` refuse unvalidated URLs themselves. Only the initial host is allowlisted (yt-dlp follows redirects inside a platform's own pages). A random direct link is refused with `UNSUPPORTED_PLATFORM` (verified live with a Wikimedia image URL). | Code + live |
| Input validation | `formatId` whitelisted `^[A-Za-z0-9_+\-]{1,64}$` (+ `best`/`audio`) at the API layer and in `download_media`; `title` ≤ 120 chars; URL ≤ 2048 chars; POST bodies ≤ 64 KiB → 413 (pure-ASGI middleware, counts streamed bytes so chunked bodies are bounded too). | Code + unit tests + live (70 KB body → 413; `../../etc` formatId → 400) |
| Unguessable job IDs | Full `uuid.uuid4().hex` (122 bits). No list endpoint. Job status/download responses never leak file paths. A job's file is served once, then deleted. | Code + unit tests + live (job 404 after serving) |
| Rate limits | 20 extracts / 5 downloads / 180 job-status polls per IP per minute (429 + `Retry-After`). Rate limiting runs BEFORE the auth check, so unauthenticated requests still consume budget (brute force is bounded). `X-Forwarded-For` trusted only on requests carrying a valid key; without one the limiter keys on the peer IP. In-memory, per-instance; stale buckets pruned by the janitor. | Code + unit tests (spoofed XFF ignored without a valid key — 21 spoofed bad-key requests → 401×20 then 429; valid-key requests with different XFF get separate buckets) |
| Concurrency | One shared download-slot counter for sync + job downloads (`KRYPT_MAX_CONCURRENT_DOWNLOADS`, default 2; 429 + `Retry-After: 30` when busy). Slot released in `finally` (timeout and cancellation included). Extract semaphore (`KRYPT_MAX_CONCURRENT_EXTRACTS`, default 4). | Code + unit tests (timeout/cancel release the slot) |
| Resource limits | 400 MB max download (yt-dlp `max_filesize` + post-download check), 30 s extract / 600 s download timeouts, 100-job store cap (oldest evicted), disk guard (507 below `KRYPT_MIN_FREE_MB`), temp/job TTLs with janitor backstop. | Code + unit tests + live (507 observed when the sandbox /tmp was below the guard) |
| Error hygiene | Error responses are structured `{"error": {"code", "message"}}` and never leak tracebacks or filesystem paths. Debug off; no `--reload` in the Dockerfile. | Code |
| No platform credentials | Extraction uses no logins, no cookies, no platform accounts; only public content is fetched. The only secret in the system is the API key, held server-side only (see above). `.env` is git-ignored and docker-ignored. | Grep 5 Dec 2026 |

**Operator responsibilities.**

1. Generate the API key and set it in both places (backend `.env` and Vercel) — same value. See §4/§6. Rotate by generating a new key, setting it in both places, and restarting the backend.
2. HTTPS on both ends (§7).
3. `CORS_ORIGINS` set to the exact Vercel domain (no wildcard, no trailing slash).
4. Backend port not exposed publicly except through the platform / reverse proxy.
5. Never commit `.env` (git-ignored and docker-ignored) and never put the key in frontend JS (`config.js`, `app.js`, `NEXT_PUBLIC_*`, public build files).
6. Disk: keep at least `KRYPT_MIN_FREE_MB` free on the temp filesystem; `/api/health/ready` reports 503 otherwise.
7. Reverse proxy: timeouts above 600 s, no buffering for downloads, preferably rate-limit at the proxy (§7). `X-Forwarded-For` trust is key-based now — no allowlist to set.
8. **Temp TTL vs download timeout:** the default `KRYPT_TEMP_TTL_SECONDS` is 900 s, safely above `KRYPT_DOWNLOAD_TIMEOUT_S` (600 s). Do not lower it to 600 s or below: the janitor deletes temp dirs older than the TTL even if a download is still running, and a download that runs the full timeout could have its directory swept mid-flight and fail with an honest error. The same applies to `KRYPT_JOB_TTL_SECONDS`: it must exceed the download timeout plus the time a user needs to fetch the finished file. Working jobs are never purged, but a short TTL still leaves little time to download the result.
9. **One replica is the tested shape.** The job store and rate limiter are in-memory; a restart loses queued jobs and a second replica doubles the effective limits. Scale by raising per-instance limits, not by adding replicas, unless a shared store is added.
10. **Vercel proxy limits (§5).** The proxy function runs at most 300 s per invocation on Hobby (800 s on Pro). A file download streaming longer than that is cut off with a 504. Job creation and polling are short calls and are unaffected.

---

## 9. Disk, memory and resource requirements

**Disk.**

- Temp filesystem (`/tmp`, a 1 GB tmpfs in compose): sized for two concurrent downloads at the 400 MB cap (2 × 400 MB + working room). The app refuses to start a download when free space drops below `KRYPT_MIN_FREE_MB` (default 1024 MB) with HTTP 507. **Keep at least that much free plus headroom for the two concurrent downloads.**
- The sandbox used for verification has only 512 MB in `/tmp`, below the 1024 MB default — tests run with `KRYPT_MIN_FREE_MB=100` for that reason. On a real host, use the default.
- No other disk use: nothing is stored permanently. The image itself is `python:3.12-slim` + apt packages + the Python dependencies (the full backend bundle measured 200.7 MB uncompressed / 79.0 MB compressed, dominated by imageio-ffmpeg's 164.8 MB static binary, which is only a fallback).

**Memory / CPU.**

- No fixed numbers were measured for the container (no Docker in this sandbox). What is known from the code: each download runs yt-dlp + FFmpeg in a worker thread; at most 2 downloads and 4 extractions run concurrently (env-capped); each download holds one file (≤ 400 MB) in the temp dir, not in RAM. A host with 1 GB RAM and 1 CPU is a reasonable minimum; 2 GB is comfortable. Watch `activeDownloads` in `/api/health` under load.
- The job store is capped at 100 jobs (in-memory, small records + file paths).

**Network.**

- Egress to the platforms (YouTube, Vimeo, etc.) must be open; yt-dlp fetches public pages and media fragments. Ingress: only the backend port (8000) behind the proxy, and only HTTPS from the public internet.
- Sandbox egress during verification was slow (~60 KiB/s with stalls, degrading over the day) — a 19 s clip took 50 s to 2+ minutes to download. Timings in §10 are sandbox timings, not host timings.

**Timeouts (defaults).** Extract 30 s, download 600 s, job poll loop in the frontend stops after 10 minutes (600 polls at 1/s).

---

## 10. Testing results

All tests below were run in this workspace on 5 Dec 2026 unless stated otherwise. The sandbox egress is slow (~60 KiB/s with stalls, degrading over the day) — download timings are sandbox timings, not host timings. The sandbox `/tmp` is only 512 MB, below the 1024 MB default disk guard, so live tests run with `KRYPT_MIN_FREE_MB=100` (the test file sets this itself). All suites run with auth enabled — the test harness sets a fake `KRYPT_API_KEY` in `tests/conftest.py` and sends the header (`tests/test_live.py` was updated to send it).

### Unit suite — 43/43 passed

`.venv/bin/python -m pytest tests/test_unit.py -q` → **43 passed in ~8 s** (re-run during this handover). Re-run again 5 Dec 2026 from the clean venv (`/tmp/krypt-clean-venv/bin/python -m pytest tests/test_unit.py -q` → **43 passed in 6.88 s**) after the `KRYPT_TEMP_TTL_SECONDS` default change (900) and the requirements pins. Coverage: platform detection for all 10 platforms (including the `t.co` substring trap), unsupported/invalid URLs, registry integrity, video/image format curation (including direct images with no formats list), normalisation (video/image/no-media), the format-chain builder (best = reference verbatim, concrete id prepends then falls back, audio postprocessor), config defaults + env-override subprocess test, ffmpeg prefers system, temp-registry purge/keep, job store create/get/expire/cap/purge-skips-working, failed-download-leaves-no-temp-dir (stubbed yt-dlp), health/live/ready endpoints (including 503 when disk low), CORS default + allowlist, build-config script, frontend JS syntax (`node --check` equivalent via the test), format-id whitelist, title/URL/body-size rejection (413), client-IP trust (spoofed X-Forwarded-For ignored without a valid API key), job-status rate limiting, full-uuid4 job IDs, rate-bucket pruning, job timeout/cancel releasing the slot, downloader rejecting unvalidated URLs and bad format ids.

### Auth suite — 12/12 passed

`.venv/bin/python -m pytest tests/test_auth.py -q` → **12 passed**; unit + auth combined: **55 passed in 10.45 s** (5 Dec 2026). No network. Coverage: 401 matrix on all six protected endpoints for missing and wrong keys; valid key reaches endpoints (platforms 200, unsupported URL 400, unknown job 404); health endpoints open without a key and `/api/health` reports `authEnabled: true`; startup refusal in a subprocess (no key → non-zero exit + clear error, short key → refused, valid key → starts) plus uvicorn refusing to boot without a key; rate limiting bites bad-key requests with spoofed XFF (401×20 then 429); valid-key requests with different XFF get separate buckets; `_client_ip` trusts XFF only with a valid key; the key value appears in no response body or header.

### Proxy live suite — 28/28 passed

`.venv/bin/python tests/test_proxy_live.py` → **28/28 checks passed** (5 Dec 2026, second run; first run was 27/28 — the one failure was a bug in the test script: the "no-key" proxy inherited `KRYPT_API_KEY` from the script process via conftest's `setdefault`; fixed by passing `KRYPT_API_KEY: None` to remove it from the child env). The script starts a real backend on 127.0.0.1:8002, the proxy on 127.0.0.1:8003, and misconfigured proxies on 8004–8007. Checks: backend direct 401 without a key / 200 with a key; through-proxy platforms/extract/job flow with NO client key (YouTube extract 200, job create 202 → done → valid MP4 download → job 404 after serving, no temp dirs left); proxy ignores a client-supplied wrong key; both rewrite path forms (`?path=platforms`, `?__krypt_path=/api/platforms`); non-whitelisted paths/methods → 404; oversized body → 413; proxy without key → 502 (health still 200); proxy without backend URL → 502; mismatched key → backend 401 forwarded; non-localhost `http:` backend URL → 502; no key in any response.

### Live suite — 11/11 passed, 5:38 (clean venv, after the fix)

`RUN_LIVE_TESTS=1 /tmp/krypt-clean-venv/bin/python -m pytest tests/test_live.py -v` → **11 passed in 338.67 s** (5:38), run 5 Dec 2026 from the clean venv after the requirements pins and the `KRYPT_TEMP_TTL_SECONDS` default change (900). The previous handover run was 10 passed, 1 failed in 378 s — the single failure was `test_live_extract` for YouTube "Me at the zoo": yt-dlp reported *"Sign in to confirm you're not a bot"* and the extractor mapped it to *"This platform requires a login for this link"*. **Re-run immediately afterwards, the same test PASSED in 3.65 s** (real title, 19 s, 4 formats) — so the failure is intermittent YouTube bot-confirmation from this sandbox network, not a code regression; it did not recur in this 11/11 run. This run's download tests (best MP4, stale-format fallback, 144p quality, job flow, legacy audio) all passed, which also requires extraction to work. See §11 for the honest platform consequence.

**Post-auth re-run (5 Dec 2026, clean venv `/tmp/krypt-clean-venv2`, auth enabled — conftest sets the key, `test_live.py` sends the header): `RUN_LIVE_TESTS=1 /tmp/krypt-clean-venv2/bin/python -m pytest tests/test_live.py -v` → 11 passed in 389.73 s (6:29), zero failures.** Same 11 tests, same coverage; the auth change caused no regression.

Live tests that passed in that run: YouTube extract (Rick Astley), Vimeo extract, TikTok honest failure, best-quality download (valid MP4), stale-format fallback (99999 → valid MP4), 144p quality download via the API (valid MP4, temp cleaned), failed-download cleanup (nonexistent video → 502, no temp dirs leaked), unsupported URL (400), job flow end-to-end (create 202 → done → valid MP4 → job 404 after serving), legacy audio download (valid MP3).

### Targeted checks run during this handover (live server, curl)

| Check | Result |
|---|---|
| Homepage `/`, `/privacy`, `/terms`, `/assets/js/config.js`, `/assets/js/app.js` | All HTTP 200; homepage contains "Download Anything" |
| `GET /api/health` | 200, `ok: true`, `authEnabled: true`, yt-dlp 2026.11.23, ffmpeg `system 8.1.2`, maxDownloadMB 400, tempFreeMB 511, 10 platforms |
| `GET /api/health/live`, `/api/health/ready` | 200, `{"ready": true, "checks": {...}}` (open without a key) |
| `GET /api/platforms` | 200 with a valid key, 10 platforms: youtube `verified`, other 9 `limited`; 401 without a key |
| Startup without `KRYPT_API_KEY` | Refuses — `RuntimeError: KRYPT_API_KEY is not set...`; uvicorn exits before serving. Short key (`short`) → `RuntimeError:... too short (5 characters; minimum 32)` |
| CORS allowlisted origin | `Access-Control-Allow-Origin: https://allowed.example` present |
| CORS other origin | No `Access-Control-Allow-Origin` header (correct) |
| CORS preflight (OPTIONS) | `Access-Control-Allow-Methods: GET, POST, OPTIONS`, headers include `Content-Type` |
| Extract unsupported URL | 400 `UNSUPPORTED_PLATFORM` |
| Extract random direct image URL (Wikimedia) | 400 `UNSUPPORTED_PLATFORM` (SSRF allowlist holds) |
| Unknown job id | 404 |
| Bad `formatId` (`../../etc`) | 400 `INVALID_FORMAT` |
| 70 KB POST body | 413 |
| Extract YouTube "Me at the zoo" | 200 — title, 19 s, formats Best / 240p (229) / 144p (269) / Audio. (Format ids rotate between runs — 230/602 in an earlier run — which is why the fallback chain matters.) |
| Extract Vimeo 76979871 | 200 — "The New Vimeo Player (You Know, For Videos)", 62 s, 5 formats (Best / 720p / 540p / 360p / 270p) |
| Extract TikTok | Honest IP-block error: "This platform blocked the server's IP address…" |
| Vimeo download via job | Job ended `error` after ~60 s: "That quality is no longer available for this media." Zero temp dirs left. |
| MP3 via job flow | Create 202 → `working` → `done` (progress 100) in ~55 s → download HTTP 200, **457,389 bytes, ID3 magic (valid MP3)** → job 404 after serving. Zero temp dirs left. |
| Expired-job cleanup | Job created → `done` in 50 s → never downloaded → **purged: job 404 at +347 s after creation** (JOB_TTL=300 s + janitor interval); zero temp dirs left. |
| Interrupted-download cleanup | Sync download of Rick Astley 360p killed at 15 s; orphan dir existed right after the kill; the background download thread then failed ("Remote end closed connection without response") and its `try/finally` removed the dir (gone by +165 s); the remaining dir was swept with the expired job's purge at +345 s; `activeDownloads` returned to 0; zero temp dirs left. Note: this run demonstrated the failure-path cleanup. The janitor sweeping a dir from a download that *succeeds* after the client disconnects was not directly observed today — that sub-case relies on the janitor backstop (TTL) and the registered-dir sweep. |

### Fresh-install verification (this handover, 5 Dec 2026 — after the fix)

- Clean install from scratch: `python3 -m venv /tmp/krypt-clean-venv && /tmp/krypt-clean-venv/bin/pip install -r requirements.txt` → **exit 0**. Resolved: fastapi 0.115.6, uvicorn 0.55.0, yt-dlp 2026.11.23, yt-dlp-ejs 0.8.0, curl-cffi 0.17.0, imageio-ffmpeg 0.8.2, httpx 0.29.0, pytest 9.2.0. The previous `pip install --dry-run` failure on `yt-dlp-ejs>=2024.1.1` is gone (see §3).
- App startup from the clean venv: uvicorn on 127.0.0.1:8001 → `GET /api/health` 200 (yt-dlp 2026.11.23, ffmpeg system 8.1.2, maxDownloadMB 400) and `GET /api/health/ready` 200 (with `KRYPT_MIN_FREE_MB=100`, since the sandbox /tmp is 512 MB).
- `scripts/build-config.py` verified: with `KRYPT_API_BASE_URL=https://api.example.com` it writes `apiBaseUrl: "https://api.example.com"`; without it, the same-origin default; `config.js` left at the default afterwards.
- yt-dlp-ejs purity verified: no `subprocess`/Node references in its `.py` files; its two `.js` files are solver data.

### Post-auth clean-venv regression (5 Dec 2026)

- Second clean venv: `python3 -m venv /tmp/krypt-clean-venv2 && /tmp/krypt-clean-venv2/bin/pip install -r requirements.txt` → **exit 0**. Resolved: fastapi 0.115.6, uvicorn 0.55.0, yt-dlp 2026.11.23, yt-dlp-ejs 0.8.0, curl-cffi 0.17.0, imageio-ffmpeg 0.8.2, httpx 0.29.0, pytest 9.2.0 (identical to the first clean venv).
- Unit + auth from that venv: `python -m pytest tests/test_unit.py tests/test_auth.py -q` → **55 passed in 10.71 s** (1 pre-existing starlette DeprecationWarning).
- Live from that venv: **11 passed in 389.73 s (6:29)**, zero failures (see "Live suite" above).
- Through-proxy from that venv: `python tests/test_proxy_live.py` → **28 passed, 0 failed** (re-run after the proxy docstring edit).

### What was NOT tested here

- **Docker build/run:** no Docker or Podman exists in this sandbox. Dockerfile and compose verified by inspection + YAML parse only.
- **Real Vercel deploy:** cannot be run from this sandbox; `vercel.json` + `build-config.py` validated locally only. The proxy function is untested on Vercel itself — `framework: null` and the rewrite are configured to the documented convention, but preset detection and query-string preservation through the rewrite need a first-deploy check (§5).
- **Real-browser UI testing:** the frontend job flow (polling UI, mixed-content error display) was verified at the API level only, not in a real browser.
- **Real HTTPS handshake:** no TLS endpoint exists here; HTTPS pieces verified separately (mixed-content guard in code, CORS live, build-config https URL).
- **Key rotation end to end:** documented in §8; needs a real deploy to test (backend restart + Vercel env update).

---

## 11. Known limitations and platform compatibility

### Platform compatibility (workspace results only)

Definitions: **Working** = extract + download verified end to end. **Limited** = partially working (extract works but download fails, or blocked in this environment). **Unsupported** = honestly cannot be fetched (no platform currently carries this status — the registry has no `unavailable` entries). **Untested** = no real attempt was made. A platform is only shown as "Available" in the UI after a real extraction succeeds.

| Platform | Status | Evidence (all 5 Dec 2026, this workspace) |
|---|---|---|
| YouTube | **Working** (with an intermittent-failure caveat) | Extract + download verified repeatedly end to end: "Me at the zoo" (19 s) — best MP4 (533,932 bytes, 19.06 s), 144p quality pick, MP3 (457,389 bytes), stale-format rescue (99999 → valid MP4). **Caveat:** in this handover's live run the same extract failed once with YouTube's "Sign in to confirm you're not a bot" and passed on immediate re-run — extraction is intermittently refused by YouTube's bot check from this sandbox network. The preview marks YouTube Limited for the same reason; treat it as Working-but-flaky here, not unconditionally reliable. |
| Vimeo | **Limited** | Extract verified ("The New Vimeo Player", 62 s, 5 quality options) via the player-embed rewrite. Downloads fail honestly: this handover's job attempt ended in "That quality is no longer available" after ~60 s (underlying: HLS renditions expire quickly; some are DRM-protected). |
| TikTok | **Limited** | Extraction blocked by TikTok from this sandbox IP (honest IP-block error, verified repeatedly). May work from another network. |
| X / Twitter | **Limited** | A real photo-post extraction was attempted and failed honestly ("No video could be found in this tweet" — the extractor looks for video). No video-post or image-post download has succeeded; image posts remain unverified. |
| Instagram | **Limited** | A real image-post extraction was attempted and failed honestly ("There is no video in this post"). Public content only; login-gated content fails honestly. Image posts remain unverified. |
| Dailymotion | **Limited** | Extractor needs browser impersonation (curl-cffi 0.17.0 installed), but the connection is closed from this sandbox even with certificate verification disabled (diagnostic run). Untested elsewhere. |
| Reddit | **Untested** | No verifiable public post URL found via search; reddit.com JSON and browser fetch are both blocked from this sandbox. |
| Facebook | **Untested** (workspace) | No usable public post URL found via search; not yet tested here. **Separate data point:** the preview build verified a Facebook reel downloading end-to-end as a real 577 KB MP4 once — that was the preview's network and runtime, not this workspace, so it is not merged into the workspace classification. |
| Pinterest | **Untested** | No usable public pin URL found via search; not yet tested here. |
| Snapchat | **Untested** | Most content requires login; no usable public URL found; not yet tested here. |

**Direct images.** The image path is verified at library level only: direct public images (Wikimedia Commons "Bullfinch male" JPG 3026 px; w3.org PNG; picsum JPG) return `image` / "Original quality" after the normaliser was fixed to recognise top-level direct-image entries (yt-dlp's generic extractor returns no `formats` list for them). The API correctly **refuses** a random direct image URL with `UNSUPPORTED_PLATFORM` (SSRF allowlist) — direct-image download through the API only works for URLs on a registered platform's domain. **No platform image-post download has succeeded yet** (X and Instagram photo posts fail honestly at the extractor, which looks for video).

### Known limitations

- **Docker image build is unverified** (no Docker in this sandbox). The Dockerfile/compose are inspection-verified only.
- **Real Vercel deploy and real HTTPS handshake untested** (no deployment path from this sandbox). The proxy function is untested on Vercel itself — preset detection and query-string preservation through the rewrite need a first-deploy check (§5).
- **Real-browser UI testing not done** (API-level verification only).
- **Vercel proxy duration limit:** the proxy function runs at most 300 s per invocation on Hobby (800 s on Pro), including streamed responses. A file download streaming longer than that is cut off with a 504 even though the backend would have finished it. Job creation and polling are short calls and are unaffected.
- **Key rotation untested end to end** (needs a real deploy: backend restart + Vercel env update).
- **Sandbox egress is slow and degrading** (~60 KiB/s with stalls; a 19 s clip took 50 s to 2+ minutes to download in different runs). Timings here are not host timings. TikTok's IP block and Dailymotion's refusal are sandbox-specific and may not reproduce on a real host.
- **In-memory state is per-instance** (rate limits, job store). A restart loses queued jobs; multi-replica deployments multiply the effective limits.
- **Disconnected downloads hold a slot until the in-flight download ends** (up to the 600 s timeout), because uvicorn only surfaces a disconnect when the handler next touches the connection. Bounded, not a leak — but a slowloris-style client could occupy slots.
- **TTL misconfiguration risk:** `KRYPT_TEMP_TTL_SECONDS` at or below `KRYPT_DOWNLOAD_TIMEOUT_S` lets the janitor sweep a temp dir mid-download. The defaults are now 900/600, safely apart — lowering `KRYPT_TEMP_TTL_SECONDS` to 600 or below reintroduces the risk. Same for `KRYPT_JOB_TTL_SECONDS` vs download time (working jobs are never purged, but a short TTL leaves little time to fetch the result).
- **YouTube format ids rotate** between extractions (e.g. 144p was id 602 in one run, 269 in another). The frontend always uses the ids from the latest extract; the download fallback chain covers stale ids.
- **The workspace is not a git repository** (no `.git`, no history, no remote). See §13.

---

## 12. Troubleshooting and recovery

| Symptom | Cause / fix |
|---|---|
| "page is HTTPS but the backend URL is plain HTTP" | Mixed content. Serve the backend over HTTPS (§7). The frontend shows this instead of calling the backend. |
| Browser console: CORS error / no `Access-Control-Allow-Origin` | The page's origin is not in `CORS_ORIGINS`. Set it to the exact Vercel domain and restart the backend. |
| `/api/health/ready` returns 503 | Read the `reason` field: `ffmpeg` (no ffmpeg binary found), `tempWritable` (temp dir not writable), or `diskSpace` (free temp space below `KRYPT_MIN_FREE_MB`). |
| HTTP 401 | Missing or invalid API key — the backend was called directly, or the proxy's key does not match the backend's. Browser users should never see this (the proxy injects the key). For a direct call, send `X-KRYPT-Api-Key`; if the proxy returns the backend's 401, the keys disagree — set the same key in the backend env and in Vercel (§8). |
| HTTP 502 from the proxy | The proxy's `KRYPT_BACKEND_URL` or `KRYPT_API_KEY` is unset in Vercel, the backend URL is a non-localhost `http:` URL, or the backend is unreachable/timed out. Check the Vercel env vars and the backend's `/api/health/ready`. The proxy never passes a request through unauthenticated. |
| Container exits immediately on start | `KRYPT_API_KEY` is unset or shorter than 32 characters — the app refuses to start. Check `docker logs <container>` for the exact error, set the key, and restart. |
| HTTP 429 + `Retry-After` | Rate limit (wait a minute) or all download slots busy (wait ~30 s). If every client hits the limit at once, the backend may be behind a proxy and the limiter is keying on the peer IP (see §4/§7). |
| HTTP 507 | Temp disk full. Free space, or lower `KRYPT_MAX_DOWNLOAD_MB` / raise disk. |
| HTTP 413 | Request body over 64 KiB — not a real request; check the client. |
| Job stuck on `queued` / `working` | The backend may have restarted (in-memory jobs do not survive a restart) — start a new download. Check `/api/health` for `activeDownloads`. A `working` job that never finishes will time out at `KRYPT_DOWNLOAD_TIMEOUT_S` and become `error`. |
| Job returns 404 | It finished and its file was served once (deleted afterwards), or it expired (`KRYPT_JOB_TTL_SECONDS`), or the backend restarted. Start a new download. |
| Job returns 409 | The download is not finished yet — keep polling. |
| Job returns 410 | The file expired before it was fetched. Start a new download. |
| Frontend calls `/api` on the Vercel domain and gets 404 | The `/api/:path*` rewrite in `vercel.json` is not in effect (redeploy with the current `vercel.json`), or the path is not in the proxy whitelist (`api/proxy.py`) — the proxy answers 404 for anything outside it. |
| "This platform blocked the server's IP address" | The platform (seen with TikTok) blocks datacenter IPs. Move the backend to a residential/ISP network or accept the limitation. |
| "Sign in to confirm you're not a bot" (YouTube) | YouTube's intermittent bot check from the backend's network. Retry — it often passes on the next attempt. Do **not** add cookies/logins: the project fetches public content only, by design. |
| "That quality is no longer available" | The format list went stale between extract and download. Pick another quality, or re-extract and use the fresh list — the fallback chain usually rescues this automatically. |
| "This video uses DRM protection" | That rendition is DRM-protected and cannot be downloaded. Try another video. |
| `krypt-dl-*` dirs accumulating in `/tmp` | The janitor runs every 60 s and deletes dirs older than `KRYPT_TEMP_TTL_SECONDS`. If dirs persist, check the backend is running (the janitor is a thread in the app process) and that the TTL is not set absurdly high. Safe manual cleanup: `find /tmp -maxdepth 1 -name 'krypt-dl-*' -mmin +10 -exec rm -rf {} +` — only when no download is in flight (check `activeDownloads` in `/api/health` first). |
| Backend won't start / port already in use | Another uvicorn instance is on 8000. Stop it (`fuser -k 8000/tcp` on the host) and restart. |
| Container unhealthy (`docker ps`) | Check `docker logs <container>` and `curl http://127.0.0.1:8000/api/health/ready` inside the host — the `reason` field names the failed check. |

**Recovery — backend restart (safe, no data to preserve).**

```bash
docker compose down && docker compose up --build -d
# or: docker restart <container>
```

A restart loses queued/working jobs and resets rate-limit buckets (in-memory state). Users must re-submit downloads. No database, no migration, no persistent state to repair.

**Recovery — frontend.** Redeploy on Vercel (check the Vercel env vars `KRYPT_API_KEY` and `KRYPT_BACKEND_URL` are still set). `config.js` is regenerated at build time; no user data lives in the frontend.

---

## 13. Updating and maintaining the project

**Routine updates.**

- **yt-dlp (most important):** platform extractors break when platforms change their pages. Update regularly: bump `yt-dlp` in `requirements.txt` (it is unpinned by design: `yt-dlp>=2024.1.1`), rebuild the image, then run the test suites (`pytest tests/test_unit.py -q` and `RUN_LIVE_TESTS=1 pytest tests/test_live.py -v`). If a platform breaks, check yt-dlp's changelog first — the fix is usually a newer yt-dlp, not a code change.
- **Other dependencies:** `pip install --upgrade` in a scratch venv, run the unit suite, then rebuild. Keep `fastapi==0.115.6` pinned (see §3) unless you have re-verified the resolved version with the full suite + a smoke test.
- **FFmpeg:** comes from the `python:3.12-slim` base image's apt packages — update by rebuilding the image (base image updates flow in automatically).

**Adding a platform.** Add one dict to `PLATFORMS` in `krypt/platforms.py` (id, label, domains, media, status, note) and add it to `PLATFORM_ORDER`. No other code changes are needed — detection, extraction, the homepage row and the API all read the registry. Set `status` to `"limited"` until a real extraction succeeds, then update it from a real test result. Add a live-test case in `tests/test_live.py` with a real public URL (never an invented id).

**Changing limits.** Edit the environment variables (`.env` / compose / Vercel), never the code — every limit is env-driven except `MAX_JOBS=100` and the 64 KiB body cap (constants in `krypt/config.py` / `krypt/app.py`). After changing `KRYPT_TEMP_TTL_SECONDS` or `KRYPT_JOB_TTL_SECONDS`, re-read §8 item 8 (TTL vs timeout).

**Version control (currently absent).** This directory is **not a git repository** — there is no history and no remote. Before any hosting work, initialise one and push it (with the user's explicit approval — do not push without it):

```bash
cd ~/workspace/krypt-wa-pic-downloader
git init
git add -A
git commit -m "KRYPT MEDIA DOWNLOADER 1.0.0 — handover"
# then add the remote and push (only with approval)
```

`.env` is already git-ignored; verify with `git status` that no `.env` is staged.

**What not to do.**

- Do not put the API key in frontend JS (`config.js`, `app.js`, `NEXT_PUBLIC_*`, public build files) — the key is server-side only, held by the backend and the Vercel proxy (see §8).
- Do not add logins, cookies, or platform accounts to extraction — public content only, by design.
- Do not move the full backend back to Vercel serverless — it cannot run there (see §1). Only the proxy (`api/proxy.py`) runs on Vercel.
- Do not add replicas for scale without a shared job store and shared rate limiting — the in-memory state is per-instance (§8 item 9).
- Do not "fix" a platform by faking a result. The project's rule is: only mark a platform Available after a real extraction succeeds; failures must be honest errors.

---

## Pre-hosting checklist

Do these in order. Nothing below has been done yet — nothing has been pushed, deployed, or purchased.

1. **`requirements.txt` fixed — done 5 Dec 2026 (was BLOCKING).** `yt-dlp-ejs==0.8.0` and `fastapi==0.115.6` are pinned in `requirements.txt`; a clean install from scratch was verified (exit 0; resolved versions in §3/§10). Before building the image, re-verify with a clean install: `python3 -m venv /tmp/verify-venv && /tmp/verify-venv/bin/pip install -r requirements.txt` must exit 0.
2. **Generate the API key and set it in both places** — `python -c "import secrets; print(secrets.token_urlsafe(32))"`, paste it as `KRYPT_API_KEY` in the backend `.env` and in the Vercel dashboard env vars (same value). Never commit it, never put it in frontend JS.
3. **Build and run the Docker image on a real host** (never verified here — no Docker in this sandbox): `docker compose up --build -d`, then `curl http://127.0.0.1:8000/api/health/ready` must return `{"ready": true, ...}`; `curl http://127.0.0.1:8000/api/platforms` must return 401 without a key and 200 with `-H "X-KRYPT-Api-Key: <key>"`; `docker exec <container> whoami` must print `krypt`; `docker exec <container> ffmpeg -version` must work; `docker ps` must show the healthcheck healthy. A container started without `KRYPT_API_KEY` must exit with a clear error.
4. **Put TLS in front of the backend** (platform ingress or reverse proxy) and set **`KRYPT_BACKEND_URL=https://<backend-host>`** (server-side, Vercel dashboard) — the proxy refuses a non-localhost `http:` URL. Do not set `KRYPT_API_BASE_URL` for production (the frontend calls `/api` same-origin through the proxy).
5. **Set `CORS_ORIGINS` to the exact Vercel domain** (no wildcard, no trailing slash) in the backend `.env`.
6. **Reverse proxy:** no proxy allowlist to set — `X-Forwarded-For` trust is key-based now (§7). Preferably rate-limit at the proxy as well, with timeouts above 600 s and no response buffering for downloads.
7. **Bind the backend port internally only** (`127.0.0.1:8000` behind the proxy) — do not expose 8000 publicly.
8. **Disk:** ensure the temp filesystem has ≥ `KRYPT_MIN_FREE_MB` (default 1024 MB) free plus headroom for 2 concurrent 400 MB downloads; `KRYPT_TEMP_TTL_SECONDS` defaults to 900 s — keep it (never set it to 600 s or below) — and keep `KRYPT_JOB_TTL_SECONDS` comfortably above 600.
9. **Smoke-test on the real hosts:** paste a YouTube link in the Vercel frontend → extract → download a quality → confirm the file arrives; `curl https://<domain>/api/platforms` (through the proxy, no key) must return 200; `curl https://<backend>/api/platforms` (direct, no key) must return 401; check `/api/health/ready` from the Docker host; confirm no `krypt-dl-*` dirs remain afterwards.
10. **Do not commit `.env`** (git-ignored and docker-ignored) and never put the API key in frontend JS.
11. **Initialise git** (§13) and push only with the user's explicit approval.

---

*End of handover. Prepared 5 Dec 2026 from the workspace at `~/workspace/krypt-wa-pic-downloader/`. Verified: unit suite 43/43 + auth suite 12/12 (55/55 combined, clean venv); live suite 11/11 in 6:29 (clean venv, auth enabled); through-proxy live checks 28/28; targeted live checks as listed in §10. Not verified here: Docker build/run, real Vercel deploy, real-browser UI testing, real HTTPS handshake, key rotation end to end.*
