FROM node:22-trixie-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates python3 make g++ xvfb x11vnc novnc websockify procps \
    libgtk-3-0 libdbus-glib-1-2 libasound2 libx11-xcb1 libxt6 \
    fonts-liberation fonts-noto-color-emoji \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /opt/browser
COPY browser/package.json browser/package-lock.json ./
RUN CAMOFOX_SKIP_DOWNLOAD=1 npm ci --omit=dev \
    && mkdir -p /home/node/.cache /home/node/.camofox \
    && chown -R node:node /home/node/.cache /home/node/.camofox
USER node
# Fail the build if the pinned, upstream-tested browser cannot be fetched.
RUN node --use-env-proxy node_modules/@askjo/camofox-browser/lib/camoufox-download.js
COPY browser/camofox.config.json node_modules/@askjo/camofox-browser/camofox.config.json
COPY browser/portrait.mjs node_modules/@askjo/camofox-browser/plugins/portrait/index.js
ENV NODE_ENV=production
CMD ["node", "node_modules/@askjo/camofox-browser/server.js"]
