'use strict';
// X2c (DROPLET): the server's direct-path sdp_offer forwarder must only
// relay an offer when callLog has a pending/active call for that (from,to)
// pair — otherwise an unproven socket could make the server hand a
// getUserMedia-triggering offer to an arbitrary target. This extracts the
// real sdp_offer handling block from server/server.js and runs it behind a
// real ws WebSocketServer, with fake (in-memory, test-only) registry/
// metadata/callLog maps standing in for the server's real call state.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const http = require('http');
const { WebSocketServer, WebSocket } = require(path.join(__dirname, '../server/node_modules/ws'));

const SRC = fs.readFileSync(path.join(__dirname, '../server/server.js'), 'utf8');

function extractSdpOfferBlock(src) {
  const start = src.indexOf("if (msg.type === 'sdp_offer') {");
  assert.ok(start !== -1, 'sdp_offer block not found in server.js');
  let depth = 0, i = src.indexOf('{', start);
  for (; i < src.length; i++) {
    if (src[i] === '{') depth++;
    else if (src[i] === '}') { depth--; if (depth === 0) break; }
  }
  return src.slice(start, i + 1);
}

function getCallRole(ws, call) {
  if (ws === call.callerWs) return 'caller';
  if (ws === call.relayWs) return 'relay';
  return null;
}

// Starts a tiny signaling server running ONLY the real extracted sdp_offer
// logic, with fresh fake state per test.
function startFakeServer() {
  const registry = new Map();
  const ocpRegistry = new Map();
  const metadata = new Map();
  const callLog = new Map();
  const pendingCalls = new Map();
  const dropped = [];
  const log = (...args) => { if (args[0] === '!') dropped.push(args.join(' ')); };

  const blockSrc = extractSdpOfferBlock(SRC);
  // eslint-disable-next-line no-new-func
  const makeHandler = new Function(
    'registry', 'ocpRegistry', 'metadata', 'callLog', 'pendingCalls', 'getCallRole', 'log', 'console',
    'return async function handleSdpOffer(ws, msg) {\n' + blockSrc + '\n}'
  );
  const handle = makeHandler(registry, ocpRegistry, metadata, callLog, pendingCalls, getCallRole, log, console);

  const serverSideSockets = []; // index-correlated with connect() call order
  const httpServer = http.createServer();
  const wss = new WebSocketServer({ server: httpServer });
  wss.on('connection', (ws) => {
    serverSideSockets.push(ws);
    ws.on('message', async (data) => {
      let msg; try { msg = JSON.parse(data.toString()); } catch { return; }
      await handle(ws, msg);
    });
  });

  return new Promise((resolve) => {
    httpServer.listen(0, '127.0.0.1', () => {
      const { port } = httpServer.address();
      resolve({ port, httpServer, wss, registry, ocpRegistry, metadata, callLog, pendingCalls, dropped, serverSideSockets });
    });
  });
}

// Connects a client and resolves once the SERVER has also observed the
// connection, returning both the client socket (used to send/receive) and
// the server-side ws instance (the key metadata/registry/ocpRegistry use —
// the same object handle() receives as `ws`, matching the real server).
function connect(env) {
  return new Promise((resolve, reject) => {
    const client = new WebSocket('ws://127.0.0.1:' + env.port);
    client.on('error', reject);
    client.on('open', () => {
      setImmediate(() => resolve({ client, serverWs: env.serverSideSockets[env.serverSideSockets.length - 1] }));
    });
  });
}

function nextMessage(ws, timeoutMs = 500) {
  return new Promise((resolve) => {
    const t = setTimeout(() => resolve(null), timeoutMs);
    ws.once('message', (data) => { clearTimeout(t); resolve(JSON.parse(data.toString())); });
  });
}

async function teardown(env, clients) {
  for (const c of clients) try { c.close(); } catch {}
  await new Promise((r) => env.wss.close(r));
  await new Promise((r) => env.httpServer.close(r));
}

test('X2c: an sdp_offer with NO matching callLog entry is dropped, not forwarded', async () => {
  const env = await startFakeServer();
  const attacker = await connect(env);
  const victim = await connect(env);
  env.metadata.set(attacker.serverWs, { ocpAddress: 'ocp:attacker', number: null });
  env.ocpRegistry.set('ocp:victim', victim.serverWs);
  // No callLog entry for (ocp:attacker, ocp:victim) — no call was ever placed.
  attacker.client.send(JSON.stringify({ type: 'sdp_offer', to: 'ocp:victim', sdp: 'v=0...' }));
  const msg = await nextMessage(victim.client, 300);
  assert.strictEqual(msg, null, 'victim must not receive a forwarded sdp_offer with no call state');
  assert.ok(env.dropped.some((d) => d.includes('no call state')), 'the drop must be logged');
  await teardown(env, [attacker.client, victim.client]);
});

test('X2c: an sdp_offer for a (from,to) pair with a real callLog entry is forwarded (OCP-to-OCP direct call)', async () => {
  const env = await startFakeServer();
  const caller = await connect(env);
  const callee = await connect(env);
  env.metadata.set(caller.serverWs, { ocpAddress: 'ocp:caller', number: null });
  env.ocpRegistry.set('ocp:callee', callee.serverWs);
  // Mirrors the 'call' handler: callLog.set(callId, {from, to, ...}) at the
  // 'ringing' step, before any sdp_offer is sent.
  env.callLog.set('call-1', { from: 'ocp:caller', to: 'ocp:callee', startedAt: Date.now(), mode: 'direct' });
  caller.client.send(JSON.stringify({ type: 'sdp_offer', to: 'ocp:callee', sdp: 'v=0...real...' }));
  const msg = await nextMessage(callee.client, 500);
  assert.ok(msg, 'callee should receive the forwarded sdp_offer');
  assert.strictEqual(msg.type, 'sdp_offer');
  assert.strictEqual(msg.from, 'ocp:caller');
  assert.strictEqual(msg.sdp, 'v=0...real...');
  await teardown(env, [caller.client, callee.client]);
});

test('X2c: a guest /u/<name> call (callLog entry with a link: key, like calllink.js sets) is forwarded', async () => {
  const env = await startFakeServer();
  const guest = await connect(env);
  const owner = await connect(env);
  const linkKey = 'link:lnk_test123';
  // Mirrors calllink.js: metadata.ocpAddress = key = 'link:<callId>', and
  // callLog.set(callId, { from: key, to: ownerOcp, guest: true }).
  env.metadata.set(guest.serverWs, { ocpAddress: linkKey, number: linkKey, guest: true });
  env.ocpRegistry.set('ocp:owner', owner.serverWs);
  env.callLog.set('lnk_test123', { from: linkKey, to: 'ocp:owner', startedAt: Date.now(), mode: 'direct', guest: true });
  guest.client.send(JSON.stringify({ type: 'sdp_offer', to: 'ocp:owner', sdp: 'v=0...guest...' }));
  const msg = await nextMessage(owner.client, 500);
  assert.ok(msg, 'owner should receive the guest call sdp_offer — guest calls must keep working');
  assert.strictEqual(msg.from, linkKey);
  await teardown(env, [guest.client, owner.client]);
});

test('X2c: an sdp_offer spoofing a pair that never had a call (different peers currently in an unrelated call) is dropped', async () => {
  const env = await startFakeServer();
  const attacker = await connect(env);
  const victim = await connect(env);
  env.metadata.set(attacker.serverWs, { ocpAddress: 'ocp:attacker', number: null });
  env.ocpRegistry.set('ocp:victim', victim.serverWs);
  // The victim has an active call, but with someone else entirely.
  env.callLog.set('call-2', { from: 'ocp:victim', to: 'ocp:someone-else', startedAt: Date.now(), mode: 'direct' });
  attacker.client.send(JSON.stringify({ type: 'sdp_offer', to: 'ocp:victim', sdp: 'v=0...' }));
  const msg = await nextMessage(victim.client, 300);
  assert.strictEqual(msg, null, 'an offer from a party with no shared call-state entry must be dropped');
  await teardown(env, [attacker.client, victim.client]);
});
