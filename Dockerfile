# KRYPT MEDIA DOWNLOADER — Docker backend image.
# The FastAPI downloader worker: Python + yt-dlp + system FFmpeg
# (installed via apt, so no 165 MB imageio-ffmpeg binary is
# bundled). NOTE (6 Dec 2026): the website no longer uses this
# service — the static frontend on Vercel calls the KRYPT MEDIA
# API on Render directly (public, keyless), and the Vercel proxy
# that used to forward to this backend is deleted. This image is
# now a standalone/legacy backend only; it still requires its own
# KRYPT_API_KEY from the runtime environment (.env is
# docker-ignored), and the key is never baked into the image.
#
# Build & run:
#   docker build -t krypt-media .
#   docker run -p 8000:8000 --env-file .env krypt-media
# Or with compose (see docker-compose.yml):
#   docker compose up --build -d
FROM python:3.12-slim

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1

WORKDIR /app

# System ffmpeg (preferred over the imageio-ffmpeg fallback),
# CA certificates, and curl for the HEALTHCHECK probe.
RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg ca-certificates curl \
    && rm -rf /var/lib/apt/lists/*

# Non-root user: the app never needs root, and downloads must
# not run as root in production.
RUN groupadd -r krypt && useradd -r -g krypt -d /app krypt

COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY . .
RUN chown -R krypt:krypt /app

USER krypt

EXPOSE 8000

# Readiness: yt-dlp importable, ffmpeg found, temp dir writable,
# enough free disk (KRYPT_MIN_FREE_MB).
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8000/api/health/ready || exit 1

CMD ["uvicorn", "krypt.app:app", "--host", "0.0.0.0", "--port", "8000"]
