# Jamfin add-on image. Build context: the repository root (the add-on needs server/ and web/), e.g.
#   docker build -f addon/Dockerfile --build-arg BUILD_FROM=ghcr.io/home-assistant/amd64-base:3.21 \
#     --build-arg BUILD_ARCH=amd64 --build-arg BUILD_VERSION=0.1.0 .
# Installs pull the prebuilt image from GHCR (`image:` in config.yaml); this runs in the release workflow.
ARG BUILD_FROM=ghcr.io/home-assistant/amd64-base:3.21

# --- 1. install + build: plain JS output, so it runs on the build machine's own arch (no QEMU for tsc/vite) ---
FROM --platform=$BUILDPLATFORM node:22-alpine AS build
WORKDIR /src
COPY package.json package-lock.json tsconfig.base.json ./
COPY server/package.json server/
COPY web/package.json web/
COPY test/fake-ha/package.json test/fake-ha/
COPY test/fake-jellyfin/package.json test/fake-jellyfin/
RUN npm ci --ignore-scripts
COPY server server
COPY web web
RUN npm run build

# --- 2. production deps: only the server's runtime dependencies (all pure JS, so arch-independent) ---
FROM --platform=$BUILDPLATFORM node:22-alpine AS deps
WORKDIR /src
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY web/package.json web/
COPY test/fake-ha/package.json test/fake-ha/
COPY test/fake-jellyfin/package.json test/fake-jellyfin/
RUN npm ci --omit=dev --ignore-scripts --workspace server \
 && rm -rf node_modules/@jamfin node_modules/.package-lock.json

# --- 3. runtime ---
FROM ${BUILD_FROM}
ARG BUILD_ARCH=amd64
ARG BUILD_VERSION=0.1.0
# The HA base image (Alpine 3.21) ships Node 22.
RUN apk add --no-cache nodejs
WORKDIR /app
COPY --from=deps /src/node_modules /app/node_modules
COPY --from=build /src/server/package.json /app/server/package.json
COPY --from=build /src/server/dist /app/server/dist
COPY --from=build /src/web/dist /app/web/dist
COPY LICENSE /app/LICENSE
COPY addon/run.sh /run.sh
RUN chmod a+x /run.sh
CMD ["/run.sh"]

LABEL \
  io.hass.name="Jamfin" \
  io.hass.description="Browse your Jellyfin library, play on the TV, remote and movie night, for the Jamfin app." \
  io.hass.arch="${BUILD_ARCH}" \
  io.hass.type="addon" \
  io.hass.version="${BUILD_VERSION}" \
  org.opencontainers.image.title="Jamfin" \
  org.opencontainers.image.description="Browse your Jellyfin library, play on the TV, remote and movie night, for the Jamfin app." \
  org.opencontainers.image.source="https://github.com/Starkkaman/jamfin-addon" \
  org.opencontainers.image.version="${BUILD_VERSION}" \
  org.opencontainers.image.licenses="MIT"
