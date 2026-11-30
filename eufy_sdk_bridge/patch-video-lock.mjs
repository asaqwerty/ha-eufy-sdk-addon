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

// EDIT 2 — route the T8530 video-lock actuation under the "set-payload" key.
//
// The T8530 actuate dispatches a `set-payload` frame but passes no `level2Sender`, so the SDK defaults to
// requiring the FULL level-2 session key (sender "every"). A T8530 bridged by a T8021 only ever yields the
// AES-128-ECB *set-payload* key (`level2-set-payload-only`, cipher_id 38 — needs SDK >= 0.6.0 to derive),
// never the full key, so the actuation fails with "no key" even once un-gated. Naming the set-payload sender
// makes it use the key the T8021 actually provides — exactly what the Eufy app does. (Live status reads use
// sender "every" and still can't run through a T8021: actuation works, a live status read does not.)
const ACTUATE_FIND = "cmd: VIDEO_LOCK_CMD.ACTUATE,";
const ACTUATE_REPLACE = 'cmd: VIDEO_LOCK_CMD.ACTUATE, level2Sender: "set-payload",';

const src = readFileSync(path, "utf8");
const count = (hay, needle) => hay.split(needle).length - 1;

const gateDone = count(src, LOCK_GATE_REPLACE);
const gateHits = count(src, LOCK_GATE_FIND);
const cameraBefore = count(src, CAMERA_GATE_KEEP);
const senderDone = count(src, ACTUATE_REPLACE);
const actuateHits = count(src, ACTUATE_FIND) - senderDone; // the replaced form still contains the FIND text

if (gateHits === 0 && gateDone >= 1 && actuateHits === 0 && senderDone >= 1) {
  console.log(`[patch-video-lock] already patched (gate + set-payload sender) — nothing to do.`);
  process.exit(0);
}

// Edit 1: the HomeBase-3-only actuation gate.
if (gateHits !== 1) {
  console.error(
    `[patch-video-lock] REFUSING: expected the lock actuation gate exactly once, found ${gateHits}. ` +
      `The SDK layout changed; re-verify the gate before patching. File: ${path}`,
  );
  process.exit(1);
}
// Edit 2: the actuate dispatch (must occur exactly once, not yet patched).
if (actuateHits !== 1) {
  console.error(
    `[patch-video-lock] REFUSING: expected the video-lock actuate dispatch exactly once, found ${actuateHits}. ` +
      `The SDK layout changed; re-verify before patching. File: ${path}`,
  );
  process.exit(1);
}

const out = src.replace(LOCK_GATE_FIND, LOCK_GATE_REPLACE).replace(ACTUATE_FIND, ACTUATE_REPLACE);

// The camera recording-download gate must be byte-for-byte unchanged by our edits.
if (count(out, CAMERA_GATE_KEEP) !== cameraBefore) {
  console.error(`[patch-video-lock] REFUSING: the edit altered the camera recording-download gate. File: ${path}`);
  process.exit(1);
}

writeFileSync(path, out);
console.log(
  `[patch-video-lock] OK — T8530 actuation un-gated from HomeBase-3-only and routed under the set-payload key ` +
    `(camera recording gate: ${cameraBefore === 0 ? "absent in this SDK" : "left intact"}): ${path}`,
);
