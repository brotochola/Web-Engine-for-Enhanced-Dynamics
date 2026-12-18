// AudioMixerProcessor.js — AudioWorklet processor for WeedJS
//
// Reads play commands from a SharedArrayBuffer slot array, mixes all active
// sounds with pitch interpolation + equal-power pan, and writes stereo output.
//
// SAB header (4 words): [maxSlots(i32), droppedCount(i32), mixGain(f32), masterVolume(f32)]
//
// SAB slot layout per slot (10 × Int32/Float32, 40 bytes):
//   +0 state   (Int32)   0=free  1=playing  2=claiming (skip)
//   +1 audioId (Int32)
//   +2 pitch   (Float32)
//   +3 pan     (Float32) -1..+1
//   +4 volume  (Float32) 0..1
//   +5 loop    (Int32)   0=once  1=loop
//   +6 unused
//   +7 channel (Int32)   channel index
//   +8 cursor  (Float64, words +8 and +9) fractional sample position
//
// N-659: the cursor is a double. As a Float32 it moved in half samples past 2^22 (87 s at 48 kHz), and a voice at any
// pitch but 1 restarted every block from a rounded place.
//
// AU-5, after the slots: the ear (EAR_WORDS: x, y, height, 1 / floorScaleY, the pan per world x and per world y, valid)
// and each slot's voice (VOICE_STRIDE: uses, flags, x, y, z, radius, volume before the distance, followed entity, its
// generation); SoundManager's layout. A voice with a place is heard from the ear every block, ramped across it.
//
// Levels SAB (debug, separate buffer). Header 4 words, then three rings of the
// same length: post-clamp peak L, post-clamp peak R, mean square.
//   [0] writeIndex (i32, monotonic, published after the ring slot is written)
//   [1] clipSticky (i32, set to 1 when a pre-clamp sample exceeds full scale)

var H = 4; // header ints
var S = 10; // fields per slot (SoundManager.SLOT_SIZE)
// The slot's word where its Float64 cursor starts (SoundManager's SLOT_CURSOR). H and S are even, so a slot's word b
// plus CURSOR is too: the cursor is f64[(b + CURSOR) >> 1].
var CURSOR = 8;
var CH_HEADER = 8;
var CH_STRIDE = 8;
var MAX_CHANNELS = 8;

// Channel header word 6: bumped on every release. The host walks a channel's voice list for
// dead entries only after it moves (SoundManager.CHANNEL_RELEASED, E-46).
var CH_RELEASED = 6;
// Channel header word 7: the mixer's clock, whole ms of audio played (SoundManager.CHANNEL_CLOCK_MS, AU-3): a sound's
// minimum time between plays is measured on it, by every thread.
var CH_CLOCK_MS = 7;
var releasedI32 = null;

var EAR_WORDS = 40;
// AU-8: the ear's words of the channel each channel gets quieter under (+1; 0 none) and its volume then.
var EAR_DUCK_UNDER = 24;
var EAR_DUCK_VOLUME = 32;
// AU-8: the other channel is loud above this peak; the quieter channel goes down over DUCK_ATTACK_S, back over
// DUCK_RELEASE_S.
var DUCK_LOUD = 0.05;
var DUCK_ATTACK_S = 0.08;
var DUCK_RELEASE_S = 1;
// AU-7: the ear's words of each channel's zoomedOutCutoffHz and run-time cutoffHz (SoundManager.EAR_ZOOMED_CUTOFF, EAR_CUTOFF).
var EAR_ZOOMED_CUTOFF = 8;
var EAR_CUTOFF = 16;
var OPEN_HZ = 20000;
// ln(4): the zoomed-out cutoff is reached at zoom 0.25, in equal steps to the ear (of the frequency's log) from zoom 1.
var LN_4 = Math.log(4);
var VOICE_STRIDE = 10;
// AU-6: a channel's word 2, bit 1: paused. Its voices fade out over PAUSE_FADE_S and keep their place.
var CH_PAUSED = 2;
var PAUSE_FADE_S = 0.01;
var VOICE_SPATIAL = 1;
var VOICE_STOPPING = 2;
var VOICE_FOLLOW = 4;
var DEFAULT_SOUND_RADIUS = 3000;
// SoundManager's HALF_VOLUME_SHARE squared: the volume halves a fifth of the way to the radius.
var HALF_SHARE_2 = 0.04;

/**
 * AU-4's curve from the ear at word e, for the voice at word v (SoundManager._computeSpatial's twin: a parity test holds
 * them together). The gain is returned; the pan goes to out[0].
 */
function voiceGain(f32, v, e, out) {
  var dxw = f32[v + 2] - f32[e];
  var dyw = f32[v + 3] - f32[e + 1];
  var dy = dyw * f32[e + 3];
  var dz = f32[v + 4] - f32[e + 2];
  var d2 = dxw * dxw + dy * dy + dz * dz;
  var pan = dxw * f32[e + 4] + dyw * f32[e + 5];
  out[0] = pan < -1 ? -1 : pan > 1 ? 1 : pan;
  var radius = f32[v + 5];
  if (!(radius > 0)) radius = DEFAULT_SOUND_RADIUS;
  var r2 = radius * radius;
  if (!(d2 < r2)) return 0;
  var q = d2 / r2;
  var edge = 1 - q * q;
  var s2 = r2 * HALF_SHARE_2;
  return (s2 / (s2 + d2)) * edge * edge;
}

// The audio thread never takes the channel lock. FREE is enough; the host drops
// dead list entries on the next play. Cursor is cleared only after the
// exchange wins, so a stolen slot keeps the cursor the host just wrote.
function releaseVoice(i32, f64, b) {
  if (Atomics.compareExchange(i32, b, 1, 0) !== 1) return;
  f64[(b + CURSOR) >> 1] = 0;
  if (releasedI32) Atomics.add(releasedI32, CH_RELEASED, 1);
}

function compressorTarget(peak, threshold, ratio) {
  if (!(peak > threshold) || !(ratio > 1) || !(threshold > 0)) return 1;
  var over = peak / threshold;
  var out = threshold * Math.pow(over, 1 / ratio);
  var gain = out / peak;
  if (!(gain < 1)) return 1;
  if (gain < 0) return 0;
  return gain;
}

function smoothGain(env, peak, threshold, ratio, attack, release, dt) {
  var target = compressorTarget(peak, threshold, ratio);
  var time = peak > threshold ? attack : release;
  if (!(time > 0.0001)) time = 0.0001;
  var coeff = 1 - Math.exp(-dt / time);
  return env + (target - env) * coeff;
}

function blockPeak(bufL, bufR, frames) {
  var pk = 0;
  for (var i = 0; i < frames; i++) {
    var a = bufL[i] < 0 ? -bufL[i] : bufL[i];
    if (a > pk) pk = a;
    if (bufR) {
      var b = bufR[i] < 0 ? -bufR[i] : bufR[i];
      if (b > pk) pk = b;
    }
  }
  return pk;
}

function considerVoice(slots, gains, counts, channel, maxKeep, slot, gain) {
  var n = counts[channel];
  if (n < maxKeep) {
    var i = n;
    while (i > 0 && gain > gains[i - 1]) {
      gains[i] = gains[i - 1];
      slots[i] = slots[i - 1];
      i--;
    }
    gains[i] = gain;
    slots[i] = slot;
    counts[channel] = n + 1;
    return;
  }
  if (gain <= gains[n - 1]) return;
  var j = n - 1;
  while (j > 0 && gain > gains[j - 1]) {
    gains[j] = gains[j - 1];
    slots[j] = slots[j - 1];
    j--;
  }
  gains[j] = gain;
  slots[j] = slot;
}

function advanceVoice(i32, f64, b, len, pitch, loop, frames) {
  var c = (b + CURSOR) >> 1;
  var cursor = f64[c];
  if (cursor !== cursor) cursor = 0;
  cursor += frames * pitch;
  if (cursor < 0) {
    f64[c] = cursor; // AU-3: not started yet
    return;
  }
  if (loop) {
    if (len > 0 && cursor >= len) cursor %= len;
    f64[c] = cursor;
    return;
  }
  if (cursor >= len) {
    releaseVoice(i32, f64, b);
    return;
  }
  f64[c] = cursor;
}

// mixVoice's copy for a block whose gains do not move (most blocks of most voices): the ramp's two adds a sample in
// the loop cost the mix half its speed (measure:all v0.18.0 against main, audioMixer -50 %).
function mixVoiceSteady(i32, f64, b, asset, pitch, loop, gL, gR, channelL, channelR, frames) {
  var ch = asset.ch;
  var len = asset.len;
  var ch0 = ch[0];
  var ch1 = asset.nCh > 1 ? ch[1] : null;
  var c = (b + CURSOR) >> 1;
  var start = f64[c];
  var cursor = start;
  var first = 0;
  if (cursor !== cursor) cursor = 0;
  else if (cursor < 0) {
    first = Math.ceil(-cursor / pitch);
    if (!(first < frames)) {
      if (f64[c] === start) f64[c] = cursor + frames * pitch;
      return;
    }
    cursor += first * pitch;
  } else if (loop && cursor >= len) cursor %= len;
  var ended = false;
  for (var i = first; i < frames; i++) {
    if (cursor >= len) {
      if (loop) {
        cursor -= len;
        if (cursor >= len) cursor %= len;
      } else {
        releaseVoice(i32, f64, b);
        ended = true;
        break;
      }
    }
    var idx = ~~cursor;
    var frac = cursor - idx;
    var ni = idx + 1 < len ? idx + 1 : loop ? 0 : idx;
    var s0 = ch0[idx];
    var sN = ch0[ni];
    var sL = s0 + (sN - s0) * frac;
    channelL[i] += sL * gL;
    if (channelR) {
      var sR = sL;
      if (ch1) {
        var r0 = ch1[idx];
        var rN = ch1[ni];
        sR = r0 + (rN - r0) * frac;
      }
      channelR[i] += sR * gR;
    }
    cursor += pitch;
  }
  if (!ended && loop && cursor >= len) cursor %= len;
  if (!ended && f64[c] === start) f64[c] = cursor;
}

function mixVoice(i32, f64, b, asset, pitch, loop, gL, gR, dL, dR, channelL, channelR, frames) {
  var ch = asset.ch;
  var len = asset.len;
  var ch0 = ch[0];
  var ch1 = asset.nCh > 1 ? ch[1] : null;
  var c = (b + CURSOR) >> 1;
  var start = f64[c];
  var cursor = start;
  var first = 0;
  if (cursor !== cursor) cursor = 0;
  else if (cursor < 0) {
    // AU-3: a start later in the frame. The cursor counts up to 0 (pitch a frame); the voice is silent until then.
    first = Math.ceil(-cursor / pitch);
    if (!(first < frames)) {
      if (f64[c] === start) f64[c] = cursor + frames * pitch;
      return;
    }
    cursor += first * pitch;
    gL += first * dL;
    gR += first * dR;
  } else if (loop && cursor >= len) cursor %= len;
  var ended = false;
  for (var i = first; i < frames; i++) {
    if (cursor >= len) {
      if (loop) {
        cursor -= len;
        if (cursor >= len) cursor %= len;
      } else {
        releaseVoice(i32, f64, b);
        ended = true;
        break;
      }
    }
    var idx = ~~cursor;
    var frac = cursor - idx;
    var ni = idx + 1 < len ? idx + 1 : loop ? 0 : idx;
    var s0 = ch0[idx];
    var sN = ch0[ni];
    var sL = s0 + (sN - s0) * frac;
    channelL[i] += sL * gL;
    if (channelR) {
      var sR = sL;
      if (ch1) {
        var r0 = ch1[idx];
        var rN = ch1[ni];
        sR = r0 + (rN - r0) * frac;
      }
      channelR[i] += sR * gR;
    }
    gL += dL;
    gR += dR;
    cursor += pitch;
  }
  if (!ended && loop && cursor >= len) cursor %= len;
  // A slot the host stole for another sound while this one was mixed keeps the cursor the host wrote.
  if (!ended && f64[c] === start) f64[c] = cursor;
}
// AU-7: a two-pole low-pass (two one-pole stages, coefficient a) over a channel's block, in place; its state at lp[o..o+3].
function lowPass(lp, o, channelL, channelR, frames, a) {
  var l1 = lp[o];
  var l2 = lp[o + 1];
  for (var i = 0; i < frames; i++) {
    l1 += (channelL[i] - l1) * a;
    l2 += (l1 - l2) * a;
    channelL[i] = l2;
  }
  lp[o] = l1;
  lp[o + 1] = l2;
  if (!channelR) return;
  var r1 = lp[o + 2];
  var r2 = lp[o + 3];
  for (var j = 0; j < frames; j++) {
    r1 += (channelR[j] - r1) * a;
    r2 += (r1 - r2) * a;
    channelR[j] = r2;
  }
  lp[o + 2] = r1;
  lp[o + 3] = r2;
}

// AudioWorkletGlobalScope: performance missing in some browsers
var now = typeof performance !== 'undefined' && performance.now
  ? function () { return performance.now(); }
  : function () { return Date.now(); };

class MixerProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._ready = false;
    this._i32 = null;
    this._f32 = null;
    // The slot buffer's Float64 view: the slots' cursors (CURSOR).
    this._f64 = new Float64Array(0);
    this._processMs = null;
    this._max = 0;
    this._assets = new Map();
    this._levelsI32 = null;
    this._levelsF32 = null;
    this._levelRing = 0;
    this._levelMask = 0;
    this._levelHeader = 4;
    this._chI32 = null;
    this._chF32 = null;
    this._channelCount = 0;
    this._maxVoices = new Int32Array(MAX_CHANNELS);
    this._maxVoices.fill(32);
    this._env = new Float32Array(MAX_CHANNELS);
    this._env.fill(1);
    this._masterEnv = 1;
    this._clockMs = 0;
    this._pickMax = 0;
    this._pick = [];
    this._pickGain = [];
    this._pickCount = new Int32Array(MAX_CHANNELS);
    this._active = new Int32Array(0);
    this._channelL = [];
    this._channelR = [];
    this._channelFrames = 0;
    // AU-5, per slot: the target volume and pan of this block, the gains it ended on, and which play of the slot that was.
    this._tVol = new Float32Array(0);
    this._tPan = new Float32Array(0);
    this._gL = new Float64Array(0);
    this._gR = new Float64Array(0);
    this._seen = new Int32Array(0);
    this._panOut = new Float32Array(1);
    // AU-6, per channel: the pause fade at the block's start and end (1: playing, 0: paused through).
    this._pauseEnv = new Float32Array(MAX_CHANNELS).fill(1);
    this._pauseFrom = new Float32Array(MAX_CHANNELS).fill(1);
    // AU-7, per channel: the low-pass's two poles, left and right.
    this._lp = new Float32Array(MAX_CHANNELS * 4);
    // AU-8, per channel: its peak last block (before its compressor) and its gain under the channel it makes room for.
    this._channelPeak = new Float32Array(MAX_CHANNELS);
    this._duck = new Float32Array(MAX_CHANNELS).fill(1);
    this._voiceBase = 0;
    this._earBase = 0;
    // A followed entity's place and generation (the page's Transform and spawn generations), or null.
    this._entX = null;
    this._entY = null;
    this._entZ = null;
    this._entGen = null;

    this.port.onmessage = function (e) {
      var d = e.data;
      if (d.type === 'init') {
        this._i32 = new Int32Array(d.sab);
        this._f32 = new Float32Array(d.sab);
        this._f64 = new Float64Array(d.sab, 0, d.sab.byteLength >> 3);
        this._max = d.maxSlots;
        this._bindVoices();
        this._processMs = d.processMsSab ? new Float32Array(d.processMsSab) : null;
        // SoundManager always sends both (N-303 CR-6: the mixer had a direct path for neither, never taken).
        this._levelsI32 = new Int32Array(d.levelsSab);
        this._levelsF32 = new Float32Array(d.levelsSab);
        var ring = ((d.levelsSab.byteLength >> 2) - this._levelHeader) / 3 | 0;
        this._levelRing = ring;
        this._levelMask = ring > 0 ? ring - 1 : 0;
        this._chI32 = new Int32Array(d.channelSab);
        releasedI32 = this._chI32;
        this._chF32 = new Float32Array(d.channelSab);
        this._channelCount = d.channelCount | 0;
        if (!(this._channelCount > 0)) this._channelCount = 1;
        this._setVoiceCap(d.voiceCap);
        this._applyMaxVoices(d.maxVoices);
        this._env.fill(1);
        this._masterEnv = 1;
        this._ready = true;
      } else if (d.type === 'channels') {
        this._channelCount = d.channelCount | 0;
        if (!(this._channelCount > 0)) this._channelCount = 1;
        this._setVoiceCap(d.voiceCap);
        this._applyMaxVoices(d.maxVoices);
        this._env.fill(1);
        this._masterEnv = 1;
      } else if (d.type === 'load') {
        this._assets.set(d.id, { ch: d.channels, len: d.length, nCh: d.channels.length });
      } else if (d.type === 'unload') {
        this._assets.delete(d.id);
      } else if (d.type === 'entities') {
        this._entX = d.x || null;
        this._entY = d.y || null;
        this._entZ = d.z || null;
        this._entGen = d.gen || null;
      }
    }.bind(this);
  }

  /** AU-7: channel's cutoff this block: the lower of its run-time cutoffHz and its zoomedOutCutoffHz at the ear's zoom. */
  _cutoffOf(channel) {
    var e = this._earBase;
    if (e === 0) return OPEN_HZ;
    var f32 = this._f32;
    var hz = f32[e + EAR_CUTOFF + channel];
    if (!(hz > 0) || hz > OPEN_HZ) hz = OPEN_HZ;
    var zoomed = f32[e + EAR_ZOOMED_CUTOFF + channel];
    var zoom = f32[e + 7];
    if (zoomed > 0 && zoomed < OPEN_HZ && zoom > 0 && zoom < 1 && Atomics.load(this._i32, e + 6) === 1) {
      var t = Math.log(1 / zoom) / LN_4;
      if (t > 1) t = 1;
      var z = OPEN_HZ * Math.pow(zoomed / OPEN_HZ, t);
      if (z < hz) hz = z;
    }
    return hz;
  }

  /**
   * AU-8: channel's gain under the channel it makes room for (quieterUnder), after this block: toward its volume while that
   * channel's last peak is above DUCK_LOUD, back toward 1 otherwise. 1 for a channel that makes room for none.
   */
  _duckGain(channel, dt) {
    var e = this._earBase;
    var duck = this._duck;
    var under = e === 0 ? 0 : this._i32[e + EAR_DUCK_UNDER + channel];
    if (!(under > 0)) {
      duck[channel] = 1;
      return 1;
    }
    var loud = this._channelPeak[under - 1] > DUCK_LOUD;
    var target = loud ? this._f32[e + EAR_DUCK_VOLUME + channel] : 1;
    var d = duck[channel];
    var k = 1 - Math.exp(-dt / (loud ? DUCK_ATTACK_S : DUCK_RELEASE_S));
    d += (target - d) * k;
    if (Math.abs(d - target) < 1e-4) d = target;
    duck[channel] = d;
    return d;
  }

  /** AU-5: where the ear and the voices are in the slot buffer, or 0 where it has none. */
  _bindVoices() {
    var ear = H + this._max * S;
    var ok = this._i32 && this._i32.length >= ear + EAR_WORDS + this._max * VOICE_STRIDE;
    this._earBase = ok ? ear : 0;
    this._voiceBase = ok ? ear + EAR_WORDS : 0;
  }

  /** AU-5: a followed entity's place into its voice; when the entity's life is over, the voice stops following it. */
  _follow(i32, f32, v, loop) {
    var gen = this._entGen;
    var idx = i32[v + 7];
    if (!gen || !(idx >= 0) || idx >= gen.length) return;
    var was = i32[v + 8];
    var now = gen[idx];
    // Messages.lifeOver: a reserved life (1 mod 4) that became live (+1) is the same life.
    if (was >= 0 && now !== was && !((was & 3) === 1 && now === was + 1)) {
      var flags = (i32[v + 1] & ~VOICE_FOLLOW) | (loop ? VOICE_STOPPING : 0);
      i32[v + 1] = flags;
      return;
    }
    f32[v + 2] = this._entX[idx];
    f32[v + 3] = this._entY[idx];
    f32[v + 4] = this._entZ ? this._entZ[idx] : 0;
  }

  _setVoiceCap(cap) {
    var n = cap | 0;
    if (n < 1) n = 1;
    if (this._pickMax === n && this._pick.length === MAX_CHANNELS) return;
    this._pickMax = n;
    this._pick = [];
    this._pickGain = [];
    for (var p = 0; p < MAX_CHANNELS; p++) {
      this._pick[p] = new Int32Array(n);
      this._pickGain[p] = new Float32Array(n);
    }
  }

  _applyMaxVoices(list) {
    var cap = this._pickMax > 0 ? this._pickMax : 1;
    for (var i = 0; i < MAX_CHANNELS; i++) {
      var v = (list && list[i]) | 0;
      if (v < 1) v = cap;
      else if (v > cap) v = cap;
      this._maxVoices[i] = v;
    }
  }

  _ensureMixBuffers(frames) {
    if (frames > this._channelFrames) {
      var n = frames < 512 ? 512 : frames;
      for (var i = 0; i < MAX_CHANNELS; i++) {
        this._channelL[i] = new Float32Array(n);
        this._channelR[i] = new Float32Array(n);
      }
      this._channelFrames = n;
    }
    if (this._active.length < this._max) this._active = new Int32Array(this._max);
    if (this._tVol.length < this._max) {
      var m = this._max;
      this._tVol = new Float32Array(m);
      this._tPan = new Float32Array(m);
      this._gL = new Float64Array(m);
      this._gR = new Float64Array(m);
      this._seen = new Int32Array(m);
    }
  }

  _mixChannels(i32, f32, chF, chI, L, R, frames, mixGain, PI_4) {
    var channels = this._channelCount;
    if (channels < 1) channels = 1;
    else if (channels > MAX_CHANNELS) channels = MAX_CHANNELS;
    var pickCount = this._pickCount;
    pickCount.fill(0);
    var pauseStep = frames / (sampleRate * PAUSE_FADE_S);
    var pauseEnv = this._pauseEnv;
    var pauseFrom = this._pauseFrom;
    for (var channel = 0; channel < channels; channel++) {
      this._channelL[channel].fill(0, 0, frames);
      this._channelR[channel].fill(0, 0, frames);
      var pe = pauseEnv[channel];
      pauseFrom[channel] = pe;
      if (chI[CH_HEADER + channel * CH_STRIDE + 2] & CH_PAUSED) pe = pe > pauseStep ? pe - pauseStep : 0;
      else pe = pe < 1 - pauseStep ? pe + pauseStep : 1;
      pauseEnv[channel] = pe;
    }

    var f64 = this._f64;
    var activeN = 0;
    var active = this._active;
    var limit = this._max;
    var hw = chI[5] | 0;
    if (hw > 0 && hw < limit) limit = hw;
    var vb = this._voiceBase;
    var eb = this._earBase;
    var earOn = eb !== 0 && Atomics.load(i32, eb + 6) === 1;
    var panOut = this._panOut;
    for (var s = 0; s < limit; s++) {
      var b = H + s * S;
      if (Atomics.load(i32, b) !== 1) continue;
      if (!this._assets.get(i32[b + 1])) {
        releaseVoice(i32, f64, b);
        continue;
      }
      var voiceChannel = i32[b + 7] & 255;
      if (voiceChannel < 0 || voiceChannel >= channels) voiceChannel = 0;
      // AU-6: paused through: the voice keeps its place and is not mixed; a stop there needs no fade.
      if (pauseEnv[voiceChannel] === 0 && pauseFrom[voiceChannel] === 0) {
        if (vb !== 0 && (i32[vb + s * VOICE_STRIDE + 1] & VOICE_STOPPING) !== 0) releaseVoice(i32, f64, b);
        continue;
      }
      active[activeN++] = s;
      var cb = CH_HEADER + voiceChannel * CH_STRIDE;
      var cVol = chF[cb];
      var tv = f32[b + 4];
      var fading = 0;
      var tp = f32[b + 3];
      if (vb !== 0) {
        var v = vb + s * VOICE_STRIDE;
        var flags = i32[v + 1];
        if (flags & VOICE_FOLLOW) {
          this._follow(i32, f32, v, i32[b + 5]);
          flags = i32[v + 1];
        }
        if (flags & VOICE_STOPPING) {
          tv = 0;
          // Picked by the loudness it fades from.
          fading = this._gL[s] + this._gR[s];
        } else if ((flags & VOICE_SPATIAL) && earOn) {
          tv = f32[v + 6] * voiceGain(f32, v, eb, panOut);
          tp = panOut[0];
        }
      }
      this._tVol[s] = tv;
      this._tPan[s] = tp;
      if (chI[cb + 2] & 1) continue;
      var vol = fading > 0 ? fading : tv * mixGain * cVol;
      if (!(vol > 0)) continue;
      var maxKeep = chI[cb + 2] >> 8;
      if (maxKeep < 1) maxKeep = this._maxVoices[voiceChannel];
      if (maxKeep > this._pickMax) maxKeep = this._pickMax;
      considerVoice(
        this._pick[voiceChannel],
        this._pickGain[voiceChannel],
        pickCount,
        voiceChannel,
        maxKeep,
        s,
        vol
      );
    }

    var keep = this._keep;
    if (!keep || keep.length < this._max) keep = this._keep = new Uint8Array(this._max);
    keep.fill(0);
    for (var channel = 0; channel < channels; channel++) {
      var picked = pickCount[channel];
      var slots = this._pick[channel];
      for (var k = 0; k < picked; k++) keep[slots[k]] = 1;
    }

    for (var n = 0; n < activeN; n++) {
      var s = active[n];
      var b = H + s * S;
      var asset = this._assets.get(i32[b + 1]);
      if (!asset) {
        releaseVoice(i32, f64, b);
        continue;
      }
      var pitch = f32[b + 2];
      if (!(pitch > 0)) pitch = 1;
      var loop = i32[b + 5];
      var stopping = vb !== 0 && (i32[vb + s * VOICE_STRIDE + 1] & VOICE_STOPPING) !== 0;
      var uses = vb !== 0 ? i32[vb + s * VOICE_STRIDE] : -1;
      var fresh = this._seen[s] !== uses;
      this._seen[s] = uses;
      if (!keep[s]) {
        this._gL[s] = 0;
        this._gR[s] = 0;
        if (stopping) releaseVoice(i32, f64, b);
        else advanceVoice(i32, f64, b, asset.len, pitch, loop, frames);
        continue;
      }
      var voiceChannel = i32[b + 7] & 255;
      if (voiceChannel < 0 || voiceChannel >= channels) voiceChannel = 0;
      var cb = CH_HEADER + voiceChannel * CH_STRIDE;
      var pan = this._tPan[s] + chF[cb + 1];
      if (pan > 1) pan = 1;
      else if (pan < -1) pan = -1;
      var vol = this._tVol[s] * mixGain * chF[cb];
      var angle = (pan + 1) * PI_4;
      var endL = Math.cos(angle) * vol;
      var endR = Math.sin(angle) * vol;
      // A new play starts at its own volume (its attack is the recording's); a living one ramps from where it was.
      var startL = fresh ? endL : this._gL[s];
      var startR = fresh ? endR : this._gR[s];
      if (stopping && fresh) {
        startL = 0;
        startR = 0;
      }
      this._gL[s] = endL;
      this._gR[s] = endR;
      // AU-6: the channel's pause fade on top.
      var p0 = pauseFrom[voiceChannel];
      var p1 = pauseEnv[voiceChannel];
      startL *= p0;
      startR *= p0;
      endL *= p1;
      endR *= p1;
      if (startL === endL && startR === endR) {
        mixVoiceSteady(
          i32, f64, b, asset, pitch, loop, startL, startR,
          this._channelL[voiceChannel], R ? this._channelR[voiceChannel] : null, frames
        );
      } else {
        mixVoice(
          i32, f64, b, asset, pitch, loop,
          startL, startR, (endL - startL) / frames, (endR - startR) / frames,
          this._channelL[voiceChannel], R ? this._channelR[voiceChannel] : null, frames
        );
      }
      if (stopping) releaseVoice(i32, f64, b);
    }

    var dt = frames / sampleRate;
    var env = this._env;
    for (var channel = 0; channel < channels; channel++) {
      var cb = CH_HEADER + channel * CH_STRIDE;
      var channelL = this._channelL[channel];
      var channelR = R ? this._channelR[channel] : null;
      var hz = this._cutoffOf(channel);
      if (hz < OPEN_HZ) {
        lowPass(this._lp, channel * 4, channelL, channelR, frames, 1 - Math.exp((-2 * Math.PI * hz) / sampleRate));
      } else {
        this._lp.fill(0, channel * 4, channel * 4 + 4);
      }
      var peak = blockPeak(channelL, channelR, frames);
      var gain = smoothGain(env[channel], peak, chF[cb + 4], chF[cb + 5], chF[cb + 6], chF[cb + 7], dt);
      env[channel] = gain;
      chF[cb + 3] = gain;
      var duck0 = this._duck[channel];
      var duck1 = this._duckGain(channel, dt);
      this._channelPeak[channel] = peak;
      if (duck0 === 1 && duck1 === 1) {
        for (var i = 0; i < frames; i++) {
          L[i] += channelL[i] * gain;
          if (R) R[i] += channelR[i] * gain;
        }
      } else {
        // AU-8: ramped across the block, from the last block's room to this one's.
        var g = gain * duck0;
        var dg = (gain * duck1 - g) / frames;
        for (var i = 0; i < frames; i++) {
          g += dg;
          L[i] += channelL[i] * g;
          if (R) R[i] += channelR[i] * g;
        }
      }
    }
  }

  process(_inputs, outputs) {
    if (!this._ready) return true;

    var t0 = this._processMs ? now() : 0;

    var out = outputs[0];
    var L = out[0];
    var R = out[1];
    if (!L) return true;
    var frames = L.length;

    L.fill(0);
    if (R) R.fill(0);

    var i32 = this._i32;
    var f32 = this._f32;
    var chF = this._chF32;
    var chI = this._chI32;
    var PI_4 = Math.PI * 0.25;
    var mixGain = f32[2];
    if (mixGain < 0) mixGain = 0;
    var masterVol = f32[3];
    var pkL = 0;
    var pkR = 0;
    var sumSq = 0;
    var clipped = 0;
    var channelsOut = R ? 2 : 1;

    this._clockMs += (frames * 1000) / sampleRate;
    if (chI) Atomics.store(chI, CH_CLOCK_MS, this._clockMs | 0);

    this._ensureMixBuffers(frames);
    this._mixChannels(i32, f32, chF, chI, L, R, frames, mixGain, PI_4);

    var dt = frames / sampleRate;
    var mGain = smoothGain(this._masterEnv, blockPeak(L, R, frames), chF[0], chF[1], chF[2], chF[3], dt);
    this._masterEnv = mGain;
    chF[4] = mGain;
    for (var i = 0; i < frames; i++) {
      L[i] *= mGain;
      if (R) R[i] *= mGain;
    }

    for (var i = 0; i < frames; i++) {
      var sL = L[i] * masterVol;
      var aL = sL < 0 ? -sL : sL;
      if (aL > 1) {
        clipped = 1;
        sL = sL < 0 ? -1 : 1;
        aL = 1;
      }
      L[i] = sL;
      if (aL > pkL) pkL = aL;
      if (R) {
        var sR = R[i] * masterVol;
        var aR = sR < 0 ? -sR : sR;
        if (aR > 1) {
          clipped = 1;
          sR = sR < 0 ? -1 : 1;
          aR = 1;
        }
        R[i] = sR;
        if (aR > pkR) pkR = aR;
        sumSq += sL * sL + sR * sR;
      } else {
        sumSq += sL * sL;
      }
    }

    var levelsI = this._levelsI32;
    if (this._levelRing > 0) {
      var idx = Atomics.load(levelsI, 0);
      var slot = idx & this._levelMask;
      var base = this._levelHeader;
      var ring = this._levelRing;
      var lf = this._levelsF32;
      lf[base + slot] = pkL;
      lf[base + ring + slot] = pkR;
      lf[base + ring + ring + slot] = frames > 0 ? sumSq / (frames * channelsOut) : 0;
      if (clipped) Atomics.store(levelsI, 1, 1);
      Atomics.store(levelsI, 0, idx + 1);
    }

    if (this._processMs) {
      this._processMs[0] = now() - t0;
    }
    return true;
  }
}

registerProcessor('weed-audio-mixer', MixerProcessor);
