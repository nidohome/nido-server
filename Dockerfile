# syntax=docker/dockerfile:1
FROM node:24-trixie-slim AS deps
WORKDIR /nido
COPY package.json package-lock.json ./
COPY packages/shared/package.json packages/shared/
COPY packages/ui/package.json packages/ui/
COPY server/package.json server/
COPY admin/package.json admin/

FROM deps AS web
RUN npm ci --ignore-scripts
COPY . .
RUN npm run build

FROM deps AS prod
RUN npm ci --ignore-scripts --omit=dev -w @nido/server

# Für den Zugriff von unterwegs ohne Portfreigabe. Läuft nur, wenn man es in der Verwaltung einschaltet.
FROM tailscale/tailscale:stable AS tailscale

FROM node:24-trixie-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends wireguard-tools iproute2 iptables tini libgomp1 libcurl4t64 \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /nido
ENV NODE_ENV=production NIDO_DATA=/data
COPY --from=tailscale /usr/local/bin/tailscale /usr/local/bin/tailscaled /usr/local/bin/
COPY --from=prod /nido/node_modules node_modules
COPY package.json LICENSE ./
COPY packages/shared packages/shared
COPY server server
COPY lang lang
# Repo nido-plugins, kommt als zweiter Build-Kontext dazu (siehe deploy/bauen.yml)
COPY --from=plugins . plugins
# Repo nido-themes, ebenfalls als zweiter Build-Kontext
COPY --from=themes . themes
# Dashboard, Photos, Files, Media und Control, fertig gebaut in nido-app-desktop (npm run web)
COPY --from=webapps . web
# Holt sich deploy/install.sh beim Installieren aus dem Image
COPY deploy/docker-compose.yml deploy/docker-compose.yml
COPY --from=web /nido/admin/dist admin/dist
VOLUME /data
EXPOSE 8080 8443 8444 51820/udp
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.NIDO_PORT||8080)+'/api/info').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
ENTRYPOINT ["tini", "--"]
CMD ["node", "server/src/main.ts"]
