# syntax=docker/dockerfile:1

# -----------------------------------------------------------------------------
# Stage 1: Build the Vite React Frontend
# -----------------------------------------------------------------------------
FROM node:22-alpine AS builder

WORKDIR /app

# Copy root workspace manifests
COPY package.json package-lock.json tsconfig.json ./

# Copy packages manifests
COPY packages/config/package.json ./packages/config/
COPY packages/shared-types/package.json ./packages/shared-types/
COPY packages/validation/package.json ./packages/validation/

# The root npm workspace also declares the API package.
COPY apps/api/package.json ./apps/api/

# Copy web app manifest
COPY apps/web/package.json ./apps/web/

# Install workspace dependencies
RUN npm ci

# Copy package sources and web app sources
COPY packages/ ./packages/
COPY apps/web/ ./apps/web/

# Build internal packages and web frontend
RUN npm run build --workspace=apps/web

# -----------------------------------------------------------------------------
# Stage 2: Serve with Nginx
# -----------------------------------------------------------------------------
FROM nginx:1.27-alpine-slim AS runner

# Remove default nginx config
RUN rm -rf /etc/nginx/conf.d/*

# Copy custom Nginx configuration with reverse proxy and SPA routing
COPY apps/web/nginx.conf /etc/nginx/conf.d/default.conf

# Copy compiled static files
COPY --from=builder /app/apps/web/dist /usr/share/nginx/html

EXPOSE 80

HEALTHCHECK --interval=15s --timeout=5s --start-period=5s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://127.0.0.1:80/ || exit 1

CMD ["nginx", "-g", "daemon off;"]

