# syntax=docker/dockerfile:1

# Murmur's notification forwarder (README.md), built from this folder:
#   docker build -t murmur-push push
# The same base images and pins as Murmur's own Dockerfile: move them together.
# No dependencies, and Node 22.18+ runs TypeScript natively, so the image is
# plain Alpine with the node binary (and the two C++ runtime libraries it
# links) and the forwarder's four .ts files. Nothing installs at runtime and
# nothing is written: it keeps nothing.

FROM node:22-alpine3.24@sha256:c61d3350ca158f233d0089b94230c2225bbad04cf25d7c7b9f7dd1a113ff8a75 AS node

FROM alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
# Alpine fixes newer than the digest above, as in Murmur's own: delete this
# when the digest moves past them.
RUN apk add --no-cache --upgrade \
      'busybox>=1.37.0-r32' 'busybox-binsh>=1.37.0-r32' 'ssl_client>=1.37.0-r32' \
      'libcrypto3>=3.5.10-r0' 'libssl3>=3.5.10-r0'
COPY --from=node /usr/lib/libstdc++.so.6 /usr/lib/libgcc_s.so.1 /usr/lib/
COPY --from=node /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY index.ts forwarder.ts apns.ts fcm.ts ./

# The Apple key and its ids, and Google's service account key, come from the environment (README.md).
ENV NODE_ENV=production \
    PORT=8080
USER 1000:1000
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD wget -qO- "http://127.0.0.1:${PORT}/" || exit 1
CMD ["node", "index.ts"]
