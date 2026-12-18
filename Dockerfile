# syntax=docker/dockerfile:1
FROM node:24-trixie-slim AS deps
WORKDIR /nido
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/ui/package.json packages/ui/
COPY apps/server/package.json apps/server/
COPY apps/dashboard/package.json apps/dashboard/
COPY apps/control/package.json apps/control/
COPY apps/photos/package.json apps/photos/
COPY apps/files/package.json apps/files/
COPY apps/media/package.json apps/media/
COPY apps/admin/package.json apps/admin/

FROM deps AS web
# Keine Install-Skripte: Electron und Co. braucht der Server nicht
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build

FROM deps AS prod
RUN npm ci --ignore-scripts --omit=dev -w @nido/server

FROM node:24-trixie-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends wireguard-tools iproute2 tini \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /nido
ENV NODE_ENV=production NIDO_DATA=/data
COPY --from=prod /nido/node_modules node_modules
COPY package.json ./
COPY packages/shared packages/shared
COPY apps/server apps/server
COPY plugins plugins
COPY --from=web /nido/apps/dashboard/dist apps/dashboard/dist
COPY --from=web /nido/apps/control/dist apps/control/dist
COPY --from=web /nido/apps/photos/dist apps/photos/dist
COPY --from=web /nido/apps/files/dist apps/files/dist
COPY --from=web /nido/apps/media/dist apps/media/dist
COPY --from=web /nido/apps/admin/dist apps/admin/dist
VOLUME /data
EXPOSE 8080 8443 51820/udp
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.NIDO_PORT||8080)+'/api/info').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["tini", "--"]
CMD ["node", "apps/server/src/main.ts"]
