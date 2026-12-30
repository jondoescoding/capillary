# The Blood toolchain, pinned, with the WebAssembly linker. Nothing is installed on the host.
FROM debian:trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends clang lld curl ca-certificates git python3 procps && rm -rf /var/lib/apt/lists/*
ARG BLOOD_VERSION=0.0.26
RUN curl -fsSL -o /tmp/install.sh https://raw.githubusercontent.com/anomalyco/blood/v${BLOOD_VERSION}/tools/install/install.sh && sh /tmp/install.sh --version ${BLOOD_VERSION}
ENV PATH=/root/.blood/bin:$PATH
WORKDIR /work
