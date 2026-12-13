# syntax=docker/dockerfile:1

# Stage 1: Build the React + xterm.js production frontend
FROM node:24-bookworm-slim AS client-builder

WORKDIR /app/client

COPY client/package.json client/package-lock.json ./
RUN npm ci

COPY client/ ./
RUN npm run build

# Stage 2: Install production server dependencies & compile native node-pty addon
FROM node:24-bookworm-slim AS server-builder

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    g++ \
    make \
    python3 \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev \
  && find /app/node_modules/node-pty -type f -name 'spawn-helper' -exec chmod +x {} +

# Stage 3: Slim production runtime with non-root user and container shell tooling
FROM node:24-bookworm-slim AS runtime

RUN apt-get update \
  && apt-get install -y --no-install-recommends \
    bash \
    ca-certificates \
    curl \
    git \
    iproute2 \
    less \
    nano \
    procps \
    tmux \
    vim-tiny \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY --from=server-builder --chown=node:node /app/node_modules ./node_modules
COPY --from=client-builder --chown=node:node /app/client/dist ./client/dist
COPY --chown=node:node package.json package-lock.json ./
COPY --chown=node:node server ./server

RUN mkdir -p /app/data && chown -R node:node /app/data

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3080 \
    TERM=xterm-256color \
    COLORTERM=truecolor \
    SHELL=/bin/bash \
    LANG=C.UTF-8

USER node

EXPOSE 3080

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT:-3080}/api/health" >/dev/null || exit 1

CMD ["node", "server/index.js"]
