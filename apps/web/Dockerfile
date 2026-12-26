FROM node:22-bookworm-slim AS build
WORKDIR /workspace
COPY apps/web/package.json ./apps/web/package.json
WORKDIR /workspace/apps/web
RUN npm install --no-audit --no-fund
COPY apps/web/ ./
COPY apps/sync-client/ /workspace/apps/sync-client/
ENV NEXT_TELEMETRY_DISABLED=1
RUN npm run build && npm prune --omit=dev && npm cache clean --force

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV HOSTNAME=0.0.0.0
WORKDIR /workspace/apps/web
COPY --from=build --chown=node:node /workspace/apps/web ./
USER node
EXPOSE 3000
CMD ["npm", "run", "start"]
