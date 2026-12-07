# syntax=docker/dockerfile:1
# Backend image (api | worker | indexer, selected by PROCESS_TYPE). Build from the repo root:
#   docker build -f backend/Dockerfile -t wordplay-backend .

ARG NODE_IMAGE=node:26.13.1-slim@sha256:abe7e5a82b61a8ef67b315b85497c9e65173387ccf2f4a029248184b8e020be5

FROM ${NODE_IMAGE} AS build
# Node 26 no longer ships corepack: install the exact pnpm from package.json#packageManager.
RUN npm install -g --ignore-scripts pnpm@10.28.1
WORKDIR /repo

# Manifests first so the dependency layer is cached across source-only changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml .npmrc ./
COPY backend/package.json backend/
COPY shared/config/package.json shared/config/
COPY shared/schemas/package.json shared/schemas/
COPY shared/game-engine/package.json shared/game-engine/
COPY shared/contracts/package.json shared/contracts/
# Dev-only for backend (contract test); never reaches the runtime image.
COPY shared/api-client/package.json shared/api-client/
# .npmrc keeps ignore-scripts=true; the lockfile must match exactly.
RUN pnpm install --frozen-lockfile --filter "backend..."

COPY shared/config shared/config
COPY shared/schemas shared/schemas
COPY shared/game-engine shared/game-engine
COPY shared/contracts shared/contracts
COPY shared/api-client shared/api-client
COPY backend backend
# Build workspace dependencies first, then the backend (topological order).
RUN pnpm --filter "backend..." run build
# Standalone production tree: backend + built workspace packages + prod node_modules only.
RUN pnpm --filter backend deploy --legacy --prod /out

FROM ${NODE_IMAGE} AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out/package.json ./
COPY --from=build --chown=node:node /out/node_modules ./node_modules
COPY --from=build --chown=node:node /out/dist ./dist
USER node
# Render injects PORT; config validates every variable at boot and exits on error.
CMD ["node", "dist/server.js"]
