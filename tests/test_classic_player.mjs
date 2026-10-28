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

function audioFixture(t, restart = 0) {
  class Audio extends EventTarget {
    paused = false; currentTime = 3; duration = 10; src = "song.mp3"; loop = false;
    plays = 0; pauses = 0;
    pause() { this.pauses++; this.paused = true; this.dispatchEvent(new Event("pause")); }
    play() { this.plays++; this.paused = false; this.dispatchEvent(new Event("play")); return Promise.resolve(); }
  }
  const oldRAF = globalThis.requestAnimationFrame, oldCancel = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = () => 1; globalThis.cancelAnimationFrame = () => {};
  const audio = new Audio();
  const player = new Player({ base: "/" }, {
    trace: [[0, 0, 0, 0], [44100, 1, 0, 1], [88200, 1, 1, 1]],
    audio: { duration: 10 }, media: { audio: "song.mp3" },
  }, { restart, channels: 0, instruments: [], patterns: [], orders: [0] }, audio);
  t.after(() => {
    player.destroy();
    if (oldRAF === undefined) delete globalThis.requestAnimationFrame; else globalThis.requestAnimationFrame = oldRAF;
    if (oldCancel === undefined) delete globalThis.cancelAnimationFrame; else globalThis.cancelAnimationFrame = oldCancel;
  });
  return { player, audio };
}

test("Loop on/off keeps the playing audio, position, source and output session", async (t) => {
  const { player, audio } = audioFixture(t);
  assert.equal(player.canLoop, true, "looping needs no lossless asset or Web Audio");
  for (const on of [true, false, true, false]) {
    await player.setLoop(on);
    assert.equal(player.audio, audio);
    assert.equal(player.playing, true);
    assert.equal(audio.currentTime, 3);
    assert.equal(audio.src, "song.mp3");
    assert.equal(audio.loop, on);
    assert.equal(audio.plays, 0);
    assert.equal(audio.pauses, 0);
  }
});

test("Loop does not start paused audio or undo Stop", async (t) => {
  const { player, audio } = audioFixture(t);
  player.stop();
  await player.setLoop(true); await player.setLoop(false);
  assert.equal(player.playing, false);
  assert.equal(audio.currentTime, 0);
  assert.equal(audio.plays, 0);
  await player.play();
  assert.equal(player.playing, true);
});

test("a nonzero XM restart loops on the same element at the traced restart", async (t) => {
  const { player, audio } = audioFixture(t, 1);
  await player.setLoop(true);
  assert.equal(audio.loop, false, "native whole-file looping cannot implement a nonzero restart");
  audio.paused = true; audio.currentTime = 10;
  audio.dispatchEvent(new Event("ended"));
  assert.equal(audio.currentTime, 1);
  assert.equal(audio.plays, 1);
  assert.equal(player.audio, audio);
  assert.equal(player.playing, true);
});

test("Loop off and Stop prevent a queued end event restarting playback", async (t) => {
  const { player, audio } = audioFixture(t, 1);
  await player.setLoop(true); await player.setLoop(false);
  audio.paused = true; audio.dispatchEvent(new Event("ended"));
  assert.equal(audio.plays, 0);
  await player.setLoop(true); player.stop();
  audio.dispatchEvent(new Event("ended"));
  assert.equal(audio.plays, 0);
  assert.equal(audio.currentTime, 0);
});

test("destroy disables native looping and ignores stale end events", async (t) => {
  const { player, audio } = audioFixture(t, 1);
  await player.setLoop(true); player.destroy();
  audio.dispatchEvent(new Event("ended"));
  assert.equal(audio.loop, false);
  assert.equal(audio.plays, 0);
  assert.equal(audio.src, "");
});

test("rejected end-of-loop Play is handled and the next explicit Play can recover", async (t) => {
  const { player, audio } = audioFixture(t, 1);
  await player.setLoop(true);
  const play = audio.play;
  audio.play = () => Promise.reject(new Error("NotAllowedError"));
  audio.paused = true; audio.dispatchEvent(new Event("ended"));
  await new Promise((ok) => setImmediate(ok));
  assert.equal(player.playing, false);
  audio.play = play; await player.play();
  assert.equal(player.playing, true);
});

function seamlessFixture(t) {
  const f = audioFixture(t, 1), download = {};
  download.promise = new Promise((ok) => { download.resolve = ok; });
  const previous = Object.fromEntries(["navigator", "AudioContext", "fetch"].map((key) => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  const session = { type: "auto" }, contexts = [];
  class Context {
    state = "running"; currentTime = 0; destination = {}; sources = []; resumes = 0;
    constructor() { if (globalThis.navigator?.audioSession) assert.equal(session.type, "playback", "select the music session BEFORE creating Web Audio"); contexts.push(this); }
    resume() { this.resumes++; return Promise.resolve(); }
    decodeAudioData() { return Promise.resolve({ duration: 10, sampleRate: RATE, length: RATE * 10 }); }
    createBufferSource() {
      const node = { connect() {}, disconnect() {}, start(...args) { this.args = args; }, stop() { this.stopped = true; } };
      this.sources.push(node); return node;
    }
    close() { this.state = "closed"; return Promise.resolve(); }
  }
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { audioSession: session } });
  Object.defineProperty(globalThis, "AudioContext", { configurable: true, value: Context });
  Object.defineProperty(globalThis, "fetch", { configurable: true, value: () => download.promise });
  t.after(() => { for (const [key, descriptor] of Object.entries(previous)) { if (descriptor) Object.defineProperty(globalThis, key, descriptor); else delete globalThis[key]; } });
  f.player.run.media.wav = "song.flac";
  return { ...f, contexts, session, downloaded: () => download.resolve({ ok: true, arrayBuffer: async () => new ArrayBuffer(8) }), failed: () => download.resolve({ ok: false, status: 404 }) };
}

test("gapless preparation selects music playback and resumes in the gesture while MP3 continues", async (t) => {
  const f = seamlessFixture(t), ready = f.player.setLoop(true);
  assert.equal(f.contexts[0].resumes, 1);
  assert.equal(f.audio.paused, false);
  f.downloaded(); await ready;
  assert.equal(f.audio.paused, true);
  assert.equal(f.audio.src, "song.mp3", "retain the working native fallback");
  assert.equal(f.player.playing, true);
  assert.equal(f.player.audio.currentTime, 3);
});

test("gapless loop wraps to the traced restart on the sample clock without another Play or source", async (t) => {
  const f = seamlessFixture(t), ready = f.player.setLoop(true);
  f.downloaded(); await ready;
  const context = f.contexts[0], node = context.sources[0];
  context.currentTime = 7 - 1 / RATE;
  assert(Math.abs(f.player.audio.currentTime - (10 - 1 / RATE)) < 1e-10);
  context.currentTime = 7;
  assert.equal(f.player.audio.currentTime, 1);
  context.currentTime = 7 + 1 / RATE;
  assert(Math.abs(f.player.audio.currentTime - (1 + 1 / RATE)) < 1e-10);
  await f.player.setLoop(false); await f.player.setLoop(true);
  assert.equal(context.sources.length, 1, "loop toggles must update the live node in place");
  assert.equal(node.stopped, undefined);
  assert.equal(f.audio.plays, 0);
});

test("failed lossless fetch keeps the native player running", async (t) => {
  const f = seamlessFixture(t), ready = f.player.setLoop(true);
  f.failed(); await ready;
  assert.equal(f.player.audio, f.audio); assert.equal(f.player.playing, true); assert.equal(f.player.looping, true);
  const retry = f.player.setLoop(true); await retry;
  assert.equal(f.player.audio, f.audio);
});

test("Loop off and Stop during preparation never start stale audio", async (t) => {
  const f = seamlessFixture(t), ready = f.player.setLoop(true);
  await f.player.setLoop(false); f.downloaded(); await ready;
  assert.equal(f.player.audio, f.audio); assert.equal(f.contexts[0].sources.length, 0);
  const stopped = f.player.setLoop(true); f.player.stop(); await stopped;
  assert.equal(f.player.playing, false); assert.equal(f.player.audio.currentTime, 0);
  assert.equal(f.contexts[1].sources.length, 0);
});

test("Stop cancels a pending gapless Play and a failed activation recovers with the retained MP3", async (t) => {
  const f = seamlessFixture(t), ready = f.player.setLoop(true);
  f.downloaded(); await ready; f.player.stop();
  const context = f.contexts[0]; let resume;
  context.resume = () => new Promise((ok) => { resume = ok; });
  const play = f.player.play(); f.player.stop(); resume(); await play;
  assert.equal(f.player.playing, false);
  context.resume = () => Promise.reject(new Error("NotAllowedError"));
  await f.player.play();
  assert.equal(f.player.audio, f.audio); assert.equal(f.player.playing, true);
});

test("a resolved-but-suspended audio context never replaces audible MP3 playback", async (t) => {
  const f = seamlessFixture(t), ready = f.player.setLoop(true);
  f.contexts[0].state = "suspended"; f.downloaded(); await ready;
  assert.equal(f.player.audio, f.audio); assert.equal(f.player.playing, true);
  assert.equal(f.contexts[0].sources.length, 0);
});

test("a track change disposes the pending decoded loop before it can start", async (t) => {
  const f = seamlessFixture(t), ready = f.player.setLoop(true);
  f.player.destroy(); f.downloaded(); await ready;
  assert.equal(f.contexts[0].state, "closed"); assert.equal(f.contexts[0].sources.length, 0);
});

test("desktop browsers without Audio Session still prepare seamless loops", async (t) => {
  const f = seamlessFixture(t);
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/145", platform: "Linux x86_64", maxTouchPoints: 0 } });
  const ready = f.player.setLoop(true);
  assert.equal(f.contexts.length, 1);
  f.downloaded(); await ready;
  assert.notEqual(f.player.audio, f.audio);
  assert.equal(f.player.playing, true);
});

test("iOS without Audio Session keeps the known-working native player", async (t) => {
  const f = seamlessFixture(t);
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X)", platform: "iPhone" } });
  await f.player.setLoop(true);
  assert.equal(f.contexts.length, 0);
  assert.equal(f.player.audio, f.audio);
  assert.equal(f.player.playing, true);
});

test("an iPad using a desktop user agent also requires the iOS music session", async (t) => {
  const f = seamlessFixture(t);
  Object.defineProperty(globalThis, "navigator", { configurable: true, value: { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)", platform: "MacIntel", maxTouchPoints: 5 } });
  await f.player.setLoop(true);
  assert.equal(f.contexts.length, 0);
  assert.equal(f.player.audio, f.audio);
});
