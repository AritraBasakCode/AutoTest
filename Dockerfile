# AutoTest Smart Check: web server + UI, runnable on any host with Docker.
#   docker build -t autotest-smartcheck .
#   docker run -p 8787:8787 -e SMARTCHECK_ACCESS_KEY=<long-random> -e GEMINI_API_KEY=<key> \
#              -v autotest-data:/data autotest-smartcheck
FROM node:22-bookworm-slim AS ui
WORKDIR /app
COPY package.json package-lock.json ./
RUN ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm ci --no-audit --no-fund
COPY index.html tsconfig*.json vite.config.ts ./
COPY src ./src
RUN npm run web:build

FROM node:22-bookworm-slim
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 python3-venv git ca-certificates \
 && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY backend/requirements.txt backend/requirements.txt
RUN python3 -m venv /venv && /venv/bin/pip install --no-cache-dir -r backend/requirements.txt
COPY backend ./backend
COPY --from=ui /app/dist ./dist
ENV AUTOTEST_HOST=0.0.0.0 \
    AUTOTEST_PORT=8787 \
    AUTOTEST_DATA_DIR=/data \
    AUTOTEST_ENV_FILE=/data/.env \
    SMARTCHECK_ALLOW_LOCAL_PATHS=0 \
    PATH=/venv/bin:$PATH
RUN mkdir -p /data && chown node:node /data
VOLUME /data
EXPOSE 8787
USER node
CMD ["python", "-m", "backend.smartcheck_server"]
