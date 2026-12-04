# The whole site in one small image: the Python server and the static files it serves.
# Build from the repository root:  docker build -f server/Dockerfile -t hywt .
FROM python:3.13-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    HYWT_PORT=8080

WORKDIR /app
COPY server/requirements.txt ./requirements.txt
RUN pip install --no-cache-dir --require-hashes -r requirements.txt \
    && useradd --system --no-create-home --shell /usr/sbin/nologin hywt

# The server finds the site at ../web beside its own folder (config.DEFAULT_WEB_ROOT).
COPY server/hywt ./server/hywt
COPY web ./web

USER hywt
WORKDIR /app/server
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
    CMD ["python", "-c", "import os, urllib.request; urllib.request.urlopen(f\"http://127.0.0.1:{os.environ['HYWT_PORT']}/healthz\", timeout=2)"]
CMD ["python", "-m", "hywt"]
