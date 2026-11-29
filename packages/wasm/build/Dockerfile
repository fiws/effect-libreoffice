# Reproducible LibreOffice 26.8.3 Headless WebAssembly Builder
FROM ubuntu:24.04

ARG EMSDK_VERSION=4.0.10
ARG USER_ID=1000
ARG GROUP_ID=1000

ENV DEBIAN_FRONTEND=noninteractive \
    TZ=UTC \
    EMSDK=/opt/emsdk \
    EM_CACHE=/opt/emsdk/.emscripten_cache \
    CCACHE_DIR=/ccache \
    CCACHE_MAXSIZE=15G \
    PATH="/opt/emsdk:/opt/emsdk/upstream/emscripten:/opt/emsdk/upstream/bin:${PATH}"

RUN apt-get update && apt-get install -y --no-install-recommends \
    autoconf \
    automake \
    bison \
    build-essential \
    ca-certificates \
    ccache \
    cmake \
    curl \
    flex \
    gawk \
    gettext \
    git \
    gperf \
    libtool \
    m4 \
    make \
    nasm \
    ninja-build \
    patch \
    pkg-config \
    python3 \
    python3-dev \
    python3-setuptools \
    unzip \
    wget \
    xsltproc \
    xz-utils \
    zip \
    # Minimal host libraries required for LibreOffice's native cross-toolset phase
    libfontconfig1-dev \
    libfreetype6-dev \
    libicu-dev \
    libxml2-dev \
    libxslt1-dev \
    pkg-config \
    uuid-dev \
    zlib1g-dev \
    && curl -fsSL https://deb.nodesource.com/setup_24.x | bash - \
    && apt-get install -y --no-install-recommends nodejs \
    && apt-get clean \
    && rm -rf /var/lib/apt/lists/*

RUN (getent group "${GROUP_ID}" || groupadd -g "${GROUP_ID}" builder) \
    && (getent passwd "${USER_ID}" || useradd -m -u "${USER_ID}" -g "${GROUP_ID}" -s /bin/bash builder) \
    && mkdir -p /opt/emsdk /build /output /ccache /tarballs \
    && chown "${USER_ID}:${GROUP_ID}" /opt/emsdk /build /output /ccache /tarballs

USER ${USER_ID}:${GROUP_ID}

WORKDIR /opt/emsdk
RUN git clone --depth 1 https://github.com/emscripten-core/emsdk.git . \
    && ./emsdk install "${EMSDK_VERSION}" \
    && ./emsdk activate "${EMSDK_VERSION}" \
    && . ./emsdk_env.sh \
    && embuilder build sysroot libc libc++ libc++abi

WORKDIR /build
COPY --chown=${USER_ID}:${GROUP_ID} . /build/scripts/
RUN chmod +x /build/scripts/build-wasm.sh

VOLUME ["/output", "/ccache", "/tarballs"]

ENV WORK_DIR=/build/work \
    TARBALL_DIR=/tarballs \
    OUTPUT_DIR=/output

CMD ["/build/scripts/build-wasm.sh"]
