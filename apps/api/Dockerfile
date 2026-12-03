# syntax=docker/dockerfile:1.7
# One image runs every backend process: api (default), worker, receiver, migrate, seed.
# Build from the repository root:  docker build -f apps/api/Dockerfile .

ARG NODE_VERSION=22-alpine

# ---- deps: full install (incl. dev deps) for compiling TypeScript ----
FROM node:${NODE_VERSION} AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace apps/api --include-workspace-root=false --no-audit --no-fund

# ---- build: compile to dist/ ----
FROM deps AS build
COPY apps/api apps/api
RUN npm run build --workspace apps/api

# ---- prod-deps: runtime dependencies only ----
FROM node:${NODE_VERSION} AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --workspace apps/api --include-workspace-root=false --omit=dev --no-audit --no-fund

# ---- runner: minimal, non-root ----
FROM node:${NODE_VERSION} AS runner
ENV NODE_ENV=production
WORKDIR /app
COPY --from=prod-deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/apps/api/dist ./apps/api/dist
COPY --chown=node:node apps/api/drizzle ./apps/api/drizzle
COPY --chown=node:node apps/api/package.json ./apps/api/package.json
WORKDIR /app/apps/api
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=5 \
  CMD wget -qO- http://127.0.0.1:4000/health >/dev/null || exit 1
CMD ["node", "dist/index.js"]
