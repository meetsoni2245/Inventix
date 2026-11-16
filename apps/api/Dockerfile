# syntax=docker/dockerfile:1

# -----------------------------------------------------------------------------
# Stage 1: Build packages and API TypeScript
# -----------------------------------------------------------------------------
FROM node:22-bookworm-slim AS builder

WORKDIR /app

# Install native compilation dependencies for better-sqlite3 build
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

# Copy root workspace manifests
COPY package.json package-lock.json tsconfig.json ./

# Copy packages manifests
COPY packages/config/package.json ./packages/config/
COPY packages/shared-types/package.json ./packages/shared-types/
COPY packages/validation/package.json ./packages/validation/

# The root npm workspace includes the web package; copy its manifest before npm ci.
COPY apps/web/package.json ./apps/web/

# Copy API app manifest
COPY apps/api/package.json ./apps/api/

# Install all dependencies (including devDependencies required for compilation)
RUN npm ci

# Copy package sources and API sources
COPY packages/ ./packages/
COPY apps/api/ ./apps/api/

# Build internal packages and API
RUN npm run build --workspace=packages/config && \
    npm run build --workspace=packages/shared-types && \
    npm run build --workspace=packages/validation && \
    npm run build --workspace=apps/api

# -----------------------------------------------------------------------------
# Stage 2: Production runner
# -----------------------------------------------------------------------------
FROM node:22-bookworm-slim AS runner

WORKDIR /app

ENV NODE_ENV=production
ENV PORT=3000

# curl is used by the container health check.
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Copy manifests
COPY package.json package-lock.json tsconfig.json ./
COPY packages/config/package.json ./packages/config/
COPY packages/shared-types/package.json ./packages/shared-types/
COPY packages/validation/package.json ./packages/validation/
COPY apps/web/package.json ./apps/web/
COPY apps/api/package.json ./apps/api/

# Reuse installed workspace dependencies. Drizzle, pg, and native dependencies
# are present; startup migrations use the compiled API and bundled SQL files.
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/config/dist ./packages/config/dist
COPY --from=builder /app/packages/shared-types/dist ./packages/shared-types/dist
COPY --from=builder /app/packages/validation/dist ./packages/validation/dist
COPY --from=builder /app/apps/api/dist ./apps/api/dist

COPY apps/api/drizzle ./apps/api/drizzle
RUN npm prune --omit=dev && chown -R node:node /app

USER node

EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -f http://localhost:3000/health || exit 1

# Migrations run under a PostgreSQL advisory lock before the API listens.
CMD ["node", "apps/api/dist/server.js"]

