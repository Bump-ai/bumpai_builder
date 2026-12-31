# The Google mirror can retain a manifest after evicting its layers. Pull the
# same immutable image from its canonical registry for reproducible releases.
ARG NODE_RUNTIME_IMAGE=docker.io/library/node:24.22.2-alpine@sha256:8a32c8cf649a49915a66e81e7a609223c708d0adabf288ee3f4077d765542f85
FROM ${NODE_RUNTIME_IMAGE} AS builder

ARG NEXT_PUBLIC_PREVIEW_DOMAIN
ARG NEXT_PUBLIC_SITE_ORIGIN
ARG NEXT_PUBLIC_SUPPORT_EMAIL
ENV NEXT_PUBLIC_SITE_ORIGIN=${NEXT_PUBLIC_SITE_ORIGIN}
ENV NEXT_PUBLIC_SUPPORT_EMAIL=${NEXT_PUBLIC_SUPPORT_EMAIL}
ARG NEXT_PUBLIC_API_BASE_URL=""
ARG NEXT_PUBLIC_BUILDER_BACKEND="web-app"
ARG NEXT_PUBLIC_CREDENTIAL_BROKER_ENABLED="false"
ENV NEXT_PUBLIC_PREVIEW_DOMAIN=${NEXT_PUBLIC_PREVIEW_DOMAIN}
ENV NEXT_PUBLIC_API_BASE_URL=${NEXT_PUBLIC_API_BASE_URL}
ENV NEXT_PUBLIC_BUILDER_BACKEND=${NEXT_PUBLIC_BUILDER_BACKEND}
ENV NEXT_PUBLIC_CREDENTIAL_BROKER_ENABLED=${NEXT_PUBLIC_CREDENTIAL_BROKER_ENABLED}

WORKDIR /app

# Copy package files
COPY package*.json ./

# Install ALL dependencies for build
RUN npm ci --include=optional

# Copy source code
COPY . .

# Build environment-owned browser assets. A missing static domain would silently
# compile DEV routing into PROD, so it is a hard release failure.
RUN test -n "$NEXT_PUBLIC_PREVIEW_DOMAIN" && npm run build

# Production stage
FROM ${NODE_RUNTIME_IMAGE}

WORKDIR /app

# Apply repository security fixes from the pinned Alpine release, then install
# the small runtime-only health-check dependency.
ARG BUMP_SECURITY_REFRESH_EPOCH=clean
RUN test -n "$BUMP_SECURITY_REFRESH_EPOCH" && apk upgrade --no-cache && apk add --no-cache wget

# Copy package files
COPY package*.json ./

# Install only production dependencies. The services launch their local
# binaries directly, so the global npm toolchain is not needed at runtime.
RUN npm ci --omit=dev --include=optional && rm -rf /usr/local/lib/node_modules/npm

# Copy built Next.js app from builder
COPY --from=builder /app/.next ./.next
COPY --from=builder /app/public ./public

# Copy server code
COPY server ./server
COPY src ./src
COPY scripts/decrypt-database-portability.mjs ./scripts/decrypt-database-portability.mjs
COPY next.config.js ./
COPY tsconfig.json ./

# Copy startup script
COPY start.sh ./
RUN sed -i 's/\r$//' start.sh && chmod +x start.sh

# Create necessary directories
RUN mkdir -p /mnt/data/projects /mnt/data/checkpoints

EXPOSE 3000 3001

# Health check - check Next.js
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s \
  CMD wget --no-verbose --tries=1 --spider http://localhost:3000 || exit 1

# Start both services
CMD ["./start.sh"]
