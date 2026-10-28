// Desktop Web Audio already supports sample-clock loops. iOS needs an explicit
// music playback session to avoid changing to its ambient/mute output category.
export function playbackSession() {
  try {
    if (!globalThis.AudioContext) return false;
    const nav = globalThis.navigator;
    if (nav?.audioSession) {
      nav.audioSession.type = "playback";
      return nav.audioSession.type === "playback";
    }
    const ios = /iPad|iPhone|iPod/.test(nav?.userAgent ?? "") || (nav?.platform === "MacIntel" && nav.maxTouchPoints > 1);
    return !ios;
  } catch { return false; }
}

export class LoopAudio extends EventTarget {
  constructor(url, start, end) {
    super();
    this.loopStart = start; this.loopEnd = end; this.loop = true;
    this.paused = true; this.offset = 0; this.node = null;
    this.closed = false; this.playId = 0;
    this.abort = new AbortController();
    this.ctx = new AudioContext();
    // Start activation in the tap, before any fetch/decode continuation.
    const resumed = this.ctx.resume();
    this.ready = Promise.all([resumed, fetch(url, { signal: this.abort.signal }).then((r) => {
      if (!r.ok) throw new Error(`Loop audio: HTTP ${r.status}`);
      return r.arrayBuffer();
    }).then((b) => this.ctx.decodeAudioData(b))]).then(([, buffer]) => {
      if (this.closed) return;
      if (this.ctx.state !== "running") throw new Error("Loop audio is not activated");
      if (buffer.duration + 1 / buffer.sampleRate < end || start >= end) throw new Error("Incomplete loop render");
      // Trim to the canonical pass, so disabling node.loop naturally ends there.
      const frames = Math.min(buffer.length, Math.round(end * buffer.sampleRate));
      if (frames < buffer.length) {
        this.buffer = this.ctx.createBuffer(buffer.numberOfChannels, frames, buffer.sampleRate);
        for (let c = 0; c < buffer.numberOfChannels; c++) this.buffer.copyToChannel(buffer.getChannelData(c).subarray(0, frames), c);
      } else this.buffer = buffer;
      this.loopEnd = this.buffer.duration;
    });
  }
  get duration() { return this.loopEnd; }
  get currentTime() {
    if (this.paused) return this.offset;
    const t = this.offset + this.ctx.currentTime - this.t0, span = this.loopEnd - this.loopStart;
    return this.loop && t >= this.loopEnd ? this.loopStart + ((t - this.loopStart) % span) : Math.min(t, this.loopEnd);
  }
  set currentTime(t) {
    const playing = !this.paused;
    this.halt(); this.offset = Math.max(0, Math.min(t, this.loopEnd));
    if (playing) this.start();
    this.dispatchEvent(new Event("seeked"));
  }
  setLoop(on) {
    // Change the live source flag without stopping or recreating it.
    const offset = this.currentTime;
    this.offset = offset; this.t0 = this.ctx.currentTime; this.loop = on;
    if (this.node) this.node.loop = on;
  }
  start() {
    const node = this.ctx.createBufferSource();
    node.buffer = this.buffer; node.loop = this.loop;
    node.loopStart = this.loopStart; node.loopEnd = this.loopEnd;
    node.connect(this.ctx.destination);
    node.onended = () => {
      if (this.node !== node) return;
      this.node = null; this.paused = true; this.offset = this.loopEnd;
      node.disconnect(); this.dispatchEvent(new Event("ended"));
    };
    if (this.offset >= this.loopEnd) this.offset = 0;
    node.start(0, this.offset);
    this.node = node; this.t0 = this.ctx.currentTime; this.paused = false;
  }
  halt() {
    const node = this.node; this.offset = this.currentTime;
    this.node = null; this.paused = true; node?.stop(); node?.disconnect();
  }
  async play() {
    const id = ++this.playId;
    if (!playbackSession()) throw new Error("Music playback session unavailable");
    const resumed = this.ctx.resume();
    await Promise.all([this.ready, resumed]);
    if (this.closed || id !== this.playId) return;
    if (this.ctx.state !== "running") throw new Error("Loop audio is not activated");
    if (!this.paused) return;
    this.start(); this.dispatchEvent(new Event("play"));
  }
  pause() { ++this.playId; if (this.paused) return; this.halt(); this.dispatchEvent(new Event("pause")); }
  close() {
    if (this.closed) return;
    this.closed = true; this.abort.abort(); this.pause();
    this.ctx.close().catch(() => {});
  }
}
