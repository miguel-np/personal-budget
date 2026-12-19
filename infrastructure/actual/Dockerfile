FROM actualbudget/actual-server:26.12.0@sha256:8d54b6672b0f006b24280899baa16feb84f68b4e79b14040aaaed4227ebe3316 AS actual

RUN --network=none --mount=type=bind,source=node_modules,target=/patches,readonly \
    for dependency in cross-spawn glob minimatch semver tar; do \
      test -f "/app/node_modules/$dependency/package.json" && \
      test -f "/patches/$dependency/package.json" && \
      rm -r "/app/node_modules/$dependency" && \
      cp -R "/patches/$dependency" /app/node_modules/ && \
      chmod -R a+rX "/app/node_modules/$dependency" || exit 1; \
    done

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
WORKDIR /app
RUN --network=none rm -r /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/docker-entrypoint.sh /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg && \
    apk add --no-network alpine-baselayout-data ca-certificates-bundle && \
    apk del --no-network --no-scripts alpine-baselayout busybox busybox-binsh ssl_client musl-utils
COPY --from=actual /app /app
ENV NODE_ENV=production
LABEL org.opencontainers.image.version="26.12.0"
USER 1000:1000
EXPOSE 5006
ENTRYPOINT ["/usr/local/bin/node"]
CMD ["app.js"]
