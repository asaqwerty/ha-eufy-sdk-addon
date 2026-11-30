// asaqwerty fork patch — lift the HomeBase-3-only gate on T8530 video-lock actuation.
//
// Upstream eufy-sdk only exposes lock()/unlock() on a T8530 (Video Smart Lock, device type 55) when it is
// attached to a HomeBase 3 (station serial starting "T8030"). A T8530 bridged by a T8021 Wi-Fi bridge is
// therefore read-only in Home Assistant. The Eufy app's own startOnOffLock sends the actuate frame with no
// station-type check (confirmed in the 6.1.40 app bundle, RN_ANDROID_SEC_SETTING), so the gate is a
// conservative choice by the SDK authors (who tested only on a HomeBase 3), not a hardware requirement.
//
// This edits ONLY the actuation gate (`actuationAvailable`). The separate recording-download gate in the
// camera capability keeps its "T8030" check, because a T8530's recordings really do live on a HomeBase 3.
//
// It is deliberately strict: if the exact upstream expression is not found exactly once, or the camera
// gate it must NOT touch has moved, it exits non-zero and fails the image build — so an upstream change can
// never silently leave the lock un-patched (a fire-and-forget lock write that is quietly dropped looks
// exactly like success). When that happens, re-check the gate against the current SDK and update the
// strings below.
//
// Behaviour change, as source: `!isVideoSmartLock(ctx) || ctx.stationSerial?.startsWith("T8030") === true`
//                           →  `!isVideoSmartLock(ctx) || ctx.stationSerial !== undefined`
// i.e. a video smart lock actuates when attached to ANY station (incl. the T8021 bridge), but a truly
// station-less video lock is still withheld.

import { readFileSync, writeFileSync } from "node:fs";

const path = process.argv[2];
if (!path) {
  console.error("[patch-video-lock] usage: node patch-video-lock.mjs <path to eufy-sdk dist/index.js>");
  process.exit(2);
}

// The compiled forms esbuild emits for the SDK bundle (verified against the published v0.5.0 — the version
// the bridge pins — and v0.6.0). `void 0` is esbuild's `undefined`. The lock gate is distinct from the
// camera recording-download gate: it is uniquely preceded by `!isVideoSmartLock(ctx) ||`, where the camera
// gate uses `&&`. So replacing it cannot touch the camera gate.
const LOCK_GATE_FIND = '!isVideoSmartLock(ctx) || ctx.stationSerial?.startsWith("T8030") === true';
const LOCK_GATE_REPLACE = '!isVideoSmartLock(ctx) || ctx.stationSerial !== void 0';
// The recording-download gate, which MUST stay intact (a T8530's recordings live on the HomeBase 3). It is
// absent in SDK 0.5.0 (added later), so we don't require it to exist — only that our edit never changes it.
const CAMERA_GATE_KEEP = 'isVideoSmartLock(ctx) && ctx.stationSerial?.startsWith("T8030") === true';

const src = readFileSync(path, "utf8");
const count = (hay, needle) => hay.split(needle).length - 1;

const alreadyPatched = count(src, LOCK_GATE_REPLACE);
const lockHits = count(src, LOCK_GATE_FIND);
const cameraBefore = count(src, CAMERA_GATE_KEEP);

if (lockHits === 0 && alreadyPatched >= 1) {
  console.log(`[patch-video-lock] already patched (${alreadyPatched}×) — nothing to do.`);
  process.exit(0);
}

if (lockHits !== 1) {
  console.error(
    `[patch-video-lock] REFUSING: expected the lock actuation gate exactly once, found ${lockHits}. ` +
      `The SDK layout changed; re-verify the gate before patching. File: ${path}`,
  );
  process.exit(1);
}

const out = src.replace(LOCK_GATE_FIND, LOCK_GATE_REPLACE);

// The camera recording-download gate must be byte-for-byte unchanged by our edit.
if (count(out, CAMERA_GATE_KEEP) !== cameraBefore) {
  console.error(`[patch-video-lock] REFUSING: the edit altered the camera recording-download gate. File: ${path}`);
  process.exit(1);
}

writeFileSync(path, out);
console.log(
  `[patch-video-lock] OK — T8530 actuation un-gated from HomeBase-3-only ` +
    `(camera recording gate: ${cameraBefore === 0 ? "absent in this SDK" : "left intact"}): ${path}`,
);
