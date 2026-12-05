/**
 * ocp-ptt.js — live push-to-talk over the signal WebSocket (CONTRACT "PTT").
 *
 *   control : {type:"ptt", channel, op:"req"|"release"}  ->  grant | deny | floor | release
 *   audio   : binary WS frame [0x50][8-byte channel id][2-byte seq][Opus 20 ms]
 *
 * Capture: AudioWorklet (48 kHz mono, 960-sample blocks) -> WebCodecs AudioEncoder (Opus, 20 ms).
 * Playback: WebCodecs AudioDecoder -> ~200 ms jitter buffer on a Web Audio clock.
 * Without AudioEncoder the page is receive-only; without AudioDecoder PTT is unavailable.
 * A turn nobody heard (recipient offline) is handed back through onMissed(blob, seconds)
 * so the page can send it as a voice-note msg (F6.3): a MediaRecorder runs beside the encoder.
 */
(function (root) {
  'use strict';

  var CAN_ENCODE = typeof AudioEncoder !== 'undefined' && typeof AudioData !== 'undefined';
  var CAN_DECODE = typeof AudioDecoder !== 'undefined' && typeof EncodedAudioChunk !== 'undefined';
  var JITTER_S = 0.2;
  var MAX_TURN_S = 30;

  var cfg = null;                 // { getWs, send, me, onState, onMissed }
  var cur = null;                 // current outgoing turn
  var decoders = new Map();       // channel hex -> { dec, next }
  var playCtx = null;

  function init(c) { cfg = c; }
  function supported() { return { encode: CAN_ENCODE, decode: CAN_DECODE }; }

  function hex(buf) { return Array.prototype.map.call(new Uint8Array(buf), function (b) { return b.toString(16).padStart(2, '0'); }).join(''); }
  function unhex(h) { return Uint8Array.from(h.match(/../g), function (b) { return parseInt(b, 16); }); }

  // 1:1 channel id, same on both ends: sha256("ptt|dm|<low>|<high>")[0..8]
  async function dmChannel(a, b) {
    var pair = [a, b].sort();
    var d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('ptt|dm|' + pair[0] + '|' + pair[1]));
    return hex(d).slice(0, 16);
  }

  function state(s) { try { cfg && cfg.onState && cfg.onState(s); } catch (e) {} }

  // ── talking ────────────────────────────────────────────────
  async function press(peerOcp) {
    if (!cfg || cur) return;
    if (!CAN_ENCODE) { state({ state: 'unsupported', reason: 'encode' }); return; }
    var ws = cfg.getWs();
    if (!ws || ws.readyState !== 1) { state({ state: 'denied', reason: 'offline' }); return; }
    var channel = await dmChannel(cfg.me(), peerOcp);
    cur = { channel: channel, peer: peerOcp, granted: false, cancelled: false, seq: 0, chunks: [], t0: 0 };
    cfg.send({ type: 'ptt', channel: channel, op: 'req', to: peerOcp });
    state({ state: 'requesting' });
  }

  function release() {
    if (!cur) return;
    var t = cur;
    if (!t.granted) { t.cancelled = true; }
    cfg.send({ type: 'ptt', channel: t.channel, op: 'release' });
    stopCapture(t);
    setTimeout(function () { if (cur === t) cur = null; }, 3000);   // never stay stuck if the server's release is lost
  }

  async function startCapture(t) {
    try {
      t.stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, channelCount: 1 } });
      if (t.cancelled || cur !== t) { t.stream.getTracks().forEach(function (x) { x.stop(); }); return; }
      t.ctx = new AudioContext({ sampleRate: 48000 });
      await t.ctx.audioWorklet.addModule('/ocp-ptt-worklet.js');
      t.enc = new AudioEncoder({
        output: function (chunk) {
          var ws = cfg.getWs();
          if (!ws || ws.readyState !== 1 || t.done) return;
          var body = new Uint8Array(chunk.byteLength);
          chunk.copyTo(body);
          var f = new Uint8Array(11 + body.length);
          f[0] = 0x50; f.set(unhex(t.channel), 1);
          f[9] = (t.seq >> 8) & 255; f[10] = t.seq & 255; t.seq = (t.seq + 1) & 0xffff;
          f.set(body, 11);
          ws.send(f);
        },
        error: function (e) { console.warn('[PTT] encoder error:', e && e.message); }
      });
      t.enc.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1, bitrate: 24000 });
      var src = t.ctx.createMediaStreamSource(t.stream);
      t.node = new AudioWorkletNode(t.ctx, 'ocp-pcm');
      var ts = 0;
      t.node.port.onmessage = function (ev) {
        if (t.done) return;
        var pcm = ev.data;
        var ad = new AudioData({ format: 'f32-planar', sampleRate: 48000, numberOfFrames: pcm.length, numberOfChannels: 1, timestamp: ts, data: pcm });
        ts += 20000;
        t.enc.encode(ad); ad.close();
      };
      src.connect(t.node);
      // Beside the live stream: a normal recording, used if nobody was listening (voice-note fallback).
      try {
        t.rec = new MediaRecorder(t.stream, { audioBitsPerSecond: 16000 });
        t.rec.ondataavailable = function (e) { if (e.data && e.data.size) t.chunks.push(e.data); };
        t.rec.onstop = function () { t.recDone = true; if (t.missedPending) deliverMissed(t); };
        t.rec.start(200);
      } catch (e) { t.rec = null; }
      t.t0 = Date.now();
      state({ state: 'talking' });
    } catch (e) {
      console.warn('[PTT] capture failed:', e && e.message);
      state({ state: 'denied', reason: 'mic' });
      cfg.send({ type: 'ptt', channel: t.channel, op: 'release' });
      stopCapture(t);
    }
  }

  function stopCapture(t) {
    if (t.done) return;
    t.done = true;
    try { if (t.enc && t.enc.state !== 'closed') { t.enc.flush().catch(function () {}).then(function () { try { t.enc.close(); } catch (e) {} }); } } catch (e) {}
    try { t.node && t.node.disconnect(); } catch (e) {}
    try { t.stream && t.stream.getTracks().forEach(function (x) { x.stop(); }); } catch (e) {}
    try { t.ctx && t.ctx.close(); } catch (e) {}
    if (t.rec && t.rec.state !== 'inactive') { try { t.rec.stop(); } catch (e) {} }
    t.stopMs = Date.now();
    // 'cur' stays until the server's release arrives (it carries the "heard" flag)
    if (t.cancelled) cur = null;
  }

  // ── control messages from the server ───────────────────────
  function onControl(m) {
    if (!cfg || !m) return;
    if (m.op === 'grant') {
      if (cur && cur.channel === m.channel) {
        cur.granted = true;
        if (cur.cancelled) { cfg.send({ type: 'ptt', channel: m.channel, op: 'release' }); cur = null; return; }
        startCapture(cur);
        state({ state: 'granted', listeners: m.listeners });
      }
    } else if (m.op === 'deny') {
      if (cur && cur.channel === m.channel) { var t = cur; cur = null; stopCapture(t); }
      state({ state: 'denied', reason: m.reason });
    } else if (m.op === 'floor') {
      state({ state: 'floor', speaker: m.speaker });
    } else if (m.op === 'release') {
      if (cur && cur.channel === m.channel && m.speaker === undefined) {
        var t2 = cur; cur = null;
        stopCapture(t2);
        state({ state: 'idle', reason: m.reason });
        if (m.heard === false && t2.granted) finishMissed(t2);
      } else {
        state({ state: 'idle', speaker: m.speaker });
      }
    }
  }

  // nobody heard the turn: hand the recording over as a voice note (once the recorder has flushed)
  function finishMissed(t) {
    if (!t.rec) return;
    t.missedPending = true;
    if (t.recDone) deliverMissed(t);
    else if (t.rec.state !== 'inactive') { try { t.rec.stop(); } catch (e) {} }
  }
  function deliverMissed(t) {
    if (t.delivered || !t.chunks.length) return;
    t.delivered = true;
    var secs = Math.max(1, Math.round(((t.stopMs || Date.now()) - t.t0) / 1000));
    var blob = new Blob(t.chunks, { type: (t.rec && t.rec.mimeType) || 'audio/webm' });
    try { cfg.onMissed && cfg.onMissed(t.peer, blob, Math.min(secs, MAX_TURN_S)); } catch (e) {}
  }


  // ── playback ───────────────────────────────────────────────
  function ensurePlayCtx() {
    if (!playCtx) playCtx = new (root.AudioContext || root.webkitAudioContext)({ sampleRate: 48000 });
    if (playCtx.state === 'suspended') playCtx.resume().catch(function () {});
    return playCtx;
  }

  function onAudio(buf) {
    if (!CAN_DECODE) return;
    var a = new Uint8Array(buf);
    if (a.length < 12 || a[0] !== 0x50) return;
    var channel = hex(a.subarray(1, 9));
    var seq = (a[9] << 8) | a[10];
    var d = decoders.get(channel);
    if (!d) {
      var ctx = ensurePlayCtx();
      d = { next: 0, last: Date.now() };
      d.dec = new AudioDecoder({
        output: function (ad) {
          try {
            var n = ad.numberOfFrames, f32 = new Float32Array(n);
            ad.copyTo(f32, { planeIndex: 0, format: 'f32-planar' });
            ad.close();
            var ab = ctx.createBuffer(1, n, 48000);
            ab.copyToChannel(f32, 0);
            var src = ctx.createBufferSource();
            src.buffer = ab; src.connect(ctx.destination);
            var now = ctx.currentTime;
            if (d.next < now + 0.01) d.next = now + JITTER_S;       // (re)prime the ~200 ms jitter buffer
            src.start(d.next);
            d.next += n / 48000;
          } catch (e) {}
        },
        error: function (e) { console.warn('[PTT] decoder error:', e && e.message); decoders.delete(channel); }
      });
      d.dec.configure({ codec: 'opus', sampleRate: 48000, numberOfChannels: 1 });
      decoders.set(channel, d);
    }
    d.last = Date.now();
    try {
      d.dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: seq * 20000, data: a.subarray(11) }));
    } catch (e) {}
  }

  // free idle decoders
  setInterval(function () {
    var now = Date.now();
    decoders.forEach(function (d, k) {
      if (now - d.last > 5000) { try { d.dec.close(); } catch (e) {} decoders.delete(k); }
    });
  }, 5000);

  root.OcpPtt = { init: init, supported: supported, press: press, release: release, onControl: onControl, onAudio: onAudio, dmChannel: dmChannel };
})(typeof self !== 'undefined' ? self : globalThis);
