# asaqwerty fork of ha-eufy-sdk-addon

A minimal derivative of [mega-yfue/ha-eufy-sdk-addon](https://github.com/mega-yfue/ha-eufy-sdk-addon).
It rides the upstream bridge image and changes exactly one thing.

## What it changes and why

Upstream `eufy-sdk` exposes `lock()` / `unlock()` on a **T8530 Video Smart Lock** (device type 55) only
when it is attached to a **HomeBase 3** (station serial starting `T8030`). A T8530 bridged by a **T8021
Wi-Fi bridge** is therefore read-only in Home Assistant — status, battery and live view work, but the lock
cannot be driven.

Static analysis of the Eufy Security app (6.1.40, `com.oceanwing.battery.cam`, bundle
`RN_ANDROID_SEC_SETTING`) shows the app's own `startOnOffLock` builds the actuate payload from just the
operation and a protocol channel and sends it — **with no station-type check**. The HomeBase-3 gate is a
conservative choice by the SDK authors (who verified only on a HomeBase 3), not a hardware requirement.

The fork lifts that gate so a T8530 actuates through **any** station it is bridged by (including the T8021),
while a truly station-less video lock stays withheld.

```
# src/model/capabilities/lock.ts — actuationAvailable()
- return !isVideoSmartLock(ctx) || ctx.stationSerial?.startsWith("T8030") === true;
+ return !isVideoSmartLock(ctx) || ctx.stationSerial !== undefined;
```

The exact source change and the updated unit tests are preserved in
[`eufy_sdk_bridge/eufy-sdk-source-change.patch`](./eufy_sdk_bridge/eufy-sdk-source-change.patch). The full
upstream SDK suite (4872 tests) passes with it applied.

## What it does NOT change

- **Recording download** keeps its HomeBase-3 gate — a T8530's recordings really do live on the station, so
  that gate is correct. The patch touches only the actuation gate and fails the build if the recording gate
  has moved.
- The **bridge** and the **`eufy_sdk` HACS integration** are unchanged; use them from upstream. The lock and
  unlock entities appear automatically once the SDK surface exposes them.

## How the change is applied

The add-on no longer pulls a prebuilt image. Supervisor **builds it locally** from its Dockerfile, which is
`FROM` the upstream bridge image and then runs
[`eufy_sdk_bridge/patch-video-lock.mjs`](./eufy_sdk_bridge/patch-video-lock.mjs) against the bundled SDK.
The patch is strict: if the upstream gate expression is not found exactly once, or the recording gate it
must not touch has moved, it **fails the image build** — the fix can never be silently lost on an upstream
bump. The compiled forms it targets are identical in eufy-sdk v0.5.0 (the version the bridge pins) and
v0.6.0.

## Caveats (read before relying on it)

- **Actuation resolves after sending, not on confirmed movement.** Confirm with one supervised physical
  lock/unlock of the real door before trusting it in automations.
- The signed-in account must carry the lock's **admin identity** (`admin_user_id` / `short_user_id` /
  account name). A shared/guest account may not; verify on the account you use.
- **Audio** is still absent in the live stream (upstream issue #198), and the **T8530 doorbell-ring** binding
  was not confirmed from the app bundle — treat ring as unverified until seen live.

## Install (when ready)

1. Home Assistant → Settings → Add-ons → Add-on Store → ⋮ → Repositories → add
   `https://github.com/asaqwerty/ha-eufy-sdk-addon`.
2. Install **eufy-sdk bridge (T8530 lock fork)**. It builds on the device (amd64/aarch64); first build pulls
   the upstream bridge image.
3. Install the `eufy_sdk` integration from upstream via HACS and point it at the bridge.

Use a **dedicated Eufy account** with the devices shared to it — Eufy allows one active login per account.

## Tracking upstream

`main` tracks `upstream/main`. The change lives on branch
`feat/t8530-actuation-through-any-station`. To take upstream bridge updates, bump the `BUILD_FROM` /
`build.yaml` tag; the patch re-applies on the next local build, or fails loudly if the gate moved.
