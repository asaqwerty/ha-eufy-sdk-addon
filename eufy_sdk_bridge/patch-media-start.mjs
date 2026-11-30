// asaqwerty fork patch — start a T8530's live media through a T8021 Wi-Fi bridge.
//
// The T8021 answers CMD_GATEWAYINFO at header version 1 (RSA), so eufy-sdk derives only the 16-byte
// AES-128-ECB "set-payload" key (trace `level2-set-payload-only`, cipher_id 38), never the AES-256-GCM session
// key. The T8530 counts as a station-attached camera (parent T8021 != its own serial), and upstream's attached
// media start is the level-2 1350/cmd-1003 envelope, which needs the GCM key. So `sharedLiveSourceFor` throws
// StationKeyUnavailableError before anything is sent, and /stream and /audio both fail.
//
// Fix (same idea as the lock's set-payload routing):
//   EDIT 1 (P2PSession.startLiveMedia): on an attached start with only the ECB key held, send the start the
//     way eufy-security-client starts a Wi-Fi video lock (isLockWifiVideo): the direct CMD_START_REALTIME_MEDIA
//     (1003) int command in the clear (1003 is not in that client's encrypted-command list), body
//     `u32 LE channel ‖ RSA modulus hex in 128-byte chunks`. The camera RSA-wraps each keyframe's media key for
//     that modulus, which P2PSession.decodeVideoFrame already unwraps — no session key needed for media.
//   EDIT 2 (P2PSession.stopLiveMedia): the stop twin — the 1004 int command sealed AES-128-ECB under the
//     set-payload key, encryption type 2, as eufy-security-client sends it.
//   EDIT 3 (P2PCommandRouter.sharedLiveSourceFor): resolve the session with `level2Sender: "set-payload"`, so
//     the ECB key satisfies the attached camera's key wait instead of throwing.
// A station holding the GCM key (e.g. a HomeBase 3) is unaffected: edit 1 only applies with no GCM key.
//
// Strict like patch-video-lock.mjs: each anchor must match exactly once or the build fails, and after
// writing, the patched bundle is imported and the new start/stop frames are checked byte-for-byte.

import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const path = process.argv[2];
if (!path) {
  console.error("[patch-media-start] usage: node patch-media-start.mjs <path to eufy-sdk dist/index.js>");
  process.exit(2);
}
const MARK = "/* asaqwerty: t8021-media-start */";
const fail = (msg) => {
  console.error(`[patch-media-start] REFUSING: ${msg}. The SDK layout changed; re-verify before patching. File: ${path}`);
  process.exit(1);
};

let src = readFileSync(path, "utf8");
if (src.includes(MARK)) {
  console.log("[patch-media-start] already patched — nothing to do.");
} else {
  const once = (re, label) => {
    const hits = src.match(new RegExp(re.source, re.flags.includes("g") ? re.flags : re.flags + "g")) ?? [];
    if (hits.length !== 1) fail(`expected the ${label} exactly once, found ${hits.length}`);
  };

  // EDIT 1 — attached start.
  const START = /if \((homeBaseAttached\d*)\) \{(\s*)this\.tracedDatagramGaps = 0;(\s*)const key = this\.connectAddress && this\.level2Key \? this\.attachedStartKey\(channel\) : void 0;/;
  once(START, "attached media start");
  src = src.replace(START, (m, flag, ws1, ws2) =>
    `if (${flag}) {${ws1}this.tracedDatagramGaps = 0;${ws1}${MARK}${ws1}` +
      `if (!this.level2Key && this.level2EcbKey) {${ws1}` +
      `  this.trace({ phase: "media-command", topology: "attached", action: "start", level2: false, key: "rsa" });${ws1}` +
      `  if (!this.connectAddress) { this.trace({ phase: "media-command-unsent", reason: "address" }); return; }${ws1}` +
      `  const value = Buffer.allocUnsafe(4);${ws1}` +
      `  value.writeUInt32LE(channel >>> 0, 0);${ws1}` +
      `  const data = Buffer.concat([${ws1}` +
      `    buildCommandHeader(this.seqNumber, CMD_START_REALTIME_MEDIA),${ws1}` +
      `    buildRawCommandPayload(Buffer.concat([value, stringWithLength(this.rsaModulus())]), channel, 0)${ws1}` +
      `  ]);${ws1}` +
      `  this.seqNumber = this.seqNumber + 1 & 65535;${ws1}` +
      `  this.send(this.connectAddress, RequestMessageType.DATA, data);${ws1}` +
      `  if (process.env.BRIDGE_DEBUG_P2P) console.log(\`[t8021-media] \${this.cfg.stationSn} ch\${channel} start sent (clear 1003 + RSA modulus) t=\${Date.now()}\`);${ws1}` +
      `  return;${ws1}` +
      `}${ws2}const key = this.connectAddress && this.level2Key ? this.attachedStartKey(channel) : void 0;`,
  );

  // EDIT 2 — attached stop.
  const STOP = /\} else if \(this\.level2Key\) \{(\s*)this\.sendMediaPayloadLevel2\(CMD_STOP_REALTIME_MEDIA, channel, accountId, \{\}\);(\s*)\} else if \(!(homeBaseAttached\d*) &&/;
  once(STOP, "attached media stop");
  src = src.replace(STOP, (m, ws1, ws2, flag) =>
    `} else if (this.level2Key) {${ws1}this.sendMediaPayloadLevel2(CMD_STOP_REALTIME_MEDIA, channel, accountId, {});${ws2}` +
      `} else if (${flag} && this.level2EcbKey && this.connectAddress) {${ws1}` +
      `const data = Buffer.concat([${ws1}` +
      `  buildCommandHeader(this.seqNumber, CMD_STOP_REALTIME_MEDIA),${ws1}` +
      `  buildRawCommandPayload(encryptP2PData(paddingP2PData(body), this.level2EcbKey), channel, 2)${ws1}` +
      `]);${ws1}` +
      `this.seqNumber = this.seqNumber + 1 & 65535;${ws1}` +
      `this.send(this.connectAddress, RequestMessageType.DATA, data);${ws1}` +
      `if (process.env.BRIDGE_DEBUG_P2P) console.log(\`[t8021-media] \${this.cfg.stationSn} ch\${channel} stop sent (1004, set-payload key) t=\${Date.now()}\`);${ws2}` +
      `} else if (!${flag} &&`,
  );

  // EDIT 3 — let the set-payload key satisfy the shared live source's key wait.
  const ROUTER = /(async sharedLiveSourceFor\(sn, opts = \{\}, continuous = false\) \{\s*const \{[^}]*\} = await this\.resolveSession\(sn, \{\s*waitLevel2: "soft",\s*requireLevel2ForAttached: true,)/;
  once(ROUTER, "sharedLiveSourceFor session resolution");
  src = src.replace(ROUTER, `$1 level2Sender: "set-payload",`);

  // EDIT 4 — trace (low volume): each keyframe that changes the stream's codec on a set-payload-key-only session,
  // with the frame header's stream type, fps and geometry. The T8530 was measured switching HEVC -> H.264 about one
  // second into a stream; this names what triggers it.
  const CODEC = /this\.lastCodec = sniffAnnexbCodec\(unit\.data\) \?\? this\.lastCodec;/;
  once(CODEC, "keyframe codec sniff");
  src = src.replace(
    CODEC,
    (m) =>
      `${m} if (this.t8021Codec !== this.lastCodec && this.session.level2EcbKey && !this.session.level2Key) {` +
      ` const h = f.data; if (process.env.BRIDGE_DEBUG_P2P) console.log(\`[t8021-media] \${this.session.cfg?.stationSn} ch\${this.channel} keyframe codec ` +
      `\${this.t8021Codec ?? "-"} -> \${this.lastCodec}` +
      ` (hdr streamType=\${h.length > 13 ? h[5] : "?"} fps=\${h.length > 13 ? h.readUInt16LE(8) : "?"}` +
      ` \${h.length > 13 ? h.readUInt16LE(10) + "x" + h.readUInt16LE(12) : "?"}) t=\${Date.now()}\`);` +
      ` this.t8021Codec = this.lastCodec; }`,
  );

  // Every identifier the injected code names must be a top-level binding in the bundle.
  for (const name of [
    "buildCommandHeader",
    "buildRawCommandPayload",
    "stringWithLength",
    "encryptP2PData",
    "paddingP2PData",
  ]) {
    if (!new RegExp(`^function ${name}\\(`, "m").test(src)) fail(`top-level function ${name} not found`);
  }
  for (const name of ["CMD_START_REALTIME_MEDIA", "CMD_STOP_REALTIME_MEDIA", "RequestMessageType"]) {
    if (!new RegExp(`^(var|const|let) ${name}\\b`, "m").test(src)) fail(`top-level binding ${name} not found`);
  }
  writeFileSync(path, src);
}

// Behavioural self-check against the patched bundle: an attached start/stop on an ECB-key-only session.
const sdk = await import(pathToFileURL(path).href);
const ecb = Buffer.alloc(16, 9);
const session = new sdk.P2PSession({ stationSn: "T8021P0000000000", p2pDid: "XXXXXXX-000000-XXXXX" });
const sent = [];
session.connectAddress = { address: "203.0.113.1", port: 32100 };
session.level2EcbKey = ecb;
session.send = (_addr, _type, data) => sent.push(data);
session.startLiveMedia(3, "account", true);
session.stopLiveMedia(3, "account", true);
const check = (cond, what) => cond || fail(`self-check: ${what}`);
check(sent.length === 2, `expected 2 frames, got ${sent.length}`);
const [start, stop] = sent;
check(start.readUInt16LE(8) === 1003, "start command id");
check(start[16] === 3 && start[17] === 0, "start channel 3, signCode 0 (clear)");
check(start.readUInt32LE(20) === 3, "start value = channel");
check(/^[0-9a-f]{256}$/.test(start.subarray(24, 24 + 256).toString("latin1")), "start carries the RSA modulus");
check(start.subarray(24).toString("latin1") === session.rsaModulusHex, "modulus matches the session's RSA key");
check(stop.readUInt16LE(8) === 1004, "stop command id");
check(stop[16] === 3 && stop[17] === 2, "stop channel 3, encryption type 2");
const { createDecipheriv } = await import("node:crypto");
const d = createDecipheriv("aes-128-ecb", ecb, null);
d.setAutoPadding(false);
const plain = Buffer.concat([d.update(stop.subarray(20)), d.final()]);
check(plain.readUInt32LE(0) === 3, "stop body = channel, sealed under the set-payload key");
console.log("[patch-media-start] OK — attached T8021 media start/stop patched and self-checked: " + path);
process.exit(0);
