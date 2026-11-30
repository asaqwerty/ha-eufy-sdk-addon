// asaqwerty: T8530/T8021 live-status candidate. OFFLINE SELF-CHECKED, NOT HARDWARE VERIFIED.
// Run against the SDK bundle after the sibling patches. No login/network in self-checks.
// STATUS 1955 uses the existing ECB-capable sendControlLevel2, not the GCM-only key wait.
// Old-client control NOTIFY uses the derived level-1 ECB key; preserve that decoder first,
// then try the negotiated ECB key for a structurally valid STATUS report only.
import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { createCipheriv, createDecipheriv } from 'node:crypto';

const path = process.argv[2];
if (!path) { console.error('usage: node patch-lock-status.mjs <SDK dist/index.js>'); process.exit(2); }
const fail = (s) => { throw new Error(`[patch-lock-status] REFUSING: ${s}; re-verify SDK layout. File: ${path}`); };
const MARK = '/* asaqwerty: t8021-lock-status-v1 */';
let src = readFileSync(path, 'utf8');
const count = (s, n) => s.split(n).length - 1;
if (!src.includes(MARK)) {
  const edit = (a, b) => {
    if (count(src, a) !== 1) fail(`expected anchor exactly once (${a.slice(0, 65)}), found ${count(src, a)}`);
    src = src.replace(a, b);
  };
  edit('  async p2pQuery(sn, subCmd, opts = {}) {\n    const { session, channel, accountId } = await this.resolveSession(sn, { waitLevel2: true });',
`  async p2pQuery(sn, subCmd, opts = {}) {
    ${MARK}
    const t8021Status = subCmd === 1955 && this.recordFor(sn)?.raw?.device_type === 55 && this.stationKeyOf(sn).startsWith("T8021");
    const { session, channel, accountId } = await this.resolveSession(sn, { waitLevel2: true, ...(t8021Status ? { level2Sender: "set-payload" } : {}) });`);
  // Do not globally reinterpret signCode 2: on GCM stations it means GCM, and old
  // CONTROL frames can still be sealed with the level-1 derived key.
  edit('    if (header.commandId === CMD_GATEWAYINFO && header.signCode <= 1) {',
`    if (!this.level2Key && this.level2EcbKey && this.cfg.stationSn.startsWith("T8021") && header.commandId === CMD_NOTIFY_PAYLOAD && header.signCode === 2 && payload.length > 0 && payload.length % 16 === 0) {
      const statusText = (bytes) => {
        try {
          const j = JSON.parse(readNullTerminatedString(bytes));
          return j?.cmd === 1955 && j.payload && typeof j.payload === "object";
        } catch { return false; }
      };
      if (!statusText(data)) {
        try {
          const opened = decryptP2PData(payload, this.level2EcbKey);
          if (statusText(opened)) data = opened;
        } catch { /* query timeout surfaces a missing/unreadable report */ }
      }
    }
    if (header.commandId === CMD_GATEWAYINFO && header.signCode <= 1) {`);
  edit('      this.pushClient = push;\n      this.schedulePoll();',
`      this.pushClient = push;
      await this.refreshT8021LockStates(epoch);
      if (epoch !== this.realtimeEpoch) {
        push?.close();
        return this.settleRealtimeGeneration(generation, "superseded");
      }
      this.schedulePoll();`);
  edit('    await this.readTuyaDevices();\n  }\n  /**\n   * Land a poll pass',
`    await this.readTuyaDevices();
    await this.refreshT8021LockStates(this.realtimeEpoch);
  }
  // Coalesce startup/poll passes. Read-only; no actuation, no optimistic state.
  async refreshT8021LockStates(epoch = this.realtimeEpoch) {
    if (this.t8021StatusPending) return this.t8021StatusPending;
    this.t8021StatusPending = (async () => {
      for (const rec of this.registry.list()) {
        if (epoch !== this.realtimeEpoch) return;
        if (rec.raw?.device_type !== 55 || !this.p2p.stationKeyOf(rec.sn).startsWith("T8021")) continue;
        try {
          const ctx = await this.commandContext(rec.sn);
          if (epoch !== this.realtimeEpoch) return;
          if (!ctx.timezone) throw new Error("T8021 lock status: missing timezone");
          const report = await this.p2p.p2pQuery(rec.sn, 1955, { payload: { timezone: ctx.timezone } });
          if (epoch !== this.realtimeEpoch) return;
          if (report.code !== 0 || !["3", "4"].includes(report.slState))
            throw new Error("T8021 lock status: device refused or reported no settled state");
          this.applyRealtimeReport(rec.sn, { params: { 6000: report.slState, ...(report.slBattery !== void 0 ? { 6001: String(report.slBattery) } : {}) } });
        } catch (e) {
          if (epoch === this.realtimeEpoch) this.reportError(e);
        }
      }
    })();
    try { await this.t8021StatusPending; }
    finally { this.t8021StatusPending = void 0; }
  }
  /**
   * Land a poll pass`);
  if (count(src, MARK) !== 1) fail('marker count');
  writeFileSync(path, src);
}

// Instantiate without login; every external operation below is stubbed. Constructors
// do not connect. Exercise the real patched router and session implementation.
const sdk = await import(pathToFileURL(path).href);
const check = (v, s) => v || fail(`self-check: ${s}`);
const client = new sdk.EufyMega({ country: 'US', autoRealtime: false, storedSnapshotCache: false });
const router = client.p2p;
check(router && typeof router.p2pQuery === 'function', 'router reachable');
const key = Buffer.alloc(16, 7);
const session = new sdk.P2PSession({ stationSn: 'T8021P0000000000', p2pDid: 'XXXXXXX-000000-XXXXX' });
session.connectAddress = { address: '203.0.113.1', port: 32100 };
session.level2EcbKey = key;
const sent = [];
session.send = (_a, _t, data) => sent.push(data);
let selected;
router.recordFor = () => ({ raw: { device_type: 55 } });
router.stationKeyOf = () => 'T8021P0000000000';
router.resolveSession = async (_sn, opts) => {
  selected = opts;
  return { session, channel: 3, accountId: 'offline-account' };
};
const query = router.p2pQuery('offline-lock', 1955, { payload: { timezone: 'GMT-07:00' }, timeoutMs: 100 });
await new Promise((r) => setImmediate(r));
check(selected.level2Sender === 'set-payload', 'status key wait uses ECB-capable sender');
check(sent.length === 1, 'one request');
const frame = sent[0];
check(frame.readUInt16LE(8) === 1350 && frame[16] === 3 && frame[17] === 2, '1350 channel 3 encryption type 2');
const d = createDecipheriv('aes-128-ecb', key, null); d.setAutoPadding(false);
const body = Buffer.concat([d.update(frame.subarray(20)), d.final()]).toString().replace(/\0+$/, '');
const j = JSON.parse(body);
check(j.cmd === 1955 && j.mChannel === 3 && j.mValue3 === 0 && j.account_id === 'offline-account' && j.payload.timezone === 'GMT-07:00', 'request envelope');
const report = { cmd: 1955, payload: { code: 0, slState: '4', slBattery: '80' } };
const seal = (value, k) => {
  const b = Buffer.from(JSON.stringify(value));
  const padded = Buffer.alloc(Math.ceil(b.length / 16) * 16); b.copy(padded);
  const c = createCipheriv('aes-128-ecb', k, null); c.setAutoPadding(false);
  return Buffer.concat([c.update(padded), c.final()]);
};
const header = { commandId: 1351, channel: 3, signCode: 2 };
session.handleFrame(header, seal(report, key), 1);
check((await query).slState === '4', 'negotiated-ECB NOTIFY resolves real query');
let decoded;
session.on('data', (f) => { decoded = f; });
session.handleFrame({ ...header, signCode: 1 }, seal(report, session.level1Key), 1);
check(decoded.json?.payload.slState === '4', 'old-client level-1 NOTIFY preserved');
session.handleFrame(header, seal(report, session.level1Key), 1);
check(decoded.json?.payload.slState === '4', 'level-1 CONTROL report with signCode 2 preserved');
session.level2Key = Buffer.alloc(32, 6);
const nonce = Buffer.alloc(12, 2);
const g = createCipheriv('aes-256-gcm', session.level2Key, nonce);
g.setAAD(Buffer.from('eufy security'));
const ct = Buffer.concat([g.update(Buffer.from(JSON.stringify(report))), g.final()]);
session.handleFrame(header, Buffer.concat([g.getAuthTag(), nonce, ct]), 1);
check(decoded.json?.payload.slState === '4', 'existing GCM receive path preserved');
session.level2Key = void 0;
session.handleFrame({ ...header, signCode: 0 }, Buffer.from(JSON.stringify(report)), 1);
check(decoded.json?.payload.slState === '4', 'clear NOTIFY preserved');
session.handleFrame(header, seal({ cmd: 1961, payload: { code: 0 } }, key), 1);
check(!decoded.json, 'ECB fallback scoped to STATUS');
await router.p2pQuery('offline-lock', 1234, { timeoutMs: 1 }).catch(() => {});
check(selected.level2Sender === void 0, 'other queries retain full-key requirement');
router.recordFor = () => ({ raw: { device_type: 54 } });
await router.p2pQuery('offline-lock', 1955, { timeoutMs: 1 }).catch(() => {});
check(selected.level2Sender === void 0, 'other devices retain full-key requirement');

// Startup/poll share a tested worker; avoid getDevice during realtime startup
// because its awaitFirstRealtimeState would wait on the same generation.
const proto = sdk.EufyMega.prototype;
const applied = [], errors = [], calls = [];
const ctx = {
  realtimeEpoch: 1,
  registry: { list: () => [{ sn: 'lock', raw: { device_type: 55 } }, { sn: 'other', raw: { device_type: 54 } }] },
  p2p: { stationKeyOf: () => 'T8021P0000000000', p2pQuery: async (...a) => { calls.push(a); return report.payload; } },
  commandContext: async () => ({ timezone: 'GMT-07:00' }),
  applyRealtimeReport: (...a) => applied.push(a), reportError: (e) => errors.push(e),
};
await proto.refreshT8021LockStates.call(ctx);
check(calls.length === 1 && applied[0][1].params[6000] === '4', 'worker scopes and applies live status');
ctx.p2p.p2pQuery = async () => ({ code: 0, slState: '0' });
await proto.refreshT8021LockStates.call(ctx);
check(errors.length === 1 && applied.length === 1, 'unsettled state fails visibly without invented unlock');
ctx.registry.pollChanges = async () => { throw new Error('offline cloud failure'); };
ctx.readTuyaDevices = async () => {};
ctx.refreshT8021LockStates = async () => calls.push('poll');
await proto.pollOnce.call(ctx);
check(calls.at(-1) === 'poll', 'poll still attempts live read after cloud failure');
const order = [];
const startup = {
  realtimeEpoch: 1, registry: { list: () => [1] },
  readTuyaDevices: async () => {}, mqttScopesInUse: () => [],
  startPush: async () => ({ close() {} }),
  warmWiredP2P: async (r) => r,
  refreshT8021LockStates: async (epoch) => { check(epoch === 1, 'startup epoch'); order.push('read'); },
  schedulePoll: () => order.push('schedule'),
  settleRealtimeGeneration: () => order.push('ready'),
  reportError: (e) => { throw e; },
};
await proto.startRealtimeGeneration.call(startup, { epoch: 1, readiness: { push: { ready: 0, pending: 1, failed: 0 }, wiredP2p: { failed: 0 } }, abort: new AbortController() });
check(order.join(',') === 'read,schedule,ready', 'startup reads before readiness and polling');
console.log('[patch-lock-status] OK — request/receive/worker self-checks passed (hardware validation pending): ' + path);
process.exit(0);
