# syntax=docker/dockerfile:1

# Base images are pinned by digest so a tag rebuilds the same bytes; move them
# by hand when the Security workflow says one is missing a fix. When Alpine has
# a fix that no alpine:3.24 digest has yet, the runtime stage raises that
# package until one does. The runtime stage's Alpine release must stay the one
# the Node image is built on (3.24).

# ── Build ───────────────────────────────────────────────────────────────────
# The web build is platform-independent, so it always runs natively on the
# build machine (no emulation when cross-building arm64/amd64).
FROM --platform=$BUILDPLATFORM node:22-alpine3.24@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS build
# An empty folder for the runtime stage's /data, which it copies in.
RUN mkdir /data
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# The Node binary for the target platform, and the one thing the server loads
# that's built per platform: the library Anywhere runs on (server/anywhere-iroh.ts).
# Its binary is chosen for the machine npm runs on, and the build stage runs on
# the build machine, so it's fetched here, where that machine is the target
# (Alpine: the musl build). npm ci takes exactly what package-lock.json names,
# checked against its hashes; of what it installs, only node_modules/@number0
# goes into the image.
FROM node:22-alpine3.24@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a AS node
WORKDIR /anywhere
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund

# ── Runtime ─────────────────────────────────────────────────────────────────
# The server has no dependencies but one optional library, for Anywhere alone,
# and Node 22.18+ runs TypeScript natively, so the image is plain Alpine with
# the node binary (and the two C++ runtime libraries it links, which that
# library's binary links too), the server's .ts files, the shared/ ones it
# imports, that library and the static build. No npm, npx, corepack or yarn:
# nothing installs at runtime.
FROM alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
# Alpine fixes newer than the digest above: Docker rebuilds alpine:3.24 at
# Alpine's point releases, and fixes land in between. Delete this when the
# digest moves past them. It's the stage's one command: the rest only copies
# files, and release.yml runs it under QEMU for arm64.
RUN apk add --no-cache --upgrade \
      'busybox>=1.37.0-r32' 'busybox-binsh>=1.37.0-r32' 'ssl_client>=1.37.0-r32' \
      'libcrypto3>=3.5.10-r0' 'libssl3>=3.5.10-r0'
COPY --from=node /usr/lib/libstdc++.so.6 /usr/lib/libgcc_s.so.1 /usr/lib/
COPY --from=node /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY server ./server
COPY shared ./shared
# Without it the server runs just the same, and says Anywhere isn't available.
COPY --from=node /anywhere/node_modules/@number0 ./node_modules/@number0
# MIT asks for these notices to travel with every copy, and the bundle in
# dist/ contains the vendored Hermes client.
COPY LICENSE ./LICENSE
COPY src/hermes/vendor/LICENSE ./licenses/hermes-agent.LICENSE

# HERMES_URL is left unset so the app asks where agents live on first run: the
# built-in Hermes (MURMUR_BUILTIN_HERMES_URL, set by docker-compose.yml and the
# umbrelOS compose) or one Murmur finds or is given.
ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data
# Owner-only, like the 0600 murmur.json inside it: it can hold Hermes passwords.
COPY --from=build --chown=1000:1000 --chmod=700 /data /data
VOLUME /data
USER 1000:1000
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "server/index.ts"]
