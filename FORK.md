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

## What it does NOT change

- **Live lock status.** Reading the T8530's state needs the full session key (sender `"every"`), which the
  T8021 does not give. So the lock **controls**, but its live state may read as unknown. (This matches the
  stock integration, whose T8530 lock is status-only; here it is the reverse — control without live status.)
- **Recording download** keeps its HomeBase-3 gate (a T8530's recordings live on the station). The patch
  verifies that gate is untouched.
- The **bridge** and the **`eufy_sdk` HACS integration** are otherwise upstream.

## Caveats (read before relying on it)

- **Actuation resolves after sending, not on confirmed movement.** Confirm with a supervised physical
  lock/unlock of the real door before trusting it in automations.
- The signed-in account must carry the lock's **admin identity** (`admin_user_id` / `short_user_id` /
  account name) and be able to fetch the station cipher key from the cloud.
- **Audio** is still absent in the live stream (upstream issue #198); the **doorbell-ring** binding for the
  T8530 is unconfirmed.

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
