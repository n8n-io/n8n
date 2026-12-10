# Keep the version equal to NODE_VERSION in docker/docker-bake.hcl.
FROM node:26.14.0-bookworm-slim@sha256:c54438ba7af5c051f986abcbd084d07111a0c442343f3c27941806a4dddcb57c AS node

# The official Node.js binary needs libatomic.so.1
FROM node AS self-contained-node
RUN apt-get update \
    && apt-get install -y --no-install-recommends patchelf \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /volume
RUN mkdir bin lib \
    && cp /usr/local/bin/node bin/ \
    && cp -L "/usr/lib/$(uname -m)-linux-gnu/libatomic.so.1" lib/ \
    && patchelf --set-rpath '$ORIGIN/../lib' bin/node

FROM self-contained-node AS snapshot
WORKDIR /build
COPY --from=runtime snapshot-bundle.js .
RUN --network=none /volume/bin/node --snapshot-blob snapshot.blob --build-snapshot snapshot-bundle.js

FROM scratch AS volume
COPY runtimes.json /
COPY --from=self-contained-node /volume/ /
COPY --from=node /usr/local/LICENSE /licenses/node/
COPY --from=node /usr/share/doc/libatomic1/copyright /licenses/libatomic1/
COPY --from=runtime third-party-licenses.txt /licenses/code-runtime-js/
COPY --from=snapshot /build/snapshot.blob /

FROM debian:bookworm-slim@sha256:e67eeead736ff7bbe258ef088bff683635c561b1fcfefad0806c1df4ab49ce0e AS code-base
RUN mkdir -p /work /home/user && chown 1000:1000 /work /home/user
USER 1000:1000
WORKDIR /work
ENV HOME=/home/user

# Same conditions as in a code sandbox:
# - no Node.js
# - user 1000:1000
# - read-only volume
# - no network
FROM code-base AS smoke
COPY smoke.mjs smoke-task.json /smoke/
RUN --network=none --mount=type=bind,from=extracted-volume,target=/mnt/code-runtime \
    /mnt/code-runtime/bin/node /smoke/smoke.mjs
