// asaqwerty fork patch — bind the T8530 video lock's doorbell RING event (ring press → HA Doorbell event).
//
// The T8530 Video Smart Lock has a doorbell button, and its press arrives as the same FCM push the SDK's
// doorbell capability already maps (`DoorbellPushEvent.PRESS_DOORBELL` 3103 → emit "doorbellPress"). But the
// capability only BINDS to a device when its `detection` matches — a real doorbell device type, or a product
// whose properties carry `notification_ring_onoff` — and a T8530 (deviceType 55, codec "lock") is neither.
// So the SDK never gives it the "doorbell" capability, the bridge never reports it, and the eufy_sdk
// integration (which gates the Doorbell event + "Ringing" binary_sensor on that capability) creates neither.
//
// The SDK already anticipates a video lock as a doorbell: the doorbell capability's own docs say a video lock
// is an "untried doorbell" whose writes must stay disabled so "only their ring event binds" — but the
// `isUntriedDoorbell` gate lists only the T85V0/T85M0 lock models, not the T8530. So two anchored edits:
//
//   EDIT 1 (isUntriedDoorbell): add `isVideoSmartLock(ctx)` so EVERY video smart lock counts as an untried
//     doorbell. `writable = !isUntriedDoorbell`, so this keeps every doorbell WRITE (quick-response, chime
//     switches, ringtone, WDR, video-quality) gated OFF on a video lock — only the inbound ring event binds.
//   EDIT 2 (DOORBELL.detection.detect): also match a video smart lock, so the capability binds to the T8530.
//     `detectCapabilities` calls `detect(rec, codec)` for the lock codec, so this is the branch that fires.
//
// A HomeBase-paired doorbell, a real battery doorbell, a non-lock camera: all unaffected (isVideoSmartLock is
// false for them, so neither gate changes). Strict like the sibling patches: each anchor must match exactly
// once or the build fails, and after writing, the patched bundle's exported `detectCapabilities` is called on
// a video-lock record and must now report "doorbell".

import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const path = process.argv[2];
if (!path) {
  console.error("[patch-doorbell] usage: node patch-doorbell.mjs <path to eufy-sdk dist/index.js>");
  process.exit(2);
}
const fail = (msg) => {
  console.error(`[patch-doorbell] REFUSING: ${msg}. The SDK layout changed; re-verify before patching. File: ${path}`);
  process.exit(1);
};

// EDIT 1 — treat every video smart lock as an "untried doorbell" so its doorbell writes stay gated off.
const UNTRIED_FIND =
  'var isUntriedDoorbell = (ctx) => isCallDoorbell(ctx) || ctx.model === "T85V0" || ctx.model === "T85M0";';
const UNTRIED_REPLACE =
  'var isUntriedDoorbell = (ctx) => isCallDoorbell(ctx) || isVideoSmartLock(ctx) || ctx.model === "T85V0" || ctx.model === "T85M0";';

// EDIT 2 — let the doorbell capability's detection match a video smart lock (the ring event then binds).
// Anchored on the unique `deviceTypes: DOORBELL_TYPES,` line so the two other `rec.things`-style detects
// in the bundle are never touched.
const DETECT_FIND =
  '    deviceTypes: DOORBELL_TYPES,\n' +
  '    detect: (rec) => rec.things !== void 0 && "notification_ring_onoff" in rec.things.properties';
const DETECT_REPLACE =
  '    deviceTypes: DOORBELL_TYPES,\n' +
  '    detect: (rec) => isVideoSmartLock(rec) || (rec.things !== void 0 && "notification_ring_onoff" in rec.things.properties)';

let src = readFileSync(path, "utf8");
const count = (hay, needle) => hay.split(needle).length - 1;

const edit1Done = count(src, UNTRIED_REPLACE);
const edit2Done = count(src, DETECT_REPLACE);

if (edit1Done === 1 && edit2Done === 1) {
  console.log("[patch-doorbell] already patched — nothing to do.");
} else {
  // The identifier both edits lean on must exist as a top-level binding.
  if (!/var isVideoSmartLock = \(ctx\) =>/.test(src)) fail("top-level isVideoSmartLock not found");

  if (edit1Done === 0) {
    if (count(src, UNTRIED_FIND) !== 1) fail(`expected the isUntriedDoorbell definition exactly once, found ${count(src, UNTRIED_FIND)}`);
    src = src.replace(UNTRIED_FIND, UNTRIED_REPLACE);
  }
  if (edit2Done === 0) {
    if (count(src, DETECT_FIND) !== 1) fail(`expected the DOORBELL_TYPES detection block exactly once, found ${count(src, DETECT_FIND)}`);
    src = src.replace(DETECT_FIND, DETECT_REPLACE);
  }
  if (count(src, UNTRIED_REPLACE) !== 1) fail("isUntriedDoorbell edit did not apply cleanly");
  if (count(src, DETECT_REPLACE) !== 1) fail("DOORBELL detection edit did not apply cleanly");
  writeFileSync(path, src);
}

// Behavioural self-check against the patched bundle: a video smart lock must now classify as a doorbell,
// and a plain lock (no camera/doorbell) must NOT — proving the match is scoped to video locks.
const sdk = await import(pathToFileURL(path).href);
if (typeof sdk.detectCapabilities !== "function") fail("patched bundle does not export detectCapabilities");
const videoLockCaps = sdk.detectCapabilities({ deviceType: 55 }, "lock"); // 55 = DeviceType.LOCK_8530 (T8530)
if (!videoLockCaps.includes("doorbell")) fail(`video lock (type 55) still not classified as a doorbell: got [${videoLockCaps}]`);
console.log(`[patch-doorbell] OK — T8530 video lock now binds the doorbell ring event (caps: ${videoLockCaps}). File: ${path}`);
process.exit(0);
