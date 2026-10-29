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

# Install runtime dependencies required for better-sqlite3 (libc, python/build tools are NOT needed for runtime)
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Copy manifests
COPY package.json package-lock.json tsconfig.json ./
COPY packages/config/package.json ./packages/config/
COPY packages/shared-types/package.json ./packages/shared-types/
COPY packages/validation/package.json ./packages/validation/
COPY apps/api/package.json ./apps/api/

# Install only production dependencies
# Better-sqlite3 needs python/make/g++ if prebuilt binaries aren't available, so we re-use node_modules or install
# To ensure clean production node_modules with precompiled better-sqlite3:
COPY --from=builder /app/node_modules ./node_modules
COPY --from=builder /app/packages/config/dist ./packages/config/dist
COPY --from=builder /app/packages/shared-types/dist ./packages/shared-types/dist
COPY --from=builder /app/packages/validation/dist ./packages/validation/dist
COPY --from=builder /app/apps/api/dist ./apps/api/dist

# Also copy drizzle migrations and schema if needed at runtime
COPY apps/api/drizzle ./apps/api/drizzle

# Create directory for database mounting and ensure non-root permissions
RUN mkdir -p /app/database && chown -R node:node /app

USER node

EXPOSE 3000

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD curl -f http://localhost:3000/health || exit 1

# Start the compiled API server from dist
CMD ["node", "apps/api/dist/server.js"]

