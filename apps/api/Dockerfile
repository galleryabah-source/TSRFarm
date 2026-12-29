# Build context: repository root.
# Both stages are pinned to the verified OCI index; the lock records the selected platform manifest.
FROM docker.io/library/node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS build
WORKDIR /workspace
ARG SOURCE_COMMIT_SHA
ARG SOURCE_TREE_SHA
ARG ENGINE_VERSION=a3-engine-v1
ENV NPM_VERSION=10.9.4
RUN npm install --global npm@10.9.4 --ignore-scripts --no-audit --no-fund \
 && test "$(npm --version)" = "$NPM_VERSION"
COPY apps/api/package.json apps/api/package-lock.json ./apps/api/
RUN npm ci --prefix apps/api --ignore-scripts --no-audit --no-fund
COPY apps/api ./apps/api
COPY release/plant-analysis-runtime-contract.json ./release/plant-analysis-runtime-contract.json
COPY release/base-images.lock.json ./release/base-images.lock.json
COPY scripts/release/generate-build-info.mjs ./scripts/release/generate-build-info.mjs
RUN npm run build --prefix apps/api \
 && SOURCE_COMMIT_SHA="$SOURCE_COMMIT_SHA" SOURCE_TREE_SHA="$SOURCE_TREE_SHA" \
    ENGINE_VERSION="$ENGINE_VERSION" NPM_VERSION="$NPM_VERSION" \
    node scripts/release/generate-build-info.mjs

FROM docker.io/library/node:22.24.0-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS runtime
WORKDIR /app
ARG SOURCE_COMMIT_SHA
ARG ENGINE_VERSION=a3-engine-v1
ARG RUNTIME_CONTRACT_SHA256
ARG DEPENDENCY_LOCK_SHA256
ARG BASE_IMAGE_LOCK_SHA256
ARG BASE_IMAGE_INDEX_DIGEST
ARG BASE_IMAGE_PLATFORM=linux/amd64
ARG BASE_IMAGE_PLATFORM_MANIFEST_DIGEST
ENV NODE_ENV=production
ENV HOST=0.0.0.0
ENV PORT=8080
ENV TZ=Asia/Jakarta
RUN npm install --global npm@10.9.4 --ignore-scripts --no-audit --no-fund \
 && test "$(npm --version)" = "10.9.4"
COPY apps/api/package.json apps/api/package-lock.json ./apps/api/
RUN npm ci --prefix apps/api --omit=dev --ignore-scripts --no-audit --no-fund \
 && npm cache clean --force
COPY --from=build /workspace/apps/api/dist ./apps/api/dist
COPY --from=build --chown=node:node /workspace/build-info.json ./build-info.json
COPY --from=build --chown=node:node /workspace/release/base-images.lock.json ./base-images.lock.json
LABEL org.opencontainers.image.revision="$SOURCE_COMMIT_SHA" \
      io.tsrfarm.plant-analysis.engine-version="$ENGINE_VERSION" \
      io.tsrfarm.plant-analysis.runtime-contract-sha256="$RUNTIME_CONTRACT_SHA256" \
      io.tsrfarm.plant-analysis.dependency-lock-sha256="$DEPENDENCY_LOCK_SHA256" \
      io.tsrfarm.plant-analysis.base-image-lock-sha256="$BASE_IMAGE_LOCK_SHA256" \
      io.tsrfarm.plant-analysis.base-image-index-digest="$BASE_IMAGE_INDEX_DIGEST" \
      io.tsrfarm.plant-analysis.base-image-platform="$BASE_IMAGE_PLATFORM" \
      io.tsrfarm.plant-analysis.base-image-platform-manifest-digest="$BASE_IMAGE_PLATFORM_MANIFEST_DIGEST"
USER node
EXPOSE 8080
CMD ["node", "apps/api/dist/server.js"]
