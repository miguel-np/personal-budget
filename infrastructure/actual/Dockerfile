FROM scratch AS axios-patch
ADD --checksum=sha256:0ef8a27e646936f4acf1fec79461543b81dd879699b18ec89c2cd1c0f26a0bfd https://registry.npmjs.org/axios/-/axios-1.23.0.tgz /axios.tgz

FROM actualbudget/actual-server:26.12.0@sha256:8d54b6672b0f006b24280899baa16feb84f68b4e79b14040aaaed4227ebe3316 AS actual

RUN --network=none --mount=type=bind,source=node_modules,target=/patches,readonly \
    for dependency in cross-spawn glob minimatch semver tar; do \
      test -f "/app/node_modules/$dependency/package.json" && \
      test -f "/patches/$dependency/package.json" && \
      rm -r "/app/node_modules/$dependency" && \
      cp -R "/patches/$dependency" /app/node_modules/ && \
      chmod -R a+rX "/app/node_modules/$dependency" || exit 1; \
    done

RUN --network=none --mount=type=bind,from=axios-patch,source=/,target=/axios-patch,readonly \
    test -d /app/node_modules/axios && test ! -L /app/node_modules/axios && \
    test ! -e /app/node_modules/axios/node_modules && test ! -L /app/node_modules/axios/node_modules && \
    node -e 'const {createRequire}=require("node:module"); const root="/app/node_modules/"; const current=require(root+"axios/package.json"); if(current.name!=="axios"||current.version!=="1.21.0") throw new Error("Unexpected upstream Axios"); const resolve=createRequire(root+"axios/package.json"); for(const [name,version] of Object.entries({"follow-redirects":"1.16.2","form-data":"4.0.6","https-proxy-agent":"5.0.1"})){const path=root+name+"/"; const pkg=require(path+"package.json"); if(pkg.name!==name||pkg.version!==version||!resolve.resolve(name).startsWith(path)) throw new Error("Unexpected Axios dependency: "+name);}' && \
    rm -r /app/node_modules/axios && mkdir /app/node_modules/axios && \
    tar -xzf /axios-patch/axios.tgz --strip-components=1 --no-same-owner -C /app/node_modules/axios && \
    node -e 'const pkg=require("/app/node_modules/axios/package.json"); if(pkg.name!=="axios"||pkg.version!=="1.23.0") throw new Error("Unexpected patched Axios");' && \
    chmod -R a+rX /app/node_modules/axios

FROM node:24-alpine@sha256:deb5d6677935319519001805859a80efb24b45a7e9e291f574809f3b938eba6f
WORKDIR /app
RUN --network=none mkdir -p /usr/local/lib/personal-budget && \
    chmod 0755 /usr/local/lib/personal-budget && \
    rm -r /usr/local/lib/node_modules/npm /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/docker-entrypoint.sh /opt/yarn-* /usr/local/bin/yarn /usr/local/bin/yarnpkg && \
    apk add --no-network alpine-baselayout-data ca-certificates-bundle && \
    apk del --no-network --no-scripts alpine-baselayout busybox busybox-binsh ssl_client musl-utils
COPY --from=actual /app /app
COPY --chmod=0444 hardened-entrypoint.mjs /usr/local/lib/personal-budget/actual-entrypoint.mjs
RUN --network=none ["/usr/local/bin/node","-e","const fs=require('node:fs');const dir='/usr/local/lib/personal-budget';fs.chmodSync(dir,0o755);const d=fs.lstatSync(dir),f=fs.lstatSync(dir+'/actual-entrypoint.mjs');if(!d.isDirectory()||d.uid!==0||d.gid!==0||(d.mode&0o777)!==0o755||!f.isFile()||f.uid!==0||f.gid!==0||(f.mode&0o777)!==0o444)throw new Error('Unexpected hardened entrypoint permissions');"]
ENV NODE_ENV=production
LABEL org.opencontainers.image.version="26.12.0"
USER 1000:1000
RUN --network=none ["/usr/local/bin/node","--check","/usr/local/lib/personal-budget/actual-entrypoint.mjs"]
RUN --network=none ["/usr/local/bin/node","--input-type=module","-e","import axios from 'axios'; import {createRequire} from 'node:module'; const require=createRequire(import.meta.url); if(axios.VERSION!=='1.23.0'||require('axios').VERSION!=='1.23.0') throw new Error('Unexpected runtime Axios');"]
EXPOSE 5006
ENTRYPOINT ["/usr/local/bin/node","/usr/local/lib/personal-budget/actual-entrypoint.mjs"]
CMD ["app.js"]
