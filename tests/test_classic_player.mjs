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
