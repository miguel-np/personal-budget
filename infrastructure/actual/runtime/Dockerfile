ARG ACTUAL_BASE=actualbudget/actual-server:26.10.0@sha256:24645e971da6bb1a1f953d6859e307a0b29be1e8b4130a35b3220c209b5b860c
FROM scratch AS patches
ADD --checksum=sha256:3d34c8aee6495b566848b8fcfc1a70daa2921a6d9626961f6379bba29b296e8a https://registry.npmjs.org/axios/-/axios-1.21.0.tgz /axios.tgz
ADD --checksum=sha256:d75e1e6a11587954da5e2f0e2b5c4b397a16d28cc2f7bdf64e9027fc2fe593ee https://registry.npmjs.org/http-cache-semantics/-/http-cache-semantics-4.3.0.tgz /http-cache-semantics.tgz

FROM ${ACTUAL_BASE}
ARG ACTUAL_BASE
LABEL org.opencontainers.image.base.name="${ACTUAL_BASE}"
# Keep the server, data paths and entrypoint intact. Never run package install scripts.
RUN --network=none --mount=type=bind,from=patches,source=/,target=/patches,readonly \
    --mount=type=bind,source=patch.sh,target=/patch.sh,readonly sh -eu /patch.sh
