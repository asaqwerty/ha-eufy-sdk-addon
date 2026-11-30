// How /stream opens a camera's live video as a raw Annex-B Readable.
//
// asaqwerty fork: full-file override of ha-eufy-sdk-bridge 0.7.2 src/live-feed.mjs (identical apart from the
// single-codec gate in readableFromLive). Keep in sync if BUILD_FROM is raised.
//
// The SDK offers `openReadable` only on devices whose codec is "camera". A camera-capable device with
// another codec (the T8530 Video Smart Lock is codec "lock") still has the ungated `live()`, which attaches
// to the same shared live source and hands back a consumer emitting one access unit per `video` event.
// For those, wrap the consumer the way the SDK's own readable egress does.
import { Readable } from "node:stream";

/**
 * How long a feed that opened on a non-H.264 keyframe waits for an H.264 one before taking the codec it has.
 *
 * Measured on a T8530 behind a T8021: the camera answers the first media start with H.265 (frame header
 * stream type 2) and the SDK's warm-up re-issue, sent before that first keyframe lands, with H.264 (stream
 * type 1) about 0.4 s later, and stays on H.264. A raw Annex-B consumer (go2rtc's ffmpeg `#video=copy`) locks
 * onto the codec it probes first and cannot follow a switch, and browsers' WebRTC plays H.264, so the feed
 * waits briefly for H.264 rather than starting on the one H.265 GOP that precedes it.
 */
export const PREFER_H264_WAIT_MS = 2500;

/**
 * The function that opens this camera's live feed, or undefined when it has no live video at all.
 *
 * asaqwerty fork: prefers `live()` wrapped by {@link readableFromLive}, falling back to the SDK's
 * `openReadable`. Both attach to the same shared live source with the same options (eufy-sdk 0.6.0 also offers
 * the T8530 `openReadable`), but only `live()` hands over each frame's codec, which the single-codec gate needs.
 */
export function liveFeedOpener(cam) {
  if (cam?.live) return async (opts) => readableFromLive(await cam.live(opts));
  if (cam?.openReadable) return (opts) => cam.openReadable(opts);
  return undefined;
}

/**
 * A raw Annex-B Readable over a `live()` consumer. Backpressure pauses the consumer, so a slow reader
 * drops to the next keyframe inside the SDK instead of buffering here. Destroying the Readable stops the
 * consumer, which detaches it from the shared source.
 *
 * Single codec per Readable: the feed starts on an H.264 keyframe when one follows a non-H.264 keyframe within
 * {@link PREFER_H264_WAIT_MS} (otherwise on the codec it has), and ends cleanly if a later keyframe changes
 * the codec, so the reader reopens on the new one instead of receiving a stream it cannot parse.
 */
export function readableFromLive(consumer, { preferWaitMs = PREFER_H264_WAIT_MS, now = Date.now } = {}) {
  const readable = new Readable({
    read() {
      consumer.resume?.();
    },
    destroy(err, cb) {
      consumer.stop();
      cb(err);
    },
  });
  /** The codec this Readable carries, fixed by the keyframe it started on. */
  let codec;
  /** When a non-H.264 keyframe was first held back, while waiting for an H.264 one. */
  let waitingSince;
  let ended = false;
  const end = () => {
    if (ended) return;
    ended = true;
    readable.push(null);
  };
  consumer.on("video", (frame) => {
    if (ended) return;
    if (codec === undefined) {
      if (frame.keyframe && frame.codec) {
        if (frame.codec !== "h264") {
          waitingSince ??= now();
          if (now() - waitingSince < preferWaitMs) return;
          if (process.env.BRIDGE_DEBUG_P2P)
            console.log(`[live-feed] no H.264 keyframe within ${preferWaitMs}ms — streaming ${frame.codec}`);
        } else if (waitingSince !== undefined) {
          if (process.env.BRIDGE_DEBUG_P2P)
            console.log(`[live-feed] skipped the opening non-H.264 keyframes — streaming h264`);
        }
        codec = frame.codec;
      } else if (waitingSince !== undefined) {
        return; // a picture depending on a held-back keyframe
      }
    } else if (frame.keyframe && frame.codec && frame.codec !== codec) {
      if (process.env.BRIDGE_DEBUG_P2P)
        console.log(`[live-feed] camera switched ${codec} -> ${frame.codec} mid-stream — ending so the reader reopens`);
      end();
      consumer.stop();
      return;
    }
    if (!readable.push(frame.data)) consumer.pause?.();
  });
  consumer.on("budget", (notice) => readable.emit("budget", notice));
  consumer.on("stop", end);
  consumer.on("error", (err) => readable.destroy(err));
  return readable;
}
