# syntax=docker/dockerfile:1.7
# Two-layer image: deps (cached by package-lock hash) + app (standalone Next.js).
# Optional BUILD_NPM_REGISTRY points npm at an internal Nexus mirror.

ARG NODE_IMAGE=node:20-alpine
ARG BASE_IMAGE=

# ---------- deps ----------
FROM ${NODE_IMAGE} AS deps

ARG BUILD_NPM_REGISTRY=

WORKDIR /app

COPY package.json package-lock.json ./
RUN if [ -n "$BUILD_NPM_REGISTRY" ]; then npm config set registry "$BUILD_NPM_REGISTRY"; fi \
    && npm ci

# ---------- builder ----------
FROM ${BASE_IMAGE:-deps} AS builder

WORKDIR /app

ARG NEXT_PUBLIC_API_URL
ENV NEXT_PUBLIC_API_URL=${NEXT_PUBLIC_API_URL} \
    NEXT_TELEMETRY_DISABLED=1

COPY . .
RUN mkdir -p public && npm run build

# ---------- app ----------
FROM ${NODE_IMAGE} AS app

WORKDIR /app

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0

RUN addgroup -S -g 10001 appgroup \
    && adduser -S -u 10001 -G appgroup appuser

COPY --from=builder --chown=appuser:appgroup /app/public ./public
COPY --from=builder --chown=appuser:appgroup /app/.next/standalone ./
COPY --from=builder --chown=appuser:appgroup /app/.next/static ./.next/static

USER appuser

EXPOSE 3000

CMD ["node", "server.js"]
