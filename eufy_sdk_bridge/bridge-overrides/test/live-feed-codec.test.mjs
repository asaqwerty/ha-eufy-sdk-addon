// asaqwerty fork: the single-codec gate in readableFromLive (bridge-overrides/src/live-feed.mjs).
// Run from a ha-eufy-sdk-bridge 0.7.2 checkout with the override copied over src/live-feed.mjs.
import { EventEmitter } from "node:events";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readableFromLive } from "../src/live-feed.mjs";

class FakeConsumer extends EventEmitter {
  stopped = 0;
  pause() {}
  resume() {}
  stop() {
    this.stopped++;
  }
  key(codec, tag) {
    this.emit("video", { data: Buffer.from(tag), keyframe: true, codec });
  }
  delta(codec, tag) {
    this.emit("video", { data: Buffer.from(tag), keyframe: false, codec });
  }
}

function drain(readable) {
  const chunks = [];
  readable.on("data", (c) => chunks.push(c.toString()));
  const ended = new Promise((r) => readable.on("end", r));
  return { chunks, ended };
}

test("skips the opening H.265 GOP and starts on the H.264 keyframe that follows (T8530 via T8021)", async () => {
  let t = 0;
  const consumer = new FakeConsumer();
  const r = readableFromLive(consumer, { now: () => t });
  const { chunks } = drain(r);
  consumer.key("h265", "K5");
  consumer.delta("h265", "d5");
  t = 400;
  consumer.key("h264", "K4");
  consumer.delta("h264", "d4");
  await new Promise((res) => setImmediate(res));
  assert.deepEqual(chunks, ["K4", "d4"]);
});

test("streams H.265 when no H.264 keyframe arrives within the wait", async () => {
  let t = 0;
  const consumer = new FakeConsumer();
  const r = readableFromLive(consumer, { now: () => t, preferWaitMs: 2500 });
  const { chunks } = drain(r);
  consumer.key("h265", "K1");
  consumer.delta("h265", "d1");
  t = 2600;
  consumer.key("h265", "K2");
  consumer.delta("h265", "d2");
  await new Promise((res) => setImmediate(res));
  assert.deepEqual(chunks, ["K2", "d2"]);
});

test("starts at once on an H.264 keyframe", async () => {
  const consumer = new FakeConsumer();
  const { chunks } = drain(readableFromLive(consumer));
  consumer.key("h264", "K");
  consumer.delta("h264", "d");
  await new Promise((res) => setImmediate(res));
  assert.deepEqual(chunks, ["K", "d"]);
});

test("ends cleanly when a later keyframe changes the codec, and stops the consumer", async () => {
  const consumer = new FakeConsumer();
  const r = readableFromLive(consumer);
  const { chunks, ended } = drain(r);
  consumer.key("h264", "K");
  consumer.key("h265", "X");
  consumer.delta("h265", "x");
  await ended;
  assert.deepEqual(chunks, ["K"]);
  assert.equal(consumer.stopped >= 1, true);
});

test("a consumer stop after a codec-change end does not push past EOF", async () => {
  const consumer = new FakeConsumer();
  const r = readableFromLive(consumer);
  const { ended } = drain(r);
  consumer.key("h264", "K");
  consumer.key("h265", "X");
  consumer.emit("stop");
  await ended;
});

// Replaces upstream's "openReadable is still preferred when the SDK offers it" (stream-live-fallback.test.mjs),
// which this override deliberately reverses: only live() carries each frame's codec.
test("liveFeedOpener prefers live() (gated) over openReadable when both are offered", async () => {
  const { liveFeedOpener } = await import("../src/live-feed.mjs");
  let readables = 0;
  const consumer = new FakeConsumer();
  const open = liveFeedOpener({ live: async () => consumer, openReadable: async () => (readables++, null) });
  const r = await open();
  const { chunks } = drain(r);
  consumer.key("h264", "K");
  await new Promise((res) => setImmediate(res));
  assert.deepEqual(chunks, ["K"]);
  assert.equal(readables, 0);
});

test("liveFeedOpener falls back to openReadable without live()", async () => {
  const { liveFeedOpener } = await import("../src/live-feed.mjs");
  const feed = { tag: "readable" };
  assert.equal(await liveFeedOpener({ openReadable: async () => feed })(), feed);
  assert.equal(liveFeedOpener({}), undefined);
});
