# asaqwerty fork of ha-eufy-sdk-addon

A minimal derivative of [mega-yfue/ha-eufy-sdk-addon](https://github.com/mega-yfue/ha-eufy-sdk-addon) that
makes a **T8530 Video Smart Lock controllable through a T8021 Wi-Fi bridge** (no HomeBase 3). It rides the
upstream bridge image and changes only the lock path.

## The problem

Upstream exposes `lock()`/`unlock()` on a T8530 only when it is attached to a HomeBase 3, so a T8530
bridged by a T8021 Wi-Fi bridge is read-only. Lifting that gate alone isn't enough: the actuation then
fails with "no key." Investigation on real hardware found why, and what the three needed pieces are.

## What it changes (all verified live on a T8530 + T8021, no HomeBase)

1. **eufy-sdk overlaid to 0.6.0.** The bridge pins eufy-sdk 0.5.0, whose level-2 key negotiation does not
   pick the cipher key by the gateway-info header version. It therefore fails to derive the T8021's
   `cipher_id 38` key — the live trace is `level2-unavailable` / `derivation-failed`. v0.6.0 added exactly
   that fix (#650), and the T8021 then hands over its **set-payload key** (`level2-set-payload-only`). The
   add-on overlays 0.6.0 into the bridge image at build time.

2. **Actuation routed under the set-payload key.** The T8530 actuate sends a `set-payload` frame but, by
   default, under sender `"every"` = the full AES-256-GCM session key. A T8021 only ever yields the
   AES-128-ECB **set-payload** key, never the full one, so the default fails. The fork sends it with
   `level2Sender: "set-payload"` — the key the T8021 provides, and the key the Eufy app uses for this frame.

3. **HomeBase-3 gate lifted** so lock/unlock appear on a non-HomeBase station:
   ```
   - return !isVideoSmartLock(ctx) || ctx.stationSerial?.startsWith("T8030") === true;
   + return !isVideoSmartLock(ctx) || ctx.stationSerial !== undefined;
   ```

Edits 2 and 3 are in `eufy_sdk_bridge/eufy-sdk-source-change.patch` (the full upstream SDK suite, 4872
tests, passes with them). At image-build time they are applied to the bundled SDK by
`eufy_sdk_bridge/patch-video-lock.mjs`, which **fails the build** if either target has moved — the fix can
never be silently lost on an upstream bump.

## Live video through the T8021 (branch `media/level1-start`, add-on 0.8.2-t8530media4, verified live)

Upstream treats the T8530 as a station-attached camera (parent T8021 != its serial), whose media start is the
level-2 1350/cmd-1003 envelope needing the AES-256-GCM key the T8021 never gives. `/stream` therefore failed with
`StationKeyUnavailableError` before sending anything. Three more pieces:

4. **Media start without the GCM key** (`patch-media-start.mjs`, source + tests in `eufy-sdk-media-start.patch`).
   On an attached start where only the ECB set-payload key is held, send what eufy-security-client sends a
   Wi-Fi video lock: the direct `CMD_START_REALTIME_MEDIA` (1003) int command **in the clear**
   (`u32 channel ‖ RSA modulus hex`). The stop is the 1004 int command sealed under the ECB key (enc type 2).
   `sharedLiveSourceFor` resolves with `level2Sender: "set-payload"`. Keyframes carry their media key RSA-wrapped
   for that modulus, which the SDK already unwraps, so no session key is needed for media. Stations holding the
   GCM key are unaffected.
5. **One codec per `/stream`** (`bridge-overrides/src/live-feed.mjs`). The T8530 answers the first start with
   H.265 (header stream type 2) and the SDK's warm-up re-issue (2 s later) with H.264 (stream type 1) ~0.4 s after
   that, then stays on H.264. go2rtc's ffmpeg `#video=copy` cannot follow the switch, so the egress waits up to
   2.5 s past a non-H.264 keyframe for an H.264 one and ends cleanly on any later codec change.
6. **`/stream` uses `live()`** (which carries each frame's codec) rather than the SDK's `openReadable`.

Verified: raw `/stream` serves decodable Annex-B (a clean frame of the porch), and go2rtc's RTSP output plays
H.264 High at 15 fps (180 frames / 12 s). `[t8021-media]` / `[live-feed]` log lines trace each start/stop and
codec change — silent in normal operation, shown only when the add-on's `debug_p2p` option is on
(`BRIDGE_DEBUG_P2P`), so they stay quiet even with general `debug` on.

## Live audio through the T8021 (branch `audio/level1`, add-on 0.8.3-audio1, verified live)

Once the clear-1003 start makes the media session open without the GCM key, the SDK's decoded **audio** comes with
it — the stock bridge just never forwarded it (`#video=copy` only). Three small pieces add it:

7. **`/audio/<sn>` endpoint** (`bridge-overrides/src/audio-route.mjs`). Opens a SECOND consumer on the **same**
   shared live source as `/stream` (one P2P pull, many consumers — a battery doorbell is not woken a second
   time) and forwards each `aac-lc` frame as an `audio/aac` elementary stream. `aac-eld` / `g711a` are logged,
   not yet forwarded (no device here needs them).
8. **Route wiring** (`bridge-overrides/server.mjs`, a full-file override of the pinned bridge 0.7.2 — stock
   apart from sending `/audio/<sn>` to the handler above).
9. **Second go2rtc source** (`bridge-overrides/go2rtc-config.mjs`, likewise stock apart from the extra line):
   `ffmpeg:…/audio/<sn>#audio=opus`, which go2rtc merges with the video track and transcodes to Opus for WebRTC.

Composes with the single-codec `/stream` gate: when `/stream` ends on a codec switch it stops only its own
consumer, so the shared pull and the audio consumer survive. Verified live: the T8530 sends **AAC-LC**
(`[audio] … first audio frame codec=aac-lc`), ~20 KB in 12 s, and go2rtc's RTSP output HA reads carries two
tracks — `h264` video + `opus` audio.

## Doorbell ring through the T8021 (add-on 0.8.5-doorbell1)

The T8530 has a doorbell button, and its press arrives as the same FCM push the SDK's doorbell capability
already maps (`DoorbellPushEvent.PRESS_DOORBELL` 3103 → `doorbellPress`). But that capability only **binds**
to a device whose `detection` matches a real doorbell type (or a product carrying `notification_ring_onoff`),
and a T8530 (deviceType 55, codec `lock`) is neither — so the SDK never gave it the `doorbell` capability, the
bridge never reported it, and the `eufy_sdk` integration (which gates both the Doorbell **event** entity and
the "Ringing" binary_sensor on that capability) created neither.

10. **Video lock → doorbell ring** (`patch-doorbell.mjs`, fail-loud, self-checked). Two anchored edits to the
    bundled SDK: mark a video smart lock as an "untried doorbell" (`isUntriedDoorbell`), so `writable` keeps
    **every** doorbell write — quick-response, chime switches, ringtone, WDR, video-quality — gated OFF, and
    extend the doorbell capability's `detection` to match a video smart lock so the capability binds. Only the
    inbound **ring event** binds; no untested write is exposed. The patch self-checks that the SDK's exported
    `detectCapabilities({deviceType:55}, "lock")` now reports `doorbell`. HomeBase-paired and real battery
    doorbells are untouched (`isVideoSmartLock` is false for them).

Result: the T8530 now reports the `doorbell` capability, so the integration creates `event.<name>_doorbell`
(fires HA's standard `ring`) and the auto-off "Ringing" `binary_sensor`. The ring arrives over the add-on's
own FCM push registration; a live press is the end-to-end confirmation (and note a ring push may be delivered
to only one registered client, so a legacy `eufy_security` login on the same account can shadow it).

## Live lock status through the T8021 (add-on 0.8.6-lockstatus1, verified live)

Reading the T8530's state looked like it needed the full AES-256-GCM session key the T8021 never gives, so the
lock controlled but its state could read wrong — the cloud's last-known value is stale for a T8021-bridged lock
and the FCM `lockState` push is lossy, so after a bridge restart it came up with the wrong state.

11. **Status read under the set-payload key** (`patch-lock-status.mjs`, fail-loud, offline self-checked). The
    status query `VIDEO_LOCK_CMD.STATUS` (1955), carried in the `CMD_SET_PAYLOAD` (1350) envelope, is sealed
    AES-128-ECB under the **set-payload key** — the same key the actuation uses — and the `1351`/`1955` report
    is decoded with it; no GCM session key is needed (the old `eufy-security-client` likewise decoded status
    without GCM, via a level-1 ECB key). The SDK now reads status on realtime startup and after every poll, so
    the state self-heals instead of showing a stale value. Read-only: a refused or timed-out query reports an
    error and never invents a lock/unlock. See `plans/eufy-lock-status-research.md` in the HA config repo.

Verified live: after a deploy restart the lock self-healed from a stale `unlocked` to the true `locked` with
no lock event, so the T8530 firmware accepts the explicit ECB status query.

## What it does NOT change
- **Recording download** keeps its HomeBase-3 gate (a T8530's recordings live on the station). The patch
  verifies that gate is untouched.
- The **bridge** and the **`eufy_sdk` HACS integration** are otherwise upstream.

## Caveats (read before relying on it)

- **Actuation resolves after sending, not on confirmed movement.** Confirm with a supervised physical
  lock/unlock of the real door before trusting it in automations.
- The signed-in account must carry the lock's **admin identity** (`admin_user_id` / `short_user_id` /
  account name) and be able to fetch the station cipher key from the cloud.
- **Audio** now works (AAC-LC → Opus; see the live-audio section).
- **Doorbell ring** now binds the T8530's press to HA's Doorbell `ring` event + a "Ringing" binary_sensor
  (see the doorbell-ring section). The code path is verified (capability + self-check); a live button press is
  the final confirmation, and a legacy `eufy_security` login on the same account may shadow the ring push.

## Install

1. HA → Settings → Add-ons → Add-on Store → ⋮ → Repositories → add
   `https://github.com/asaqwerty/ha-eufy-sdk-addon`.
2. Install **eufy-sdk bridge (T8530 lock fork)** (builds on the device; first build pulls the upstream
   bridge image and overlays eufy-sdk 0.6.0).
3. Install the `eufy_sdk` integration from upstream and point it at the bridge.

Use a dedicated Eufy account with the devices shared to it (Eufy allows one active login per account).

## Tracking upstream

`main` carries the change; the clean lock-gate-only variant is tagged on branch
`feat/t8530-actuation-through-any-station`. To take upstream bridge updates, bump the `BUILD_FROM` tag;
the SDK overlay and patch re-apply on the next local build, or fail loudly if a target moved.
