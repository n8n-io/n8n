# check=skip=InvalidDefaultArgInFrom
# Bake selects alpine, debian or distroless. Debian and distroless share the
# same glibc builders. Only the extendable Debian image needs npm-runtime.
ARG NODE_IMAGE
ARG PYTHON_IMAGE
ARG ALPINE_IMAGE
ARG RUNTIME_IMAGE
ARG DISTROLESS_BASE_IMAGE

<<<<<<< HEAD
# ==============================================================================
# STAGE 1: JavaScript runner (@n8n/task-runner) artifact from CI
# ==============================================================================
FROM ${NODE_IMAGE} AS javascript-runner-builder
COPY ./dist/task-runner-javascript /app/task-runner-javascript

WORKDIR /app/task-runner-javascript

# Pin pnpm to the repo's packageManager version. `pnpm deploy` drops the
# packageManager field from the deployed package.json, so nothing else here pins it.
ARG PNPM_VERSION
RUN npm i -g "pnpm@${PNPM_VERSION}"

# Remove `catalog` and `workspace` references from package.json to allow `pnpm add` in extended images
=======
FROM ${NODE_IMAGE} AS node-source
FROM node-source AS pnpm-builder
# pnpm deploy drops the packageManager field. Match the root package.json.
ARG PNPM_VERSION=12.4.2
RUN npm i -g "pnpm@${PNPM_VERSION}"

FROM pnpm-builder AS javascript-runner-builder
COPY ./dist/task-runner-javascript /app/task-runner-javascript
WORKDIR /app/task-runner-javascript

# Remove workspace references so derived images can use pnpm add.
>>>>>>> 0f4aa78cb (build: Use n8n runtime bases for Alpine and Debian (#47816))
RUN node -e "const pkg = require('./package.json'); \
    for (const [name, version] of Object.entries(pkg.dependencies)) { \
        if (version.startsWith('catalog:') || version.startsWith('workspace:')) delete pkg.dependencies[name]; \
    } \
    delete pkg.devDependencies; \
    require('fs').writeFileSync('./package.json', JSON.stringify(pkg, null, 2));"

# Keep moment for existing workflows. The host install checks the release age
# of the deployed dependencies before pnpm resolves them again here.
RUN rm -f node_modules/.modules.yaml && \
    pnpm add moment@2.31.0 --save-prod --no-lockfile --config.minimum-release-age=0

# Use the native binary that the expression runtime loads on this platform.
RUN node -e "const { createRequire } = require('node:module'); \
    const workflow = createRequire(require.resolve('n8n-workflow')); \
    const ivm = createRequire(workflow.resolve('@n8n/expression-runtime'))('isolated-vm'); \
    new ivm.Isolate().createContextSync().evalSync('1 + 1');"

# Download uv without adding a downloader to the Python image.
FROM ${ALPINE_IMAGE} AS uv-downloader
ARG TARGETPLATFORM
ARG UV_VERSION
ARG UV_LIBC=musl
RUN set -eu; \
    case "$TARGETPLATFORM" in \
        linux/amd64) arch=x86_64 ;; \
        linux/arm64) arch=aarch64 ;; \
        *) echo "Unsupported platform: $TARGETPLATFORM" >&2; exit 1 ;; \
    esac; \
    name="uv-${arch}-unknown-linux-${UV_LIBC}"; \
    url="https://github.com/astral-sh/uv/releases/download/${UV_VERSION}"; \
    wget -q "$url/$name.tar.gz" "$url/$name.tar.gz.sha256"; \
    sha256sum -c "$name.tar.gz.sha256"; \
    tar -xzf "$name.tar.gz"; \
    install -m 0755 "$name/uv" /usr/local/bin/uv

FROM ${PYTHON_IMAGE} AS python-runner-builder
COPY --from=uv-downloader /usr/local/bin/uv /usr/local/bin/uv
WORKDIR /app/task-runner-python
COPY packages/@n8n/task-runner-python/pyproject.toml \
     packages/@n8n/task-runner-python/uv.lock** \
     packages/@n8n/task-runner-python/.python-version** \
     ./
RUN uv venv && uv sync --frozen --no-editable --no-install-project --no-dev --all-extras
COPY packages/@n8n/task-runner-python/ ./
RUN uv sync --frozen --no-dev --all-extras --no-editable && \
    uv pip install . && rm -rf src

FROM ${ALPINE_IMAGE} AS launcher-downloader
ARG TARGETPLATFORM
ARG LAUNCHER_VERSION=1.6.2
RUN set -eu; \
    case "$TARGETPLATFORM" in \
        linux/amd64|linux/arm64) arch=${TARGETPLATFORM#linux/} ;; \
        *) echo "Unsupported platform: $TARGETPLATFORM" >&2; exit 1 ;; \
    esac; \
    archive="task-runner-launcher-${LAUNCHER_VERSION}-linux-${arch}.tar.gz"; \
    url="https://github.com/n8n-io/task-runner-launcher/releases/download/${LAUNCHER_VERSION}"; \
    wget -q "$url/$archive" "$url/$archive.sha256"; \
    echo "$(cat "$archive.sha256")  $archive" | sha256sum -c -; \
    mkdir /launcher-bin; \
    tar -xzf "$archive" -C /launcher-bin

<<<<<<< HEAD
# ==============================================================================
# STAGE 4: Node alpine base for JS task runner
# ==============================================================================
FROM ${NODE_IMAGE} AS node-alpine
ARG PNPM_VERSION
RUN npm i -g "pnpm@${PNPM_VERSION}"

# ==============================================================================
# STAGE 5: Runtime
# ==============================================================================
FROM ${PYTHON_IMAGE} AS runtime
ARG N8N_VERSION=snapshot
ARG N8N_RELEASE_TYPE=dev

ENV NODE_ENV=production \
    N8N_RELEASE_TYPE=${N8N_RELEASE_TYPE} \
    SHELL=/bin/sh

# Bring `uv` over from python-runner-builder, to make the image easier to extend
COPY --from=python-runner-builder /usr/local/bin/uv /usr/local/bin/uv

# Bring node over from node-alpine
COPY --from=node-alpine /usr/local/bin/node /usr/local/bin/node

# libstdc++ and libatomic are required by Node
# libc6-compat is required by task-runner-launcher
# uv installs extra Python packages, so the runtime does not need pip.
=======
# Alpine: keep the Python image and the tools to extend both runners.
FROM ${PYTHON_IMAGE} AS alpine
>>>>>>> 0f4aa78cb (build: Use n8n runtime bases for Alpine and Debian (#47816))
RUN apk add --no-cache ca-certificates tini libstdc++ libatomic libc6-compat && \
    python -m pip uninstall --yes pip && apk del apk-tools && \
    addgroup -g 1000 -S runner && adduser -u 1000 -S -G runner -h /home/runner -D runner
COPY --from=node-source /usr/local/bin/node /usr/local/bin/node
COPY --from=pnpm-builder /usr/local/lib/node_modules/pnpm/pnpm /usr/local/bin/pnpm
COPY --from=uv-downloader /usr/local/bin/uv /usr/local/bin/uv
COPY --from=launcher-downloader /launcher-bin/* /usr/local/bin/
COPY --from=python-runner-builder --chown=0:0 /app/task-runner-python /opt/runners/task-runner-python
COPY --from=javascript-runner-builder --chown=0:0 /app/task-runner-javascript /opt/runners/task-runner-javascript
COPY docker/images/runners/n8n-task-runners.json /etc/n8n-task-runners.json

WORKDIR /home/runner
USER runner
EXPOSE 5680/tcp
ENTRYPOINT ["tini", "--", "/usr/local/bin/task-runner-launcher"]
CMD ["javascript", "python"]
ARG N8N_VERSION=snapshot
ARG N8N_RELEASE_TYPE=dev
ENV NODE_ENV=production N8N_RELEASE_TYPE=${N8N_RELEASE_TYPE} SHELL=/bin/sh
LABEL org.opencontainers.image.title="n8n task runners" \
      org.opencontainers.image.description="Sidecar image providing n8n task runners for JavaScript and Python code execution" \
      org.opencontainers.image.source="https://github.com/n8n-io/n8n" \
      org.opencontainers.image.url="https://n8n.io" \
      org.opencontainers.image.version="${N8N_VERSION}"

# Both Debian runtimes use the same interpreters. Keep them independent of
# changes to the runner source code and its dependencies.
FROM node-source AS debian-node
RUN apt-get update && apt-get install -y --no-install-recommends binutils && \
    strip --strip-unneeded /usr/local/bin/node && node --version

FROM ${PYTHON_IMAGE} AS debian-python
RUN python -m pip uninstall --yes pip

# Debian: use the app base for glibc and libaio. Keep pnpm and uv for extensions.
FROM ${RUNTIME_IMAGE:-scratch} AS debian
ARG PYTHON_VERSION
COPY --from=debian-node /usr/local/bin/node /usr/bin/node
COPY --from=npm-runtime /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/npm
# Remove the old npm paths until the runtime pin no longer includes npm.
RUN rm -f /usr/bin/npm /usr/bin/npx && rm -rf /usr/lib/nodejs/npm && \
    mkdir -p /usr/local/bin && \
    ln -sf /usr/bin/node /usr/local/bin/node && \
    ln -sf ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm && \
    ln -sf ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx
COPY --from=debian-python /usr/local/bin/python${PYTHON_VERSION} /usr/local/bin/
COPY --from=debian-python /usr/local/lib/python${PYTHON_VERSION} /usr/local/lib/python${PYTHON_VERSION}
COPY --from=debian-python /usr/local/lib/libpython${PYTHON_VERSION}.so.1.0 /usr/local/lib/
RUN ldconfig && ln -s "python${PYTHON_VERSION}" /usr/local/bin/python3 && \
    usermod -l runner -d /home/runner -m node && groupmod -n runner node
COPY --from=pnpm-builder /usr/local/lib/node_modules/pnpm/pnpm /usr/local/bin/pnpm
COPY --from=uv-downloader /usr/local/bin/uv /usr/local/bin/uv
COPY --from=launcher-downloader /launcher-bin/* /usr/local/bin/
COPY --from=python-runner-builder --chown=0:0 /app/task-runner-python /opt/runners/task-runner-python
COPY --from=javascript-runner-builder --chown=0:0 /app/task-runner-javascript /opt/runners/task-runner-javascript
COPY docker/images/runners/n8n-task-runners.json /etc/n8n-task-runners.json

WORKDIR /home/runner
USER runner
EXPOSE 5680/tcp
ENTRYPOINT ["tini", "--", "/usr/local/bin/task-runner-launcher"]
CMD ["javascript", "python"]
ARG N8N_VERSION=snapshot
ARG N8N_RELEASE_TYPE=dev
ENV NODE_ENV=production N8N_RELEASE_TYPE=${N8N_RELEASE_TYPE} SHELL=/bin/sh
LABEL org.opencontainers.image.title="n8n task runners" \
      org.opencontainers.image.description="Sidecar image providing n8n task runners for JavaScript and Python code execution (Debian glibc variant)" \
      org.opencontainers.image.source="https://github.com/n8n-io/n8n" \
      org.opencontainers.image.url="https://n8n.io" \
      org.opencontainers.image.version="${N8N_VERSION}"

FROM ${DISTROLESS_BASE_IMAGE:-scratch} AS distroless-base
FROM ${PYTHON_IMAGE} AS runtime-libs
# Keep the loader, libc, OpenSSL and other libraries in distroless. Check the
# SONAME before resolving links: the base can have a newer patch version.
RUN --mount=from=distroless-base,target=/base --mount=from=node-source,target=/node <<'EOF'
set -eu
libdir=usr/lib/$(python -c 'import sysconfig; print(sysconfig.get_config_var("MULTIARCH"))')
status=/staged/var/lib/dpkg/status.d
mkdir -p "$status"

stage_library() {
    root=$1
    link=$libdir/$2
    if [ -e "/base/$link" ] || [ -L "/base/$link" ]; then return; fi

    cd "$root"
    file=$(realpath --relative-to=. "$link")
    owner=$(dpkg-query --root="$root" -S "/$file")
    package=${owner%%:*}
    test ! -e "/base/var/lib/dpkg/status.d/$package"
    cp -a --parents "$file" /staged/
    if [ -L "$link" ]; then cp -a --parents "$link" /staged/; fi

    # Use the source package record and only the checksums of files we ship.
    dpkg-query --root="$root" -s "$package" > "$status/$package"
    dpkg-query --root="$root" --control-show "$package" md5sums | grep -F "  $file" >> "$status/$package.md5sums"
}

# Include the libraries that Python loads only when it imports an extension.
ldd /usr/local/bin/python /usr/local/lib/python*/lib-dynload/*.so > /tmp/python-libs
awk '$2 == "=>" && $3 ~ /-linux-gnu\// { print $1 }' /tmp/python-libs | sort -u | while read -r name; do
    stage_library / "$name"
done
stage_library /node libatomic.so.1
cd /staged
md5sum -c "$status"/*.md5sums
EOF

# Distroless: copy only runtime files. No shell or package managers.
FROM distroless-base AS distroless
ARG PYTHON_VERSION
COPY --from=runtime-libs /staged/ /
COPY --from=debian-node /usr/local/bin/node /usr/local/bin/node
COPY --from=debian-python /usr/local/bin/python${PYTHON_VERSION} /usr/local/bin/
COPY --from=debian-python /usr/local/lib/python${PYTHON_VERSION} /usr/local/lib/python${PYTHON_VERSION}
COPY --from=debian-python /usr/local/lib/libpython${PYTHON_VERSION}.so.1.0 /usr/local/lib/
COPY --from=launcher-downloader /launcher-bin/* /usr/local/bin/
COPY --from=python-runner-builder --chown=0:0 /app/task-runner-python /opt/runners/task-runner-python
COPY --from=javascript-runner-builder --chown=0:0 /app/task-runner-javascript /opt/runners/task-runner-javascript
COPY docker/images/runners/n8n-task-runners.json /etc/n8n-task-runners.json

WORKDIR /home/runner
USER 65532:65532
EXPOSE 5680/tcp
ENTRYPOINT ["/usr/local/bin/task-runner-launcher"]
CMD ["javascript", "python"]
ARG N8N_VERSION=snapshot
ARG N8N_RELEASE_TYPE=dev
ENV NODE_ENV=production N8N_RELEASE_TYPE=${N8N_RELEASE_TYPE} HOME=/home/runner
LABEL org.opencontainers.image.title="n8n task runners (distroless)" \
      org.opencontainers.image.description="Distroless sidecar image providing n8n task runners for JavaScript and Python code execution" \
      org.opencontainers.image.source="https://github.com/n8n-io/n8n" \
      org.opencontainers.image.url="https://n8n.io" \
      org.opencontainers.image.version="${N8N_VERSION}"
