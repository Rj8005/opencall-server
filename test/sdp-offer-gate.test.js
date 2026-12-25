'use strict';
// X2: a direct-path sdp_offer must not create a PeerConnection / call
// getUserMedia unless this tab has a user-answered incoming call, or an
// outgoing call already in progress to that peer. initWebRTC/handleOffer
// live inline in pwa/index.html (not standalone modules), so this extracts
// their source and runs them in a minimal sandbox with every external
// reference (DOM, RTCPeerConnection, getUserMedia, wsSend) mocked — no
// network, no real media devices.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = fs.readFileSync(path.join(__dirname, '../pwa/index.html'), 'utf8');

function extractFunction(src, name) {
  const re = new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\(');
  const m = re.exec(src);
  assert.ok(m, name + ' not found in index.html');
  const start = m.index;
  let i = src.indexOf('{', start);
  let depth = 0;
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) break; }
  }
  return src.slice(start, i + 1);
}

// Minimal fake element: enough surface for the getElementById targets
// initWebRTC/handleOffer touch (local-video, remote-video, remote-audio,
// btn-video, tap-to-hear).
function fakeEl() {
  const el = {
    style: {}, classList: { add() {}, remove() {} },
    _srcObject: null,
    set srcObject(v) { this._srcObject = v; },
    get srcObject() { return this._srcObject; },
    play() { return Promise.resolve(); },
    appendChild() {},
  };
  Object.defineProperty(el, 'innerHTML', { set() {}, get() { return ''; } });
  return el;
}

class FakeTrack { constructor(kind) { this.kind = kind; this.enabled = true; } }
class FakeStream {
  constructor(tracks) { this._tracks = tracks || [new FakeTrack('audio')]; }
  getTracks() { return this._tracks; }
  getAudioTracks() { return this._tracks.filter((t) => t.kind === 'audio'); }
  getVideoTracks() { return this._tracks.filter((t) => t.kind === 'video'); }
}

function makeSandbox({ getUserMediaImpl } = {}) {
  const sent = [];
  const gumCalls = [];
  let pcInstances = [];

  class FakePeerConnection {
    constructor(cfg) { this.cfg = cfg; this.signalingState = 'stable'; this.senders = []; pcInstances.push(this); }
    addTrack(t) { this.senders.push(t); }
    getSenders() { return this.senders; }
    async createOffer() { return { type: 'offer', sdp: 'v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\nm=audio 9 UDP/TLS/RTP/SAVPF 0\r\n' }; }
    async createAnswer() { return { type: 'answer', sdp: 'v=0\r\no=- 0 0 IN IP4 127.0.0.1\r\nm=audio 9 UDP/TLS/RTP/SAVPF 0\r\n' }; }
    async setLocalDescription(desc) { if (desc && desc.type === 'rollback') this.signalingState = 'stable'; else this.signalingState = 'stable'; }
    async setRemoteDescription() {}
    async addIceCandidate() {}
    close() {}
  }

  const sandbox = {
    console,
    Date,
    setTimeout,
    MediaStream: FakeStream,
    RTCIceCandidate: function (c) { return c; },
    RTCSessionDescription: function (d) { return d; },
    RTCPeerConnection: FakePeerConnection,
    RTC_CFG: { iceServers: [] },
    navigator: {
      mediaDevices: {
        getUserMedia: (constraints) => {
          gumCalls.push(constraints);
          if (getUserMediaImpl) return getUserMediaImpl(constraints);
          return Promise.resolve(new FakeStream([new FakeTrack('audio')]));
        },
      },
    },
    document: {
      getElementById: (id) =>
        ['local-video', 'remote-video', 'remote-audio', 'btn-video', 'tap-to-hear'].includes(id) ? fakeEl() : null,
      createElement: () => fakeEl(),
      body: { appendChild() {} },
    },
    OcpUx: { humanError: () => 'error' },
    toast() {},
    doHangup() {},
    endCall() {},
    saveContact() {},
    startTimer() {},
    stopRingtone() {},
    stopRingback() {},
    updateVideoLayout() {},
    wsSend: async (obj) => { sent.push(obj); },
    // mutable call state — exactly the globals initWebRTC/handleOffer read/write
    pc: null,
    localStream: null,
    videoStream: null,
    isVideo: false,
    isVideoCall: false,
    callId: null,
    callWith: null,
    callMode: null,
    pendingCall: null,
    iceCandidateQueue: [],
    timerInterval: null,
    _iceWasConnected: false,
    _unexpectedSdpOfferCount: 0,
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(extractFunction(SRC, 'flushIce'), ctx);
  vm.runInContext(extractFunction(SRC, 'initWebRTC'), ctx);
  vm.runInContext(extractFunction(SRC, 'handleOffer'), ctx);
  return { ctx, sandbox, sent, gumCalls, pcInstances };
}

const OFFER_SDP = 'v=0\r\no=- 1 1 IN IP4 127.0.0.1\r\ns=-\r\nt=0 0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 0\r\na=sendrecv\r\n';

test('X2a: an sdp_offer with NO call announced or answered must not call getUserMedia or send sdp_answer', async () => {
  const { ctx, gumCalls, sent } = makeSandbox();
  // No prior 'incoming_call'/'answer'/'ringing' — callId/callWith/callMode are all null.
  Object.assign(ctx, { OFFER: OFFER_SDP, FROM: 'ocp:' + 'a'.repeat(64) });
  await vm.runInContext('handleOffer(OFFER, FROM)', ctx, { timeout: 2000 });
  // The two assertions below are run separately so a failure in one still
  // reports the other; see the commit message for the pre-fix result.
  assert.strictEqual(gumCalls.length, 0, 'getUserMedia was called with no call in progress');
  assert.strictEqual(sent.filter((m) => m.type === 'sdp_answer').length, 0, 'an sdp_answer was sent for an unsolicited offer');
});

test('X2b: a user-answered incoming call still completes (getUserMedia called, sdp_answer sent)', async () => {
  const { ctx, sandbox, gumCalls, sent } = makeSandbox();
  // Mirrors doAnswer(): callId/callWith/callMode are set by the time the real
  // offer (sdp_offer) arrives.
  sandbox.callId = 'call-1';
  sandbox.callWith = 'ocp:' + 'a'.repeat(64);
  sandbox.callMode = 'direct';
  sandbox.pendingCall = { callId: 'call-1', from: sandbox.callWith };
  await vm.runInContext('handleOffer(OFFER, FROM)', vm.createContext(Object.assign(ctx, { OFFER: OFFER_SDP, FROM: sandbox.callWith })));
  assert.strictEqual(gumCalls.length, 1, 'getUserMedia should be called exactly once for an answered call');
  const answers = sent.filter((m) => m.type === 'sdp_answer');
  assert.strictEqual(answers.length, 1, 'exactly one sdp_answer should be sent');
});

test('X2b: an outgoing call in progress to that peer still completes if the far end offers first', async () => {
  const { ctx, sandbox, gumCalls, sent } = makeSandbox();
  // Mirrors the 'ringing' handler on the caller side: callId/callWith/callMode
  // are set as soon as the server acks the outgoing call, before 'answered'.
  sandbox.callId = 'call-2';
  sandbox.callWith = 'ocp:' + 'b'.repeat(64);
  sandbox.callMode = 'direct';
  await vm.runInContext('handleOffer(OFFER, FROM)', vm.createContext(Object.assign(ctx, { OFFER: OFFER_SDP, FROM: sandbox.callWith })));
  assert.strictEqual(gumCalls.length, 1, 'getUserMedia should be called for an active outgoing call to that peer');
});

test('X2b: an sdp_offer claiming to be from a DIFFERENT peer than the active call is ignored', async () => {
  const { ctx, sandbox, gumCalls, sent } = makeSandbox();
  sandbox.callId = 'call-3';
  sandbox.callWith = 'ocp:' + 'c'.repeat(64);
  sandbox.callMode = 'direct';
  const attackerOcp = 'ocp:' + 'd'.repeat(64);
  await vm.runInContext('handleOffer(OFFER, FROM)', vm.createContext(Object.assign(ctx, { OFFER: OFFER_SDP, FROM: attackerOcp })));
  assert.strictEqual(gumCalls.length, 0, 'getUserMedia must not be called for an offer spoofing a different peer');
  assert.strictEqual(sent.filter((m) => m.type === 'sdp_answer').length, 0);
});

test('X2c: a re-offer on an ALREADY-ESTABLISHED call (video toggle / ICE restart) keeps working — no new getUserMedia, answer still sent', async () => {
  const { ctx, sandbox, gumCalls, sent, pcInstances } = makeSandbox();
  // Simulate an already-connected call: pc exists, callId/callWith/callMode set.
  sandbox.callId = 'call-4';
  sandbox.callWith = 'ocp:' + 'e'.repeat(64);
  sandbox.callMode = 'direct';
  const existingPc = new (vm.runInContext('RTCPeerConnection', ctx))({});
  sandbox.pc = existingPc;
  await vm.runInContext('handleOffer(OFFER, FROM)', vm.createContext(Object.assign(ctx, { OFFER: OFFER_SDP, FROM: sandbox.callWith })));
  assert.strictEqual(gumCalls.length, 0, 'a re-offer on an existing pc must not re-acquire media');
  assert.strictEqual(sandbox.pc, existingPc, 'the existing PeerConnection must be reused, not replaced');
  const answers = sent.filter((m) => m.type === 'sdp_answer');
  assert.strictEqual(answers.length, 1, 'the re-offer must still be answered');
});

test('X2d: a guest-link incoming call (/u/<name>, pendingCall.guest=true) still completes', async () => {
  const { ctx, sandbox, gumCalls, sent } = makeSandbox();
  // Mirrors doAnswer() for a guest call: same callMode='direct' path, just
  // with pendingCall.guest=true set by the 'incoming_call' handler.
  sandbox.callId = 'call-5';
  sandbox.callWith = 'ocp:' + 'f'.repeat(64);
  sandbox.callMode = 'direct';
  sandbox.pendingCall = { callId: 'call-5', from: sandbox.callWith, guest: true, fromName: 'Guest caller' };
  await vm.runInContext('handleOffer(OFFER, FROM)', vm.createContext(Object.assign(ctx, { OFFER: OFFER_SDP, FROM: sandbox.callWith })));
  assert.strictEqual(gumCalls.length, 1, 'getUserMedia should be called for an answered guest-link call');
  assert.strictEqual(sent.filter((m) => m.type === 'sdp_answer').length, 1);
});
