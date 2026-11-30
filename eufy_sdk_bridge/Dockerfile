# https://developers.home-assistant.io/docs/add-ons/configuration#add-on-dockerfile
#
# This add-on is a THIN WRAPPER over ha-eufy-sdk-bridge: it builds FROM the bridge image and adds only
# the glue that turns Home Assistant add-on options into the env the bridge reads. `BUILD_FROM` is set
# per-arch in build.yaml to the published bridge image.
ARG BUILD_FROM=ghcr.io/mega-yfue/ha-eufy-sdk-bridge:0.7.2
FROM ${BUILD_FROM}

# The bridge base is node:alpine (no s6/bashio). `jq` reads /data/options.json and `curl` registers
# Supervisor discovery with the effective add-on network mapping.
RUN apk add --no-cache curl jq

# asaqwerty fork: un-gate T8530 video-lock actuation so it works through the T8021 Wi-Fi bridge, not only a
# HomeBase 3. The patch edits the bridge image's bundled eufy-sdk and FAILS THE BUILD if the upstream gate
# it targets has moved, so the change can never be silently lost on an upstream bump. See patch-video-lock.mjs.
COPY patch-video-lock.mjs /patch-video-lock.mjs
RUN node /patch-video-lock.mjs "$(node -e "process.stdout.write(require.resolve('@mega-yfue/eufy-sdk'))")"

COPY run.sh /run.sh
RUN chmod +x /run.sh

LABEL \
    org.opencontainers.image.title="Home Assistant Add-on: eufy-sdk bridge (asaqwerty fork)" \
    org.opencontainers.image.description="ha-eufy-sdk bridge with T8530 actuation un-gated from HomeBase-3-only." \
    org.opencontainers.image.source="https://github.com/asaqwerty/ha-eufy-sdk-addon" \
    org.opencontainers.image.licenses="MIT"

CMD [ "/run.sh" ]
