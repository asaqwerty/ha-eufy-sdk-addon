// asaqwerty: classic T8520 reported lock state. OFFLINE SELF-CHECKED, NOT HARDWARE VERIFIED.
// Integration: immediately AFTER the existing patch-lock-status.mjs COPY/RUN pair, add:
// COPY patch-lock-status-classic.mjs /patch-lock-status-classic.mjs
// RUN node /patch-lock-status-classic.mjs "$(node -e "process.stdout.write(require.resolve('@mega-yfue/eufy-sdk'))")"
// Do not replace/change the T8530 startup/poll worker. This patch only decodes inbound reports.
// After deploy, operate the garage lock with user authorization and confirm
// binary_sensor.garage_door_locked follows lock.garage_door in both directions.
// This requires the T8520 to actually emit a 1351/1955 status document (already
// recognized by awaitKeyedReply); it cannot fix a command-only optimistic transition.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createCipheriv } from 'node:crypto';

const path = process.argv[2];
if (!path) { console.error('usage: node patch-lock-status-classic.mjs <SDK dist/index.js>'); process.exit(2); }
const fail = (s) => { throw new Error(`[patch-lock-status-classic] REFUSING: ${s}; re-verify SDK layout. File: ${path}`); };
const MARK = '/* asaqwerty: classic-lock-reported-state-v1 */';
let src = readFileSync(path, 'utf8');
const count = (s, n) => s.split(n).length - 1;
const selector = 'var isClassicWifiLock = (ctx) => ctx.deviceType === DeviceType.LOCK_WIFI && typeof ctx.serial === "string" && ctx.serial.startsWith("T8520") && ctx.serial.charAt(6) === "2";';
if (count(src, selector) !== 1) fail('classic Wi-Fi selector moved');
if (!src.includes(MARK)) {
  const edit = (a, b) => {
    if (count(src, a) !== 1) fail(`expected anchor exactly once (${a.slice(0, 65)}), found ${count(src, a)}`);
    src = src.replace(a, b);
  };
  // Registry identity MUST win over any frame-supplied serial. The model selector
  // requires both type 51 and the classic Wi-Fi serial pattern, not type alone.
  edit('      source: "p2p-frame",\n      ...f,\n      deviceType: deviceSn ? this.registry.require(deviceSn).raw?.device_type : void 0',
`      source: "p2p-frame",
      ...f,
      serial: deviceSn,
      deviceType: deviceSn ? this.registry.require(deviceSn).raw?.device_type : void 0`);
  edit(`function nativeReport(signal) {
  if (signal.source !== "p2p-frame" || !isVideoSmartLock(signal) || signal.commandId !== VIDEO_LOCK_CMD.NOTIFY || signal.json?.cmd !== VIDEO_LOCK_CMD.STATUS)
    return void 0;
  const report = signal.json.payload;
  return report?.code === 0 ? report : void 0;
}`, `function nativeReport(signal) {
  ${MARK}
  if (signal.source !== "p2p-frame" || !(isVideoSmartLock(signal) || isClassicWifiLock(signal)) || signal.commandId !== VIDEO_LOCK_CMD.NOTIFY || signal.json?.cmd !== VIDEO_LOCK_CMD.STATUS)
    return void 0;
  const report = signal.json.payload;
  // Preserve video-lock decoding exactly; classic reports must be settled as well
  // as successful. A bare command acknowledgement is never reported lock state.
  if (isClassicWifiLock(signal) && nativeState(report?.slState) === void 0)
    return void 0;
  return report?.code === 0 ? report : void 0;
}`);
  if (count(src, MARK) !== 1) fail('marker count');
  writeFileSync(path, src);
}
if (count(src, MARK) !== 1) fail('marker count');

// No login, connect, or query. Exercise the real frame router, model decoder,
// registry, Device coercion and valued propertyChanged announcement together.
const sdk = await import(pathToFileURL(path).href);
const check = (v, s) => v || fail(`self-check: ${s}`);
const client = new sdk.EufyMega({ country: 'US', autoRealtime: false, storedSnapshotCache: false });
client.deviceState = () => ({}); // unrelated diagnostic snapshot, no cloud reads
client.p2p.resolveSession = async () => fail('unexpected transport access');
const announcements = [];
client.on('propertyChanged', (p) => announcements.push(p));
const held = [];
const classic = 'T8520Q2021330B14';
const install = (sn, deviceType, model) => {
  const rec = { deviceType, model, params: { 6000: '4' } };
  const dev = sdk.Device.fromRecord(sn, rec);
  held.push(dev);
  client.registry.devices = [...client.registry.devices, { sn, model, raw: { device_type: deviceType }, params: rec.params }];
  client.liveDevices.set(sn, new WeakRef(dev));
  client.boundParamIds.set(sn, new Set([6000, 6001]));
  return dev;
};
const dev = install(classic, 51, 'T8520');
const frame = (payload, extra = {}) => ({ channel: 0, commandId: 1351, json: { cmd: 1955, payload }, ...extra });
const receive = (sn, payload, extra) => client.onP2PFrame(sn, frame(payload, extra));
const raw = (sn) => client.registry.dpParams.get(sn)?.[6000];
const lockedEvent = (sn, value) => announcements.some((p) => p.deviceSn === sn && p.property === 'locked' && p.value === value);

// Synthetic ECB frame through the real P2P session parser, with no socket opened.
const session = new sdk.P2PSession({ stationSn: classic, p2pDid: 'XXXXXXX-000000-XXXXX' });
session.level1Key = Buffer.alloc(16, 7);
session.send = () => fail('unexpected send');
session.on('data', (f) => client.onP2PFrame(classic, f));
const bytes = Buffer.from(JSON.stringify({ cmd: 1955, payload: { code: 0, slState: '3' } }));
const padded = Buffer.alloc(Math.ceil(bytes.length / 16) * 16); bytes.copy(padded);
const cipher = createCipheriv('aes-128-ecb', session.level1Key, null); cipher.setAutoPadding(false);
session.handleFrame({ commandId: 1351, channel: 0, signCode: 1 }, Buffer.concat([cipher.update(padded), cipher.final()]), 1);
check(raw(classic) === '3' && dev.getProperty('locked')?.value === false, 'classic encrypted status updates param 6000 and boolean property');
check(lockedEvent(classic, false), 'classic unlock valued property announcement');
receive(classic, { code: 0, slState: '4' }, { serial: 'spoofed-frame-serial' });
check(raw(classic) === '4' && dev.getProperty('locked')?.value === true && lockedEvent(classic, true), 'resolved serial wins; classic lock announcement');
const rejected = [
  { code: 1, slState: '3' }, { code: -1, slState: '3' },
  { slState: '3' }, { code: '0', slState: '3' }, { code: 0 },
  ...['0', '1', '2', '', ' 3', '5', 3, 4, null].map((slState) => ({ code: 0, slState }))
];
const before = announcements.length;
for (const p of rejected) receive(classic, { ...p, slBattery: '12' });
receive(classic, { code: 0, slState: '3' }, { commandId: 1350 });
receive(classic, { code: 0, slState: '3' }, { json: { cmd: 1961, payload: { code: 0, slState: '3' } } });
check(raw(classic) === '4' && announcements.length === before && client.registry.dpParams.get(classic)?.[6001] === void 0, 'errors, unsettled reports and command acknowledgements ignored');

// Negative selectors still get a lock capability via 6000: rejection must come
// from model identity, not an absent capability. Spoofed frame identity cannot help.
for (const [sn, type, model] of [
  ['T8520Q1021330B14', 51, 'T8520'], ['T8510Q2021330B14', 51, 'T8510'],
  ['T8520Q2021330B15', 54, 'T8520'], ['offline-camera', 30, 'T8410']
]) {
  install(sn, type, model);
  const n = announcements.length;
  receive(sn, { code: 0, slState: '3' }, { serial: classic, deviceType: 51 });
  check(raw(sn) === void 0 && announcements.length === n, `other identity untouched: ${sn}/${type}`);
}
const unresolved = announcements.length;
receive('unresolved', { code: 0, slState: '3' }, { serial: classic, deviceType: 51 });
check(raw('unresolved') === void 0 && announcements.length === unresolved, 'unresolved registry identity rejected');

const video = 'T8530OFFLINETEST';
const videoDev = install(video, 55, 'T8530');
receive(video, { code: 0, slState: '3', slBattery: '80' });
check(raw(video) === '3' && videoDev.getProperty('locked')?.value === false && lockedEvent(video, false), 'video status and valued announcement preserved');
check(client.registry.dpParams.get(video)?.[6001] === '80', 'video battery decoding preserved');
receive(video, { code: 0, slState: '4' });
check(raw(video) === '4' && lockedEvent(video, true), 'video locked decode preserved');
const videoBefore = announcements.length;
receive(video, { code: 1, slState: '3' });
check(raw(video) === '4' && announcements.length === videoBefore, 'video error handling preserved');
// Existing video behavior allows battery-only reports; do not impose the new
// classic settled-state gate on this path.
receive(video, { code: 0, slState: '0', slBattery: '79' });
check(raw(video) === '4' && client.registry.dpParams.get(video)?.[6001] === '79', 'video battery-only report preserved');
console.log('[patch-lock-status-classic] OK — decoder/identity/valued-announcement self-checks passed (hardware validation pending): ' + path);
process.exit(0);
