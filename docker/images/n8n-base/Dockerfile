# check=skip=InvalidDefaultArgInFrom
# The app and runner stages supply Node. Both bases build without app artifacts.
ARG ALPINE_IMAGE
ARG DEBIAN_IMAGE

# Both distributions use the same font files. Do not ship the installer.
FROM --platform=$BUILDPLATFORM ${ALPINE_IMAGE} AS fonts
RUN apk add --no-cache msttcorefonts-installer && \
    update-ms-fonts && \
    find /usr/share/fonts/truetype/msttcorefonts/ -type l -exec unlink {} \; && \
    test -s /usr/share/fonts/truetype/msttcorefonts/Arial.ttf

# Keep the existing Alpine CLIs without installing a second Node.
FROM --platform=$BUILDPLATFORM ${ALPINE_IMAGE} AS alpine-tools
WORKDIR /tools
RUN set -eu; \
    wget -O yarn.tgz https://registry.npmjs.org/yarn/-/yarn-1.22.22.tgz; \
    wget -O corepack.tgz https://registry.npmjs.org/corepack/-/corepack-0.37.0.tgz; \
    echo 'a6b2f7906b721bba3d67d4aff083df04dad64c399707841b7acf00f6b133b7ac24255f2652fa22ae3534329dc6180534e98d17432037ff6fd140556e2bb3137e  yarn.tgz' | sha512sum -c -; \
    echo '514c0655b4f1ef3deda2b51d2625ee957ca16d4e53d4a0a95da984e6897408ea0ed7bf9bae97f6ea3cb97a166f1b42e8e2d8f6291235fdcee8424858196ad38b  corepack.tgz' | sha512sum -c -; \
    for tool in yarn corepack; do \
        mkdir -p modules/$tool; \
        tar -xzf $tool.tgz --strip-components=1 -C modules/$tool; \
    done

FROM ${ALPINE_IMAGE} AS alpine-root
# Inherited packages with a fix, as pkg>=version (see ALPINE_UPGRADES in docker-bake.hcl).
ARG ALPINE_UPGRADES
COPY --from=alpine-tools /tools/modules/ /usr/share/node_modules/
RUN apk add --no-cache ca-certificates git openssh-client-default tini tzdata \
        gcompat libstdc++ librdkafka && \
    if [ -n "$ALPINE_UPGRADES" ]; then apk add --no-cache --upgrade $ALPINE_UPGRADES; fi && \
    addgroup -g 1000 node && adduser -D -g node -u 1000 -G node node && chmod 0755 /home/node && \
    ln -s /usr/share/node_modules/yarn/bin/yarn /usr/bin/yarn && \
    ln -s /usr/share/node_modules/yarn/bin/yarn /usr/bin/yarnpkg && \
    ln -s /usr/share/node_modules/corepack/dist/corepack.js /usr/bin/corepack && \
    apk del --no-network apk-tools && test -s /lib/apk/db/installed

# The Alpine target does not take a Debian pin.
FROM ${DEBIAN_IMAGE:-scratch} AS debian-root
# Every apt command reads snapshot.debian.org at DEBIAN_SNAPSHOT, so the same
# commit installs the same packages (see docker-bake.hcl). DEBIAN_UPGRADES lists
# the inherited packages with a fix, as pkg=version.
ARG DEBIAN_SNAPSHOT
ARG DEBIAN_UPGRADES
RUN set -eu; \
    test -n "$DEBIAN_SNAPSHOT"; \
    # The image has no CA certificates yet. apt checks the signature of each Release file.
    sed -i -E "s#^URIs: http://deb.debian.org/(debian|debian-security)\$#URIs: http://snapshot.debian.org/archive/\1/${DEBIAN_SNAPSHOT}#" \
        /etc/apt/sources.list.d/debian.sources; \
    test "$(grep -c '^URIs: http://snapshot.debian.org/archive/' /etc/apt/sources.list.d/debian.sources)" = 2; \
    # A snapshot can be past Valid-Until. A failed download stops the build.
    apt-get -o Acquire::Check-Valid-Until=false -o APT::Update::Error-Mode=any update; \
    if [ -n "$DEBIAN_UPGRADES" ]; then \
        apt-get install -y --no-install-recommends --only-upgrade $DEBIAN_UPGRADES; \
    fi; \
    apt-get install -y --no-install-recommends \
        ca-certificates git openssh-client tini tzdata tar gzip graphicsmagick \
        libaio1t64 libatomic1 libstdc++6 libsasl2-2 libssl3t64 liblz4-1 libzstd1 libxxhash0 zlib1g \
        libffi8 libgdbm6t64 libsqlite3-0 locales; \
    # Keep the shell and text handling of the released Debian images.
    localedef --no-archive -i en_US -f UTF-8 /tmp/en_US.utf8; \
    apt-get purge -y locales libc-l10n; \
    mv /tmp/en_US.utf8 /usr/lib/locale/; \
    for f in /usr/lib/*-linux-gnu/libaio.so.1t64; do ln -s "$(basename "$f")" "${f%t64}"; done; \
    groupadd -g 1000 node; useradd -m -c node -u 1000 -g node -s /bin/sh node; chmod 0755 /home/node; \
    # Keep perl-base for c_rehash and the package inventory for scanners.
    dpkg --purge --force-remove-essential --force-depends \
        perl perl-modules-5.40 libperl5.40 liberror-perl apt sqv debian-archive-keyring libapt-pkg7.0; \
    dpkg --purge --force-remove-essential --force-depends dpkg; \
    ln -sf bash /bin/sh; \
    rm -rf /var/lib/apt /var/cache/apt /etc/apt /var/log/* /tmp/*; \
    find /usr -type f \( -perm -4000 -o -perm -2000 \) -exec chmod ug-s {} +; \
    test -s /var/lib/dpkg/status

# Copy the installed files only. No deleted package payloads in lower layers.
FROM scratch AS runtime
COPY --from=fonts /usr/share/fonts/truetype/msttcorefonts /usr/share/fonts/truetype/msttcorefonts
ARG NODE_VERSION
ENV NODE_VERSION=${NODE_VERSION} NODE_PATH=/usr/local/lib/node_modules NPM_CONFIG_UPDATE_NOTIFIER=false
WORKDIR /home/node
EXPOSE 5678/tcp

FROM runtime AS alpine
COPY --from=alpine-root / /

FROM runtime AS debian
COPY --from=debian-root / /
ENV NPM_CONFIG_PREFIX=/usr/local
ENV LANG=en_US.UTF-8 LANGUAGE=en_US:en LC_ALL=en_US.UTF-8
