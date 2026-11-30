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

# REQUIRED for T8530-through-T8021 control: the stable bridge pins eufy-sdk 0.5.0, whose level-2 key
# negotiation does NOT pick the cipher key by the gateway-info header version, so it fails to derive the
# T8021's cipher_id 38 key (trace: level2-unavailable / derivation-failed). v0.6.0 added that fix
# (#650 "pick the level-2 cipher key by the gateway info's header version"); the T8021 then yields its
# AES-128-ECB set-payload key (level2-set-payload-only). Verified live on this hardware. Pinned to 0.6.0
# for reproducibility; raise it as upstream advances.
RUN cd /app && npm install --no-save --omit=dev --no-audit --no-fund "@mega-yfue/eufy-sdk@0.6.0" \
 && node -e "console.log('[addon] eufy-sdk overlaid to', require('/app/node_modules/@mega-yfue/eufy-sdk/package.json').version)"

# asaqwerty fork: un-gate T8530 video-lock actuation so it works through the T8021 Wi-Fi bridge, not only a
# HomeBase 3. The patch edits the bridge image's bundled eufy-sdk and FAILS THE BUILD if the upstream gate
# it targets has moved, so the change can never be silently lost on an upstream bump. See patch-video-lock.mjs.
COPY patch-video-lock.mjs /patch-video-lock.mjs
RUN node /patch-video-lock.mjs "$(node -e "process.stdout.write(require.resolve('@mega-yfue/eufy-sdk'))")"

# asaqwerty fork: live AUDIO passthrough. The stock bridge serves video only; these overrides add an
# /audio/<sn> endpoint and a second go2rtc source so the doorbell's audio is combined into the stream.
# Full-file overrides of two bridge files + one new file, based on the pinned bridge 0.7.2 source — keep in
# sync if BUILD_FROM is raised. The overrides fail fast at startup if the bridge API they rely on changed.
COPY bridge-overrides/server.mjs /app/server.mjs
COPY bridge-overrides/go2rtc-config.mjs /app/go2rtc-config.mjs
COPY bridge-overrides/src/audio-route.mjs /app/src/audio-route.mjs

COPY run.sh /run.sh
RUN chmod +x /run.sh

LABEL \
    org.opencontainers.image.title="Home Assistant Add-on: eufy-sdk bridge (asaqwerty fork)" \
    org.opencontainers.image.description="ha-eufy-sdk bridge with T8530 actuation un-gated from HomeBase-3-only." \
    org.opencontainers.image.source="https://github.com/asaqwerty/ha-eufy-sdk-addon" \
    org.opencontainers.image.licenses="MIT"

CMD [ "/run.sh" ]
