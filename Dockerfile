# Multi-stage production Dockerfile for Pocket Diary SaaS
# TECHSHAN AI Office — High performance, unified deployment

# ----------------------------------------------------
# Stage 1: Build backend TypeScript
# ----------------------------------------------------
FROM node:24.22.1-bookworm-slim AS backend-builder
WORKDIR /build/backend

# Install build dependencies for native better-sqlite3 compilation
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

COPY backend/package*.json ./
RUN npm ci

COPY backend/tsconfig.json ./
COPY backend/src ./src
RUN npm run build
RUN npm prune --omit=dev

# ----------------------------------------------------
# Stage 1b: Build frontend with Vite
# ----------------------------------------------------
FROM node:24.22.1-bookworm-slim AS frontend-builder
WORKDIR /build/frontend

COPY frontend/package*.json ./
RUN npm ci

COPY frontend/vite.config.ts ./
COPY frontend/index.html ./
COPY frontend/partials ./partials
COPY frontend/design-tokens.json ./
COPY frontend/scripts ./scripts
COPY frontend/css ./css
COPY frontend/fonts ./fonts
COPY frontend/js ./js
COPY frontend/icons ./icons
COPY frontend/manifest.json ./
COPY frontend/sw.js ./
COPY frontend/server.js ./

RUN npm run build

# Copy server.js to the dist folder for production
RUN cp server.js dist/

# ----------------------------------------------------
# Stage 2: Final runtime container
# ----------------------------------------------------
FROM node:24.22.1-bookworm-slim AS runner

LABEL maintainer="TECHSHAN AI Office"
LABEL application="Pocket Diary SaaS"
LABEL version="1.0.0"

WORKDIR /app

# Install runtime utilities (curl for health checks, python3 for PTY OAuth bridge)
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    python3 \
    && rm -rf /var/lib/apt/lists/*

# Install pinned Antigravity CLI (`agy`) release with SHA-512 verification
# (never pipes an unpinned remote script into bash)
ARG AGY_RELEASE=1.6.4-4620199824064512
ARG AGY_SHA512_AMD64=ec5844c3130cd78b9ccdb10ec9bf6f6ec960933b4cc3efe7c23c6a80b4635591d2a4b3cc9d8e25c5afe0b60adddca3452cbea67112bade42f09240ad5e1d3272
ARG AGY_SHA512_ARM64=4ccca64dd7eb8aafcc0513350f4d7f3b46c71c2a71751eca329a0c492b4c59fe627d9e741786dcba0fb02c70143747392eb1380573ce0629690868afee409265
RUN set -eu \
    && arch="$(dpkg --print-architecture)" \
    && case "$arch" in \
         amd64) agy_path="linux-x64/cli_linux_x64.tar.gz"; agy_sha512="$AGY_SHA512_AMD64" ;; \
         arm64) agy_path="linux-arm/cli_linux_arm64.tar.gz"; agy_sha512="$AGY_SHA512_ARM64" ;; \
         *) echo "Unsupported architecture: $arch" >&2; exit 1 ;; \
       esac \
    && tmpdir="$(mktemp -d)" \
    && curl -fsSL "https://storage.googleapis.com/antigravity-public/antigravity-cli/${AGY_RELEASE}/${agy_path}" -o "${tmpdir}/agy.tar.gz" \
    && echo "${agy_sha512}  ${tmpdir}/agy.tar.gz" | sha512sum -c - \
    && tar -xzf "${tmpdir}/agy.tar.gz" -C "${tmpdir}" antigravity \
    && install -m 0755 "${tmpdir}/antigravity" /usr/local/bin/agy \
    && rm -rf "${tmpdir}"

ENV NODE_ENV=production \
    PORT=8080 \
    BACKEND_PORT=3000 \
    DATABASE_PATH=/app/data/pocket_diary.db \
    ATTACHMENTS_DIR=/app/data/attachments

# Ensure persistent data directory exists (audit M-13: ATTACHMENTS_DIR must
# point INSIDE the /app/data volume — the default relative path previously
# resolved to /data/attachments outside it, silently losing uploads when
# the container was recreated)
RUN mkdir -p /app/data /app/data/attachments /app/data/agy-homes /app/data/agy-sandbox \
    && chmod 755 /app/data /app/data/attachments /app/data/agy-homes /app/data/agy-sandbox

# Copy backend distribution and production node_modules
COPY --from=backend-builder /build/backend/dist /app/backend/dist
COPY --from=backend-builder /build/backend/node_modules /app/backend/node_modules
COPY backend/package.json /app/backend/package.json

# Copy built frontend from frontend-builder
COPY --from=frontend-builder /build/frontend/dist /app/frontend

# Copy entrypoint orchestration script
COPY docker-entrypoint.sh /app/docker-entrypoint.sh
RUN chmod +x /app/docker-entrypoint.sh

# Security (audit L-3): the container runs as the unprivileged `node` user
# instead of root. Data directories are chowned so the named volume
# initializes with the right ownership.
RUN chown -R node:node /app/data /app/frontend /app/backend /app/docker-entrypoint.sh
USER node

# Expose unified public application port
EXPOSE 8080

# Persistent volume for SQLite database and WAL files
VOLUME ["/app/data"]

# Health check probing frontend proxy to backend /health
HEALTHCHECK --interval=10s --timeout=5s --start-period=30s --retries=3 \
  CMD curl -f http://127.0.0.1:8080/health || exit 1

ENTRYPOINT ["/app/docker-entrypoint.sh"]
