// asaqwerty fork — live AUDIO passthrough for the doorbell stream.
//
// The stock bridge serves video only (/stream, raw Annex-B) and go2rtc pulls it with `#video=copy`; the
// SDK decodes audio too but the bridge drops it. This adds a second endpoint, /audio/<sn>, that forwards
// the camera's live audio as an elementary stream for go2rtc to combine with the video (go2rtc merges the
// tracks from a stream's multiple sources). It REUSES the same per-camera stream client as /stream, so by
// the SDK's "one pull, many consumers" rule it joins the existing live session instead of opening a second
// P2P pull. go2rtc only pulls /audio while something is watching (the same moment it pulls /stream), so a
// battery doorbell isn't woken on its own. The video path is untouched.
//
// Codec: the T8530 (and most eufy) send AAC-LC, which the SDK hands over as ready-to-concatenate ADTS
// frames — written straight through as an `audio/aac` stream that ffmpeg auto-detects. G.711 A-law and
// AAC-ELD are logged but not yet forwarded (add once a device needs them). The go2rtc source transcodes
// to Opus for WebRTC (see go2rtc-config.mjs).
import { streamClientFor, isSupersededStreamClient } from "../streams.mjs";

export function createAudioHandler(ctx) {
  const cfg = ctx.cfg;
  const open = ctx.streamClientFor ?? streamClientFor;

  return async function handleAudio(req, res, sn) {
    let consumer;
    let closed = false;
    let started = false;
    const stop = () => {
      closed = true;
      try {
        consumer?.stop?.();
      } catch {
        /* best-effort */
      }
    };
    res.once("close", stop);

    try {
      const client = await open(sn, cfg);
      if (closed) return;
      const dev = await client.getDevice(sn);
      const cam = dev.camera?.();
      if (!cam?.live) {
        res.writeHead(404, { "Content-Type": "text/plain" });
        res.end("no live audio on this device");
        return;
      }
      consumer = await cam.live();
      if (closed) {
        stop();
        return;
      }

      let logged = false;
      consumer.on("audio", (frame) => {
        if (!logged) {
          logged = true;
          // Quiet in normal operation; the per-stream codec line is behind BRIDGE_DEBUG_P2P. But if a device
          // sends a codec we do not forward (aac-eld / g711a), say so once un-gated — that is the only
          // signal that a stream has silent audio, and it is actionable, not noise.
          if (process.env.BRIDGE_DEBUG_P2P)
            console.log(`[audio] ${sn} first audio frame codec=${frame?.codec} (${frame?.data?.length ?? 0}B)`);
          else if (frame?.codec && frame.codec !== "aac-lc")
            console.log(`[audio] ${sn} codec ${frame.codec} not forwarded (only aac-lc) — this stream has no audio`);
        }
        if (closed) return;
        if (frame?.codec === "aac-lc" && frame.data?.length) {
          if (!started) {
            res.writeHead(200, { "Content-Type": "audio/aac", "Cache-Control": "no-store", Connection: "close" });
            started = true;
          }
          res.write(frame.data);
        }
        // g711a / aac-eld: not yet forwarded — see module note. The log line above records what a device sends.
      });
      consumer.on("stop", () => {
        try {
          res.end();
        } catch {
          /* already closed */
        }
      });
      consumer.on("error", () => {
        try {
          res.end();
        } catch {
          /* already closed */
        }
      });
    } catch (e) {
      if (!isSupersededStreamClient(e)) console.error(`[audio] ${sn} failed: ${e?.message ?? e}`);
      try {
        if (!res.headersSent) res.writeHead(503, { "Content-Type": "text/plain" });
        res.end();
      } catch {
        /* response already gone */
      }
      stop();
    }
  };
}
