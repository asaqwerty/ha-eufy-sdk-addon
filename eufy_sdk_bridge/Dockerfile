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

# asaqwerty fork: start the T8530's live media through the T8021 (which yields only the AES-128-ECB set-payload
# key, never the GCM session key the upstream attached start needs). Sends eufy-security-client's clear 1003 int
# start carrying the RSA modulus; fails the build if an anchor moved, and self-checks the patched frames.
COPY patch-media-start.mjs /patch-media-start.mjs
RUN node /patch-media-start.mjs "$(node -e "process.stdout.write(require.resolve('@mega-yfue/eufy-sdk'))")"

# asaqwerty fork: bind the T8530 video lock's doorbell RING event. The SDK's doorbell capability already maps
# the ring push (PRESS_DOORBELL 3103 -> "doorbellPress"), but only binds to real doorbell types; a video lock
# never gets it, so the eufy_sdk integration makes no Doorbell event / "Ringing" binary_sensor. This marks a
# video smart lock as an "untried doorbell" (ring event only, every doorbell WRITE stays gated) and matches it
# in the capability detection. Fails the build if an anchor moved, and self-checks that a video lock now
# classifies as a doorbell. See patch-doorbell.mjs.
COPY patch-doorbell.mjs /patch-doorbell.mjs
RUN node /patch-doorbell.mjs "$(node -e "process.stdout.write(require.resolve('@mega-yfue/eufy-sdk'))")"

# asaqwerty fork: live LOCK STATUS read through the T8021. The cloud's last-known lock state is stale for a
# T8021-bridged T8530 and the FCM lockState push is lossy, so the lock showed the wrong state after a bridge
# restart. STATUS (1955) is sealed/decoded with the AES-128-ECB set-payload key (no GCM session key the T8021
# never gives), and the SDK now reads it on startup and after each poll so the state self-heals. Fail-loud +
# offline self-checked; firmware acceptance of the explicit query is verified live on deploy. See
# patch-lock-status.mjs and plans/eufy-lock-status-research.md.
COPY patch-lock-status.mjs /patch-lock-status.mjs
RUN node /patch-lock-status.mjs "$(node -e "process.stdout.write(require.resolve('@mega-yfue/eufy-sdk'))")"

# asaqwerty fork: decode the CLASSIC Wi-Fi lock (T8520 garage) status report into param 6000. The SDK only
# decoded video-lock (T8530) status into the property, so the garage's binary_sensor.*_locked lagged the lock
# entity's optimistic state. This accepts a SETTLED 1351/1955 report from a registry-resolved classic Wi-Fi
# lock (serial threaded into the decode signal so it can't be spoofed by a frame). Reported-state only — no
# actuation / optimistic / startup-worker change. Fail-loud + offline self-checked. See
# patch-lock-status-classic.mjs and plans/eufy-garage-sensor-lag.md.
COPY patch-lock-status-classic.mjs /patch-lock-status-classic.mjs
RUN node /patch-lock-status-classic.mjs "$(node -e "process.stdout.write(require.resolve('@mega-yfue/eufy-sdk'))")"

# asaqwerty fork: the T8530 answers the first media start with H.265 and the SDK's warm-up re-issue with H.264
# (~0.4 s later, then H.264 for good). go2rtc's ffmpeg #video=copy cannot follow a codec switch, so /stream's
# live() egress starts on the H.264 keyframe and ends cleanly on any later switch. Full-file override of the
# pinned bridge 0.7.2 src/live-feed.mjs; tests in bridge-overrides/test. Keep in sync if BUILD_FROM is raised.
COPY bridge-overrides/src/live-feed.mjs /app/src/live-feed.mjs

# asaqwerty fork: live AUDIO passthrough. The stock bridge serves video only (go2rtc #video=copy) and drops
# the SDK's decoded audio. These three add an /audio/<sn> endpoint that forwards the camera's live AAC-LC
# audio over a SECOND consumer on the same shared live source as /stream (one P2P pull, many consumers — a
# battery doorbell is not woken a second time), plus a second go2rtc source that transcodes it to Opus and
# merges it with the video track. server.mjs + go2rtc-config.mjs are full-file overrides of the pinned bridge
# 0.7.2 (stock apart from the /audio route and the extra go2rtc source); keep them in sync if BUILD_FROM moves.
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
