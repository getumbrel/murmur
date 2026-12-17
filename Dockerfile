# syntax=docker/dockerfile:1

# Base images are pinned by digest so a tag rebuilds the same bytes; move them
# by hand when the Security workflow says one is missing a fix. When Alpine has
# a fix that no alpine:3.24 digest has yet, the runtime stage raises that
# package until one does. The runtime stage's Alpine release must stay the one
# the Node image is built on (3.24).

# ── Build ───────────────────────────────────────────────────────────────────
# The web build is platform-independent, so it always runs natively on the
# build machine (no emulation when cross-building arm64/amd64).
FROM --platform=$BUILDPLATFORM node:22-alpine3.24@sha256:c61d3350ca158f233d0089b94230c2225bbad04cf25d7c7b9f7dd1a113ff8a75 AS build
# An empty folder for the runtime stage's /data, which it copies in.
RUN mkdir /data
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

# The one thing the server loads that's built per platform: the library Anywhere
# runs on (server/anywhere-iroh.ts). Extracted natively on $BUILDPLATFORM using
# package-lock.json's resolved URLs and SHA-512 integrity hashes, pulling only
# @number0/iroh and the target Alpine musl binary (no dead -gnu binary and no
# slow QEMU npm ci).
FROM --platform=$BUILDPLATFORM node:22-alpine3.24@sha256:c61d3350ca158f233d0089b94230c2225bbad04cf25d7c7b9f7dd1a113ff8a75 AS iroh
ARG TARGETARCH
WORKDIR /anywhere
COPY package-lock.json ./
RUN node -e ' \
  const { execFileSync } = require("node:child_process"); \
  const { createHash } = require("node:crypto"); \
  const fs = require("node:fs"); \
  const os = require("node:os"); \
  const path = require("node:path"); \
  const lock = JSON.parse(fs.readFileSync("package-lock.json", "utf8")).packages; \
  const bin = { amd64: "iroh-linux-x64-musl", arm64: "iroh-linux-arm64-musl", arm: "iroh-linux-arm-musleabihf" }[process.env.TARGETARCH]; \
  const root = "/anywhere/node_modules/@number0"; \
  fs.mkdirSync(root, { recursive: true }); \
  if (!bin) process.exit(0); \
  (async () => { \
    for (const name of ["iroh", bin]) { \
      const entry = lock["node_modules/@number0/" + name]; \
      if (!entry || !entry.resolved || !entry.integrity || !entry.integrity.startsWith("sha512-")) { \
        throw new Error("Missing lockfile pin for @number0/" + name); \
      } \
      const res = await fetch(entry.resolved, { signal: AbortSignal.timeout(60_000) }); \
      if (!res.ok) throw new Error("Failed to fetch " + entry.resolved + ": " + res.status); \
      const bytes = Buffer.from(await res.arrayBuffer()); \
      const actual = "sha512-" + createHash("sha512").update(bytes).digest("base64"); \
      if (actual !== entry.integrity) throw new Error("Integrity mismatch for @number0/" + name); \
      const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "iroh-")); \
      try { \
        execFileSync("tar", ["-xzf", "-", "-C", tmp], { input: bytes }); \
        fs.renameSync(path.join(tmp, "package"), path.join(root, name)); \
      } finally { \
        fs.rmSync(tmp, { recursive: true, force: true }); \
      } \
    } \
  })().catch((err) => { console.error(err); process.exit(1); }); \
'

# The one package the server needs: @noble/hashes, for the sha256 that the
# server and the page both take from shared/live.ts. It's plain JavaScript, the
# same on every platform, fetched like iroh above: by package-lock.json's
# resolved URL, checked against its SHA-512 integrity hash.
FROM --platform=$BUILDPLATFORM node:22-alpine3.24@sha256:c61d3350ca158f233d0089b94230c2225bbad04cf25d7c7b9f7dd1a113ff8a75 AS hashes
WORKDIR /hashes
COPY package-lock.json ./
RUN node -e ' \
  const { execFileSync } = require("node:child_process"); \
  const { createHash } = require("node:crypto"); \
  const fs = require("node:fs"); \
  const os = require("node:os"); \
  const path = require("node:path"); \
  const entry = JSON.parse(fs.readFileSync("package-lock.json", "utf8")).packages["node_modules/@noble/hashes"]; \
  const root = "/hashes/node_modules/@noble"; \
  fs.mkdirSync(root, { recursive: true }); \
  (async () => { \
    if (!entry || !entry.resolved || !entry.integrity || !entry.integrity.startsWith("sha512-")) { \
      throw new Error("Missing lockfile pin for @noble/hashes"); \
    } \
    const res = await fetch(entry.resolved, { signal: AbortSignal.timeout(60_000) }); \
    if (!res.ok) throw new Error("Failed to fetch " + entry.resolved + ": " + res.status); \
    const bytes = Buffer.from(await res.arrayBuffer()); \
    const actual = "sha512-" + createHash("sha512").update(bytes).digest("base64"); \
    if (actual !== entry.integrity) throw new Error("Integrity mismatch for @noble/hashes"); \
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hashes-")); \
    try { \
      execFileSync("tar", ["-xzf", "-", "-C", tmp], { input: bytes }); \
      fs.renameSync(path.join(tmp, "package"), path.join(root, "hashes")); \
    } finally { \
      fs.rmSync(tmp, { recursive: true, force: true }); \
    } \
  })().catch((err) => { console.error(err); process.exit(1); }); \
'

# The Node binary and C++ runtime libraries for the target platform.
FROM node:22-alpine3.24@sha256:c61d3350ca158f233d0089b94230c2225bbad04cf25d7c7b9f7dd1a113ff8a75 AS node

# ── Runtime ─────────────────────────────────────────────────────────────────
# The server has one small dependency (@noble/hashes) and one optional library,
# for Anywhere alone, and Node 22.18+ runs TypeScript natively, so the image is
# plain Alpine with the node binary (and the two C++ runtime libraries it
# links, which that library's binary links too), the server's .ts files, the
# shared/ ones it imports, those two packages and the static build. No npm,
# npx, corepack or yarn: nothing installs at runtime.
FROM alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
# Alpine fixes newer than the digest above: Docker rebuilds alpine:3.24 at
# Alpine's point releases, and fixes land in between. Delete this when the
# digest moves past them. It's the stage's one command: the rest only copies
# files, and release.yml runs it under QEMU for arm64. busybox has no floor
# while Alpine's aarch64 builds lag its x86_64 ones, so each takes the newest
# its repo has: put the floor back at 1.37.0-r35 once aarch64 has that.
RUN apk add --no-cache --upgrade busybox busybox-binsh ssl_client \
      'libcrypto3>=3.5.10-r0' 'libssl3>=3.5.10-r0'
COPY --from=node /usr/lib/libstdc++.so.6 /usr/lib/libgcc_s.so.1 /usr/lib/
COPY --from=node /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY --from=build /app/dist ./dist
COPY server ./server
COPY shared ./shared
COPY --from=hashes /hashes/node_modules/@noble ./node_modules/@noble
# Without it the server runs just the same, and says Anywhere isn't available.
COPY --from=iroh /anywhere/node_modules/@number0 ./node_modules/@number0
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
