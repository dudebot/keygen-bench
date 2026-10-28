import assert from "node:assert/strict";
import test from "node:test";
import { Player } from "../web/classic/core/player.js";

const RATE = 44100;
const boundary = 135552;
const trace = [[0, 0, 0, 0], [boundary, 1, 0, 1], [boundary + 2117, 1, 1, 1]];

const playerAt = (time) => Object.assign(Object.create(Player.prototype), {
  trace,
  audio: { currentTime: time, duration: 10, paused: true },
  run: { audio: { duration: 10 } },
  song: { bpm: 125, speed: 6 },
});

test("order boundaries survive media-clock rounding to microseconds", () => {
  const player = playerAt(Number((boundary / RATE).toFixed(6)));
  const state = player.state();
  assert.equal(state.order, 1);
  assert.equal(state.row, 0);
  assert.equal(state.traceIndex, 1);
  assert.equal(state.rowFrac, 0);
  assert.equal(state.playing, false);
});

test("times a sample before the order boundary remain in the previous order", () => {
  const player = playerAt((boundary - 1) / RATE);
  assert.equal(player.state().order, 0);
});

test("row boundaries use the same sample-aligned lookup", () => {
  const player = playerAt(Number(((boundary + 2117) / RATE).toFixed(6)));
  assert.equal(player.state().order, 1);
  assert.equal(player.state().row, 1);
});

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
};
const settle = () => new Promise((ok) => setImmediate(ok));

function audioFixture(t) {
  const download = deferred(), activation = deferred(), contexts = [];
  class Audio extends EventTarget {
    paused = false; currentTime = 3; duration = 10; src = "song.mp3";
    pause() { this.paused = true; this.dispatchEvent(new Event("pause")); }
    play() { this.paused = false; this.dispatchEvent(new Event("play")); return Promise.resolve(); }
  }
  class Context {
    currentTime = 0; destination = {}; resumed = 0; closed = false; sources = [];
    constructor() { contexts.push(this); }
    resume() { this.resumed++; return activation.promise; }
    decodeAudioData() { return Promise.resolve({ duration: 10 }); }
    createBufferSource() {
      const node = { connect() {}, disconnect() {}, start() { this.started = true; }, stop() { this.stopped = true; } };
      this.sources.push(node); return node;
    }
    close() { this.closed = true; return Promise.resolve(); }
  }
  const globals = { AudioContext: Context, fetch: () => download.promise, requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} };
  const previousGlobals = {};
  for (const [key, value] of Object.entries(globals)) {
    const previous = globalThis[key]; globalThis[key] = value;
    previousGlobals[key] = previous;
  }
  const audio = new Audio();
  const player = new Player({ base: "/" }, { trace: [[0, 0, 0, 0], [44100, 0, 1, 0]], audio: { duration: 10 }, media: { wav: "song.flac" } }, { channels: 0, instruments: [], patterns: [], orders: [0] }, audio);
  t.after(() => {
    player.destroy();
    for (const [key, value] of Object.entries(previousGlobals)) { if (value === undefined) delete globalThis[key]; else globalThis[key] = value; }
  });
  return { player, audio, contexts, activation, download, downloaded: () => download.resolve({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }) };
}

test("Loop activates Web Audio in the tap and preserves MP3 until handoff succeeds", async (t) => {
  const f = audioFixture(t), pending = f.player.setLoop(true);
  assert.equal(f.contexts[0].resumed, 1, "resume must be called before the download resolves");
  assert.equal(f.audio.paused, false);
  f.downloaded(); await settle();
  assert.equal(f.audio.paused, false, "a pending activation must not silence MP3");
  f.activation.resolve(); await pending;
  assert.equal(f.audio.paused, true);
  assert.equal(f.player.playing, true);
  assert.equal(f.player.audio.currentTime, 3);
  assert.equal(f.player.looping, true);
});

test("failed Web Audio activation leaves the original playing and resets Loop", async (t) => {
  const f = audioFixture(t), pending = f.player.setLoop(true);
  f.activation.reject(new Error("NotAllowedError")); await pending;
  assert.equal(f.player.audio, f.audio);
  assert.equal(f.player.playing, true);
  assert.equal(f.player.looping, false);
  assert.equal(f.contexts[0].closed, true);
  f.downloaded();
});

test("failed loop download leaves the original playing", async (t) => {
  const f = audioFixture(t), pending = f.player.setLoop(true);
  f.activation.resolve(); f.download.resolve({ ok: false, status: 404 }); await pending;
  assert.equal(f.player.audio, f.audio);
  assert.equal(f.player.playing, true);
  assert.equal(f.player.looping, false);
});

test("turning Loop off during download cancels the handoff", async (t) => {
  const f = audioFixture(t), pending = f.player.setLoop(true);
  await f.player.setLoop(false);
  f.activation.resolve(); f.downloaded(); await pending;
  assert.equal(f.player.audio, f.audio);
  assert.equal(f.player.playing, true);
  assert.equal(f.contexts[0].closed, true);
});

test("Stop during loop loading remains stopped at zero after handoff", async (t) => {
  const f = audioFixture(t), pending = f.player.setLoop(true);
  f.player.stop(); f.activation.resolve(); f.downloaded(); await pending;
  assert.equal(f.player.playing, false);
  assert.equal(f.player.audio.currentTime, 0);
  assert.equal(f.contexts[0].sources.length, 0);
});

test("Stop cancels a Play awaiting context resume", async (t) => {
  const f = audioFixture(t), pending = f.player.setLoop(true);
  f.player.stop(); f.activation.resolve(); f.downloaded(); await pending;
  const resumed = deferred();
  f.contexts[0].resume = () => resumed.promise;
  const play = f.player.play();
  f.player.stop(); resumed.resolve(); await play;
  assert.equal(f.player.playing, false);
  assert.equal(f.contexts[0].sources.length, 0);
  await f.player.play();
  assert.equal(f.player.playing, true);
  await f.player.setLoop(false);
  assert.equal(f.player.playing, true);
  assert.equal(f.player.audio.loop, false);
});

test("switching tracks disposes pending loop audio without starting it", async (t) => {
  const f = audioFixture(t), pending = f.player.setLoop(true);
  f.player.destroy(); f.activation.resolve(); f.downloaded(); await pending;
  assert.equal(f.contexts[0].closed, true);
  assert.equal(f.contexts[0].sources.length, 0);
});
