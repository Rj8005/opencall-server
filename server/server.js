/**
 * ╔═══════════════════════════════════════════════════════╗
 * ║           OpenCall Signal Server v1.0                 ║
 * ║   No Twilio. No SIP. No carrier. You own this.        ║
 * ║                                                       ║
 * ║   Run:    node server.js                              ║
 * ║   Deploy: Railway / Render / Fly.io (all free)        ║
 * ╚═══════════════════════════════════════════════════════╝
 */

const http    = require('http');
const fs      = require('fs');
const path    = require('path');
const crypto  = require('crypto');
const { WebSocketServer } = require('ws');
const webPush = require('web-push');

const PORT = process.env.PORT || 8080;

// ── VAPID setup ────────────────────────────────────────────────
// Generate keys ONCE, then set the three env vars so subscriptions survive
// server restarts. One-liner to print fresh keys:
//   node -e "const w=require('web-push'); console.log(JSON.stringify(w.generateVAPIDKeys(),null,2))"
// Then: export VAPID_PUBLIC=... VAPID_PRIVATE=... VAPID_SUBJECT=mailto:you@opencall
let vapidPublic  = process.env.VAPID_PUBLIC  || null;
let vapidPrivate = process.env.VAPID_PRIVATE || null;
const vapidSubject = process.env.VAPID_SUBJECT || 'mailto:admin@opencall';

if (!vapidPublic || !vapidPrivate) {
  const kp = webPush.generateVAPIDKeys();
  vapidPublic  = kp.publicKey;
  vapidPrivate = kp.privateKey;
  console.log('[PUSH] ⚠️  No VAPID env vars found — ephemeral keys generated (lost on restart!)');
  console.log('[PUSH] Set VAPID_PUBLIC / VAPID_PRIVATE / VAPID_SUBJECT in the environment before deploying');
  console.log('[PUSH] (generate once with the one-liner above; the private key is never printed)');
}

webPush.setVapidDetails(vapidSubject, vapidPublic, vapidPrivate);
console.log('[PUSH] VAPID ready. Public key:', vapidPublic);

console.log('[SERVER] =============================');
console.log('[SERVER] OCP Signal Server v2.1 RELAY-FIX');
console.log('[SERVER] Started:', new Date().toISOString());
console.log('[SERVER] =============================');

// ─────────────────────────────────────────────────────────────
//  Registry — this IS your phone network
//  A hashmap that maps phone numbers to live WebSocket connections
//  No database. No disk. Pure memory.
// ─────────────────────────────────────────────────────────────
const registry  = new Map(); // "+14161234567" → WebSocket
const metadata  = new Map(); // WebSocket       → { number, name, registeredAt }
const callLog           = new Map(); // callId       → { from, to, startedAt }
const pushSubscriptions = new Map(); // ocp_address  → Array<PushSubscription>  (one ocp = many devices)
const pendingCalls      = new Map(); // callId        → { from, to, link, callerWs, ... }
const ocpRegistry       = new Map(); // ocp_address             → WebSocket (online OCP users, for chat routing)

// ── Handle registry ────────────────────────────────────────────
// Unified namespace: both @handles and OCP-XXXX-XXXX numeric IDs live here.
// Keys are always lowercase (strips leading '@', lowercases OCP-XXXX-XXXX).
const handles        = new Map(); // handle(lowercase) → { ocp, sig, claimedAt }
const ocpToHandle    = new Map(); // ocp_address        → chosen @handle (not numeric)
const ocpToNumericId = new Map(); // ocp_address        → OCP-XXXX-XXXX numeric id

const HANDLES_FILE = path.join(__dirname, 'handles.json');

function saveHandles() {
  try {
    fs.writeFileSync(HANDLES_FILE, JSON.stringify({
      handles:        [...handles.entries()],
      ocpToNumericId: [...ocpToNumericId.entries()]
    }));
  } catch(e) { console.error('[HANDLES] save failed:', e.message); }
}

function loadHandles() {
  try {
    if (!fs.existsSync(HANDLES_FILE)) return;
    const data = JSON.parse(fs.readFileSync(HANDLES_FILE, 'utf8'));
    for (const [k, v] of (data.handles        || [])) handles.set(k, v);
    for (const [k, v] of (data.ocpToNumericId || [])) ocpToNumericId.set(k, v);
    // Rebuild ocpToHandle from handles entries that are not numeric-ID keys
    for (const [k, v] of handles) {
      if (!/^ocp-\d{4}-\d{4}$/.test(k)) ocpToHandle.set(v.ocp, k);
    }
    console.log('[HANDLES] loaded', handles.size, 'entries from disk');
  } catch(e) { console.error('[HANDLES] load failed:', e.message); }
}

// ── Push subscription persistence ──────────────────────────────
// pushSubscriptions was in-memory only — every restart (pm2 or otherwise)
// silently dropped every device's subscription. Persisted the same way
// handles.json is: whole-Map snapshot, saved after every mutation.
const PUSH_FILE = path.join(__dirname, 'push_subs.json');

function savePushSubs() {
  try {
    fs.writeFileSync(PUSH_FILE, JSON.stringify([...pushSubscriptions.entries()]));
  } catch(e) { console.error('[PUSH] save failed:', e.message); }
}

function loadPushSubs() {
  try {
    if (!fs.existsSync(PUSH_FILE)) return;
    const data = JSON.parse(fs.readFileSync(PUSH_FILE, 'utf8'));
    for (const [ocp, subs] of (data || [])) pushSubscriptions.set(ocp, subs);
    console.log('[PUSH] loaded', pushSubscriptions.size, 'ocp addresses from disk');
  } catch(e) { console.error('[PUSH] load failed:', e.message); }
}

// ─────────────────────────────────────────────────────────────
//  Utilities
// ─────────────────────────────────────────────────────────────
function send(ws, obj) {
  if (ws && ws.readyState === 1) {
    ws.send(JSON.stringify(obj));
  }
}

// Send a Web Push (VAPID) notification to every device registered for the
// given OCP address (or phone number, resolved via numberToOcp).
// Stale 410/404 subscriptions are pruned automatically. Returns the number
// of subscriptions that accepted the push (0 if none / not found).
async function sendPushNotification(ocp, data, opts = { TTL: 86400, urgency: 'high' }) {
  if (!ocp || !String(ocp).startsWith('ocp:')) return 0;

  const subs = pushSubscriptions.get(ocp);
  if (!subs || subs.length === 0) return 0;

  const payload  = JSON.stringify(data);
  const toRemove = [];
  let delivered  = 0;

  for (const sub of subs) {
    try {
      await webPush.sendNotification(sub, payload, opts);
      delivered++;
      log('✓', 'push delivered to', ocp.slice(0, 24) + '…');
    } catch(err) {
      if (err.statusCode === 410 || err.statusCode === 404) {
        // Subscription expired or revoked — prune it
        toRemove.push(sub);
        log('!', 'push sub expired (410/404) — pruned for', ocp.slice(0, 24) + '…');
      } else {
        log('!', 'push failed for', ocp.slice(0, 24) + '…', err.statusCode, err.message);
      }
    }
  }

  if (toRemove.length) {
    const remaining = subs.filter(s => !toRemove.includes(s));
    if (remaining.length) pushSubscriptions.set(ocp, remaining);
    else                  pushSubscriptions.delete(ocp);
    savePushSubs();
  }

  return delivered;
}

function log(icon, ...args) {
  const time = new Date().toISOString().slice(11, 19);
  console.log(`[${time}] ${icon}`, ...args);
}

function makeCallId() {
  return `call_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
}

// ── Identity hardening ───────────────────────────────────────
// A socket's identity comes from a signed challenge at register (ws._proven /
// ws._ocp), never from msg.from / msg.ocp. STRICT_SIG unset or "0" = log-only:
// problems are logged as [SIGWARN] (type + first 12 chars of the ocp, never
// message bodies) and the message proceeds. STRICT_SIG=1 enforces.
const STRICT_SIG = process.env.STRICT_SIG === '1';
console.log('[SERVER] STRICT_SIG =', STRICT_SIG ? 'ENFORCE' : 'log-only');

function sigWarn(type, ocp, what) {
  console.warn('[SIGWARN]', type, String(ocp || '').slice(0, 12), what || '');
}

// Ed25519 verify by OCP address: the address IS the raw 32-byte public key.
async function verifyRawSig(ocp, text, sigB64) {
  try {
    const hexKey = typeof ocp === 'string' && ocp.startsWith('ocp:') ? ocp.slice(4) : '';
    if (!/^[0-9a-f]{64}$/i.test(hexKey) || typeof sigB64 !== 'string' || sigB64.length > 200) return false;
    const pubKey = await crypto.subtle.importKey(
      'raw', Buffer.from(hexKey, 'hex'), { name: 'Ed25519' }, false, ['verify']
    );
    return await crypto.subtle.verify('Ed25519', pubKey,
      Buffer.from(sigB64, 'base64'), new TextEncoder().encode(text));
  } catch (e) {
    return false;
  }
}

// Warn once per socket and message type (keeps log-only mode readable).
function sigWarnOnce(ws, type, ocp, what) {
  const k = type + '|' + what;
  if (!ws._warned) ws._warned = new Set();
  if (ws._warned.has(k)) return;
  ws._warned.add(k);
  sigWarn(type, ocp, what);
}

// The sender's OCP address for a message: the proven socket identity when
// there is one; otherwise (log-only) the old msg value; in STRICT_SIG=1 the
// message's own from/ocp is ignored completely.
function ocpOf(ws, claimed, type) {
  if (ws._proven) {
    if (claimed && claimed !== ws._ocp) sigWarnOnce(ws, type, ws._ocp, 'claimed ocp differs from proven');
    return ws._ocp;
  }
  if (STRICT_SIG) return null;
  sigWarnOnce(ws, type, claimed, 'unproven socket, trusting msg value');
  return claimed || null;
}

// Guest sockets (key 'link:...') have their own channel.
function isExemptSocket(ws) {
  return !!ws._linkGuest;
}
// An unregistered (unproven) socket may only send these.
const UNREGISTERED_OK = new Set([
  'register', 'join_call', 'guest_call',
  'ping', 'pong', 'sdp_offer', 'sdp_answer', 'ice', 'hangup'
]);

// Is this socket one of the two parties of a call? (Unknown call: nothing to protect.)
function isCallParty(call, ws) {
  if (!call) return true;
  const meta = metadata.get(ws);
  const keys = [ws._ocp, meta && meta.ocpAddress, meta && meta.number].filter(Boolean);
  return keys.includes(call.from) || keys.includes(call.to);
}

async function verifySignature(msg) {
  if (!msg.signature || !msg.from || msg.type === 'register') {
    return true;
  }
  try {
    // An OCP address IS the raw Ed25519 public key: verify against it directly.
    // (The signed text is the message without its signature, as JSON.)
    if (/^ocp:[0-9a-f]{64}$/i.test(msg.from)) {
      const rawCopy = { ...msg };
      delete rawCopy.signature;
      if (await verifyRawSig(msg.from, JSON.stringify(rawCopy), msg.signature)) return true;
      if (STRICT_SIG) return false;          // log-only: fall through to the legacy check below
    }
    const senderMeta = [...metadata.values()].find(
      m => m.ocpAddress === msg.from
    );
    if (!senderMeta?.publicKeyJwk) return !STRICT_SIG;   // unknown key: fail closed when enforcing
    const publicKey = await crypto.subtle.importKey(
      'jwk',
      JSON.parse(senderMeta.publicKeyJwk),
      { name: 'Ed25519' },
      false,
      ['verify']
    );
    const msgCopy = { ...msg };
    delete msgCopy.signature;
    const msgBytes = new TextEncoder().encode(JSON.stringify(msgCopy));
    const sigBytes = Buffer.from(msg.signature, 'base64');
    return await crypto.subtle.verify('Ed25519', publicKey, sigBytes, msgBytes);
  } catch(e) {
    return !STRICT_SIG;                                   // exception: fail closed when enforcing
  }
}

// Verify a handle-claim signature without needing metadata.
// The OCP address IS the raw 32-byte Ed25519 public key encoded as 64 hex chars.
// The signed payload is the exact string "claim:<handle>:<ocp>".
async function verifyHandleSig(ocp, handle, sig) {
  try {
    const hexKey = ocp.startsWith('ocp:') ? ocp.slice(4) : ocp;
    if (!/^[0-9a-f]{64}$/i.test(hexKey)) return false;
    const keyBytes = Buffer.from(hexKey, 'hex');
    const pubKey = await crypto.subtle.importKey(
      'raw', keyBytes, { name: 'Ed25519' }, false, ['verify']
    );
    const msgBytes = new TextEncoder().encode('claim:' + handle + ':' + ocp);
    const sigBytes = Buffer.from(sig, 'base64');
    return await crypto.subtle.verify('Ed25519', pubKey, sigBytes, msgBytes);
  } catch(e) {
    return false;
  }
}

// Generate a unique OCP-XXXX-XXXX numeric id, checked against the handles namespace.
// Returns lowercase (map key form); caller uppercases for display.
function generateNumericId() {
  let id;
  let attempts = 0;
  do {
    const p1 = String(1000 + Math.floor(Math.random() * 9000));
    const p2 = String(1000 + Math.floor(Math.random() * 9000));
    id = `ocp-${p1}-${p2}`;
    attempts++;
  } while (handles.has(id) && attempts < 200);
  return id; // e.g. "ocp-3721-9046"
}

// ── Directory / node helpers ───────────────────────────────────
// Call and chat targets are an "ocp:<64 hex>" address or an @username. Usernames
// resolve against the local handle table first, then GET /dir/u/<name> on ocp-node.
const USERNAME_RE = /^[a-z0-9_]{3,20}$/;
const DIR_BASE = (process.env.OCP_DIR_URL || 'https://node.opencall.space').replace(/\/+$/, '');
const dirCache = new Map();           // username -> { ocp|null, exp }
let _dirWarned = false;

async function dirLookup(name) {
  const hit = dirCache.get(name);
  if (hit && hit.exp > Date.now()) return hit.ocp;
  let ocp = null;
  try {
    const res = await fetch(DIR_BASE + '/dir/u/' + encodeURIComponent(name), { signal: AbortSignal.timeout(3000) });
    if (res.ok) {
      const j = await res.json();
      if (j && /^ocp:[0-9a-f]{64}$/i.test(j.ocp || '')) ocp = String(j.ocp).toLowerCase();
    }
  } catch (e) {
    if (!_dirWarned) { _dirWarned = true; console.warn('[DIR] directory lookup unavailable:', e.message); }
  }
  if (dirCache.size > 5000) dirCache.delete(dirCache.keys().next().value);
  dirCache.set(name, { ocp, exp: Date.now() + (ocp ? 5 * 60 * 1000 : 30 * 1000) });
  return ocp;
}

async function resolveTarget(to) {
  if (typeof to !== 'string') return null;
  const t = to.trim();
  if (/^ocp:[0-9a-f]{64}$/i.test(t)) return t.toLowerCase();
  const name = t.replace(/^@/, '').toLowerCase();
  if (!USERNAME_RE.test(name)) return null;
  const local = handles.get(name);
  if (local && local.ocp) return local.ocp;
  return await dirLookup(name);
}

// ── ocp-node internal API (localhost only, X-Internal-Token) ───────
// POST /internal/push, /internal/mailbox/*, /internal/reach ... Failures degrade
// to null and are logged once per path; nothing here may break signalling.
const NODE_INTERNAL_URL = (process.env.OCP_NODE_INTERNAL_URL || 'http://127.0.0.1:8090').replace(/\/+$/, '');
const INTERNAL_TOKEN = process.env.INTERNAL_TOKEN || '';
const _nodeWarned = new Set();
async function nodeInternal(method, pathAndQuery, body) {
  if (!INTERNAL_TOKEN) {
    if (!_nodeWarned.has('token')) { _nodeWarned.add('token'); console.warn('[NODE] INTERNAL_TOKEN not set — ocp-node internal calls disabled'); }
    return null;
  }
  try {
    const res = await fetch(NODE_INTERNAL_URL + pathAndQuery, {
      method,
      headers: { 'Content-Type': 'application/json', 'X-Internal-Token': INTERNAL_TOKEN },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(4000)
    });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    const text = await res.text();
    return text ? JSON.parse(text) : {};
  } catch (e) {
    const k = method + ' ' + pathAndQuery.split('?')[0];
    if (!_nodeWarned.has(k)) { _nodeWarned.add(k); console.warn('[NODE] ' + k + ' failed:', e.message); }
    return null;
  }
}
// Data-only wake push through ocp-node (FCM/APNs): never carries content.
function internalPush(ocp, kind, id) {
  return nodeInternal('POST', '/internal/push', { ocp, kind, id }).catch(() => null);
}

// Calls to a callee with no live socket wait here while the wake pushes land.
const wakeCalls = new Map();          // callId -> { callee, incoming, callerWs, timer }
const WAKE_WAIT_MS = 45 * 1000;
function dropWake(callId) {
  const w = wakeCalls.get(callId);
  if (w) { clearTimeout(w.timer); wakeCalls.delete(callId); }
  return w;
}

// ── Messages (CONTRACT "msg") ─────────────────────────────────
// {type:"msg", id:<32 hex>, from:ocp, to:ocp|"grp:<id>", ts, kind, ct:<base64>, sig}
// sig = account key over "msg|<id>|<from>|<to>|<ts>|<kind>|<sha256hex(ct bytes)>".
// The server never reads ct. Routing: live socket -> gateway -> ocp-node mailbox.
const MSG_KINDS  = new Set(['text', 'voice', 'file', 'receipt']);
const MSG_ENV_MAX = 256 * 1024;                // bytes of the whole JSON envelope (S7)
const MSG_CT_MAX = 256 * 1024;                 // bytes of ciphertext per message
const msgInflight = new Map();                 // id -> { from, to, exp }: lets msg_ack turn into a receipt
const gatewayRoutes = new Map();               // ocp -> gateway socket (filled by gw_hello / gw_reach, see gateway section)

function noteInflight(m) {
  if (msgInflight.size > 50000) msgInflight.delete(msgInflight.keys().next().value);
  msgInflight.set(m.id, { from: m.from, to: m.to, exp: Date.now() + 7 * 24 * 3600 * 1000 });
}

function validateMsg(m) {
  if (typeof m.id !== 'string' || !/^[0-9a-f]{32}$/.test(m.id)) return 'bad_id';
  if (typeof m.from !== 'string' || !/^ocp:[0-9a-f]{64}$/.test(m.from)) return 'bad_from';
  if (typeof m.to !== 'string' || !(/^ocp:[0-9a-f]{64}$/.test(m.to) || /^grp:[A-Za-z0-9_-]{1,64}$/.test(m.to))) return 'bad_to';
  if (!Number.isInteger(m.ts) || m.ts < 1e11) return 'bad_ts';             // S1: integer milliseconds since epoch
  if (!MSG_KINDS.has(m.kind)) return 'bad_kind';
  if (typeof m.ct !== 'string' || !m.ct.length || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(m.ct)) return 'bad_ct';
  if (Math.floor(m.ct.length * 3 / 4) > MSG_CT_MAX) return 'too_large';
  if (typeof m.sig !== 'string' || m.sig.length > 200) return 'bad_sig';
  if (Buffer.byteLength(JSON.stringify(m)) > MSG_ENV_MAX) return 'too_large';   // S7: whole envelope <= 256 KB
  return null;
}

async function verifyMsgSig(m) {
  const digest = crypto.createHash('sha256').update(Buffer.from(m.ct, 'base64')).digest('hex');
  const text = ['msg', m.id, m.from, m.to, m.ts, m.kind, digest].join('|');
  return verifyRawSig(m.from, text, m.sig);
}

// Hands a verified msg to the recipient: live socket, then gateway, then the mailbox.
// Returns 'live' | 'gateway' | 'queued' | null (nothing could take it).
async function routeMsg(m) {
  const live = ocpRegistry.get(m.to);
  if (live && live.readyState === 1) { noteInflight(m); send(live, m); return 'live'; }
  const gw = gatewayRoutes.get(m.to);
  if (gw && gw.readyState === 1) {
    noteInflight(m);
    if (gwPending.size > 5000) gwPending.delete(gwPending.keys().next().value);
    gwPending.set(m.id, { m, ws: gw });                  // back in the mailbox if this gateway dies before it acks
    send(gw, m);                                         // the msg, unchanged
    return 'gateway';
  }
  const r = await nodeInternal('POST', '/internal/mailbox/put', { to: m.to, id: m.id, from: m.from, kind: m.kind, ts: m.ts, msg: m });
  if (!r) return null;
  noteInflight(m);
  internalPush(m.to, 'msg', m.id);                       // native apps: data-only push via ocp-node
  sendPushNotification(m.to, { type: 'chat_message', ts: Date.now() });   // browsers: Web Push, no content
  return 'queued';
}

// On register: hand over everything that waited in the mailbox. The client answers each with msg_ack.
async function drainMailbox(ws, ocp) {
  const r = await nodeInternal('GET', '/internal/mailbox/take?to=' + encodeURIComponent(ocp));
  const list = Array.isArray(r) ? r : (r && Array.isArray(r.messages) ? r.messages : []);
  for (const item of list) {
    const m = item && item.msg ? item.msg : item;
    if (!m || m.type !== 'msg' || validateMsg(m)) continue;
    noteInflight(m);
    send(ws, m);
  }
}

// ── Gateways (CONTRACT "GATEWAY") ───────────────────────────
// A gateway is an Android phone holding this WebSocket with its own account identity.
//   gw_hello {groupId, linkIds, members:[{ocp,nodeId}]}, then gw_reach every 30 s.
//   mesh_frame {linkId, frame:<base64 raw v3 frame>} is forwarded unmodified across a twin link.
const GW_ID_RE   = /^[A-Za-z0-9_-]{1,64}$/;
const NODEID_RE  = /^[0-9a-f]{16}$/;
const GW_FRAME_MAX = 64 * 1024;                 // decoded bytes per mesh_frame
const GW_FRAMES_PER_10S = 300;                  // per gateway socket
const groupGateways = new Map();                // groupId -> Set<ws> (live gateways of that mesh group)
const twinCache  = new Map();                   // groupId -> { links: Map(linkId -> [groupA, groupB]), exp }
const keyRecCache = new Map();                  // ocp -> { rec, exp }
const gwPending  = new Map();                   // msg id -> { m, ws }: forwarded to a gateway, not acked yet
const sha256hex = b => crypto.createHash('sha256').update(b).digest('hex');

async function dirKeyRec(ocp) {
  const hit = keyRecCache.get(ocp);
  if (hit && hit.exp > Date.now()) return hit.rec;
  let rec = null;
  try {
    const res = await fetch(DIR_BASE + '/dir/k/' + encodeURIComponent(ocp), { signal: AbortSignal.timeout(3000) });
    if (res.ok) rec = await res.json();
  } catch (e) {
    if (!_dirWarned) { _dirWarned = true; console.warn('[DIR] directory lookup unavailable:', e.message); }
  }
  if (keyRecCache.size > 5000) keyRecCache.delete(keyRecCache.keys().next().value);
  keyRecCache.set(ocp, { rec, exp: Date.now() + (rec ? 5 * 60 * 1000 : 30 * 1000) });
  return rec;
}

// A member is only accepted when nodeId = SHA-256(meshPub)[0..8] matches a device certified for that account.
// Directory unreachable: accepted in log-only mode, refused under STRICT_SIG=1.
async function memberOk(ocp, nodeId) {
  const rec = await dirKeyRec(ocp);
  if (!rec) return !STRICT_SIG;
  const devices = Array.isArray(rec.devices) ? rec.devices : [];
  return devices.some(d => typeof d.meshPub === 'string' && /^[0-9a-f]{64}$/i.test(d.meshPub) &&
    sha256hex(Buffer.from(d.meshPub, 'hex')).slice(0, 16) === nodeId);
}

async function twinLinksFor(groupId) {
  const hit = twinCache.get(groupId);
  if (hit && hit.exp > Date.now()) return hit.links;
  const r = await nodeInternal('GET', '/twin/links?group=' + encodeURIComponent(groupId));
  const arr = Array.isArray(r) ? r : (r && Array.isArray(r.links) ? r.links : []);
  const links = new Map();
  for (const l of arr) {
    const id = l && (l.linkId || l.id);
    const ends = l && (Array.isArray(l.groups) ? l.groups : [l.groupA || l.a, l.groupB || l.b]);
    if (typeof id === 'string' && GW_ID_RE.test(id) && ends && ends.length === 2 && ends.every(x => typeof x === 'string')) links.set(id, ends);
  }
  if (twinCache.size > 2000) twinCache.delete(twinCache.keys().next().value);
  twinCache.set(groupId, { links, exp: Date.now() + (r ? 5 * 60 * 1000 : 30 * 1000) });
  return links;
}

function activeGateway(groupId, except) {
  let best = null;
  for (const g of groupGateways.get(groupId) || []) {
    if (g === except || g.readyState !== 1) continue;
    if (!best || (g._gw.lastSeen || 0) > (best._gw.lastSeen || 0)) best = g;
  }
  return best;
}

function dropGatewayRoutes(ws) {
  if (!ws._gw) return;
  for (const o of ws._gw.members) if (gatewayRoutes.get(o) === ws) gatewayRoutes.delete(o);
  ws._gw.members = new Set();
}

// Gateway socket closed: its routes vanish at once and anything still unacked goes to the mailbox.
function dropGateway(ws) {
  if (!ws._gw) return;
  const gid = ws._gw.groupId;
  dropGatewayRoutes(ws);
  const set = groupGateways.get(gid);
  if (set) { set.delete(ws); if (!set.size) groupGateways.delete(gid); }
  nodeInternal('POST', '/internal/reach', { gateway: metadata.get(ws)?.ocpAddress || ws._ocp, groupId: gid, linkIds: [], members: [], gone: true, ts: Math.floor(Date.now() / 1000) });
  for (const [id, p] of [...gwPending]) {
    if (p.ws !== ws) continue;
    gwPending.delete(id);
    nodeInternal('POST', '/internal/mailbox/put', { to: p.m.to, id: p.m.id, from: p.m.from, kind: p.m.kind, ts: p.m.ts, msg: p.m });
    internalPush(p.m.to, 'msg', p.m.id);
  }
  ws._gw = null;
  ws._gateway = false;
  log('🛰', 'gateway disconnected', gid);
}

async function gwReport(ws, msg, hello) {
  const me = metadata.get(ws)?.ocpAddress;
  const fail = reason => send(ws, { type: 'gw_error', reason });
  if (!ws._proven || !me) { sigWarnOnce(ws, msg.type, ws._ocp, 'gateway report from an unverified socket'); return fail('not_proven'); }
  const groupId = msg.groupId;
  if (typeof groupId !== 'string' || !GW_ID_RE.test(groupId)) return fail('bad_group');
  if (!hello && (!ws._gw || ws._gw.groupId !== groupId)) return fail('hello_first');
  const linkIds = hello ? (Array.isArray(msg.linkIds) ? msg.linkIds : []) : [...ws._gw.linkIds];
  if (linkIds.length > 32 || !linkIds.every(x => typeof x === 'string' && GW_ID_RE.test(x))) return fail('bad_links');
  const raw = Array.isArray(msg.members) ? msg.members : null;
  if (!raw || raw.length > 500) return fail('bad_members');
  const members = [];
  for (const m of raw) {
    if (!m || typeof m.ocp !== 'string' || !/^ocp:[0-9a-f]{64}$/.test(m.ocp) || typeof m.nodeId !== 'string' || !NODEID_RE.test(m.nodeId)) return fail('bad_members');
    members.push({ ocp: m.ocp, nodeId: m.nodeId });
  }
  const ok = [];
  for (const m of members) {
    if (await memberOk(m.ocp, m.nodeId)) ok.push(m);
    else sigWarnOnce(ws, msg.type, m.ocp, 'member nodeId is not a certified device of that account');
  }
  if (!ws._gw) ws._gw = { groupId, linkIds: new Set(), members: new Set(), lastSeen: 0 };
  ws._gw.groupId = groupId;
  ws._gw.linkIds = new Set(linkIds);
  ws._gw.lastSeen = Date.now();
  ws._gateway = true;
  // replace this gateway's routes with exactly the verified members of this report
  const next = new Set(ok.map(m => m.ocp));
  for (const o of ws._gw.members) if (!next.has(o) && gatewayRoutes.get(o) === ws) gatewayRoutes.delete(o);
  for (const o of next) gatewayRoutes.set(o, ws);
  ws._gw.members = next;
  if (!groupGateways.has(groupId)) groupGateways.set(groupId, new Set());
  groupGateways.get(groupId).add(ws);
  nodeInternal('POST', '/internal/reach', { gateway: me, groupId, linkIds, members: ok, ts: Math.floor(Date.now() / 1000) });
  if (hello) send(ws, { type: 'gw_ok', groupId, members: ok.length });
}

// ── Push-to-talk (CONTRACT "PTT") ─────────────────────────────
// Control: {type:"ptt", channel, op:"req"|"grant"|"deny"|"release"}.
// Audio:   binary WS frame [0x50][8-byte channel id][2-byte seq][Opus 20 ms].
// One speaker per channel, 30 s max per turn, floor released on disconnect.
// channel = 16 hex (8 bytes) = sha256("ptt|dm|<ocpLow>|<ocpHigh>") or sha256("ptt|grp|<groupId>")[0..8].
// For a bridged mesh group the server holds the floor and the frames also go to that group's gateways.
const PTT_MAX_MS = 30 * 1000;
const PTT_FRAME_MAX = 1000;                     // bytes incl. 11-byte header
const PTT_FRAMES_PER_SEC = 120;                 // per speaker socket (20 ms frames = 50/s)
const pttChannels = new Map();                  // chanHex -> { id, kind, a, b, group, speaker, speakerWs, timer, heard }
function pttId(kind, ...parts) {
  return sha256hex(Buffer.from(['ptt', kind, ...parts].join('|'))).slice(0, 16);
}

// live sockets that should hear the current speaker (never the speaker's own socket)
function pttRecipients(ch, exceptWs) {
  const out = new Set();
  const add = w => { if (w && w !== exceptWs && w.readyState === 1) out.add(w); };
  if (ch.kind === 'dm') {
    const other = ch.speaker === ch.a ? ch.b : ch.a;
    add(ocpRegistry.get(other));
    add(gatewayRoutes.get(other));
  } else {
    for (const g of groupGateways.get(ch.group) || []) {
      add(g);
      for (const o of g._gw.members) if (o !== ch.speaker) add(ocpRegistry.get(o));
    }
  }
  return out;
}

function pttIsGroupMember(ocp, ws, group) {
  if (ws._gw && ws._gw.groupId === group) return true;
  for (const g of groupGateways.get(group) || []) if (g._gw.members.has(ocp)) return true;
  return false;
}

function pttRelease(ch, reason) {
  if (!ch || !ch.speaker) return;
  clearTimeout(ch.timer);
  const spk = ch.speaker, spkWs = ch.speakerWs, heard = ch.heard;
  const rcpts = pttRecipients(ch, spkWs);
  ch.speaker = null; ch.speakerWs = null; ch.heard = false;
  pttChannels.delete(ch.id);
  if (spkWs) send(spkWs, { type: 'ptt', channel: ch.id, op: 'release', reason, heard });
  for (const r of rcpts) send(r, { type: 'ptt', channel: ch.id, op: 'release', speaker: spk });
}

function pttReleaseAllFor(ws) {
  for (const ch of [...pttChannels.values()]) if (ch.speakerWs === ws) pttRelease(ch, 'disconnect');
}

function pttControl(ws, msg) {
  const me = metadata.get(ws)?.ocpAddress;
  const deny = (channel, reason) => send(ws, { type: 'ptt', channel: typeof channel === 'string' ? channel.slice(0, 16) : null, op: 'deny', reason });
  if (!me) return deny(msg.channel, 'not_registered');
  if (typeof msg.channel !== 'string' || !/^[0-9a-f]{16}$/.test(msg.channel)) return deny(msg.channel, 'bad_channel');

  if (msg.op === 'release') {
    const ch = pttChannels.get(msg.channel);
    if (ch && ch.speakerWs === ws) pttRelease(ch, 'release');
    return;
  }
  if (msg.op !== 'req') return;                      // grant/deny only ever flow server -> client

  let ch = pttChannels.get(msg.channel);
  if (!ch) {
    if (typeof msg.to === 'string' && /^ocp:[0-9a-f]{64}$/.test(msg.to)) {
      const [a, b] = [me, msg.to].sort();
      if (msg.to === me || msg.channel !== pttId('dm', a, b)) return deny(msg.channel, 'bad_channel');
      ch = { id: msg.channel, kind: 'dm', a, b, group: null };
    } else if (typeof msg.group === 'string' && GW_ID_RE.test(msg.group)) {
      if (msg.channel !== pttId('grp', msg.group)) return deny(msg.channel, 'bad_channel');
      if (!pttIsGroupMember(me, ws, msg.group)) return deny(msg.channel, 'not_member');
      ch = { id: msg.channel, kind: 'grp', a: null, b: null, group: msg.group };
    } else {
      return deny(msg.channel, 'bad_channel');
    }
    ch.speaker = null; ch.speakerWs = null; ch.timer = null; ch.heard = false;
  }
  if (ch.speaker && ch.speakerWs !== ws && ch.speakerWs.readyState === 1) return deny(msg.channel, 'busy');

  pttReleaseAllFor(ws);                              // one floor per socket
  ch.speaker = me; ch.speakerWs = ws; ch.heard = false;
  pttChannels.set(ch.id, ch);
  clearTimeout(ch.timer);
  ch.timer = setTimeout(() => pttRelease(ch, 'timeout'), PTT_MAX_MS);
  const rcpts = pttRecipients(ch, ws);
  send(ws, { type: 'ptt', channel: ch.id, op: 'grant', max: PTT_MAX_MS / 1000, listeners: rcpts.size });
  for (const r of rcpts) send(r, { type: 'ptt', channel: ch.id, op: 'floor', speaker: me });
}

function pttAudio(ws, buf) {
  if (buf.length < 12 || buf.length > PTT_FRAME_MAX || buf[0] !== 0x50) return;
  const ch = pttChannels.get(buf.subarray(1, 9).toString('hex'));
  if (!ch || ch.speakerWs !== ws) return;           // only the floor holder may send audio
  const now = Date.now();
  if (!ws._pttRl || now - ws._pttRl.t > 1000) ws._pttRl = { t: now, n: 0 };
  if (++ws._pttRl.n > PTT_FRAMES_PER_SEC) return;
  const rcpts = pttRecipients(ch, ws);
  if (rcpts.size) ch.heard = true;
  for (const r of rcpts) { try { r.send(buf, { binary: true }); } catch (e) {} }
}







// ─────────────────────────────────────────────────────────────
//  HTTP server — health check + stats endpoint
// ─────────────────────────────────────────────────────────────
const { ALLOWED_ORIGINS } = require('./vault');
const vault = require('./vault').init({ handles, ocpToHandle, saveHandles });
const calllink = require('./calllink').init({ handles, ocpRegistry, registry, metadata, callLog, send, sendPushNotification, log, pushSubscriptions: (typeof pushSubscriptions !== 'undefined' ? pushSubscriptions : null) });
const freefirst = require('./freefirst').init({ pendingCalls, metadata, callLog, send, log, makeCallId });
const rates = require('./rates').init();

// Small per-IP limiter for the public lookup endpoints.
const httpHits = new Map();   // key → [timestamps]
function httpRateOk(key, limit, windowMs) {
  const now = Date.now();
  const list = (httpHits.get(key) || []).filter(t => now - t < windowMs);
  if (list.length >= limit) { httpHits.set(key, list); return false; }
  list.push(now);
  httpHits.set(key, list);
  if (httpHits.size > 20000) httpHits.delete(httpHits.keys().next().value);
  return true;
}
// Peer address; X-Real-IP is only trusted when the peer is the local proxy.
function httpClientIp(req) {
  const peer = req.socket.remoteAddress || '';
  const local = peer === '127.0.0.1' || peer === '::1' || peer === '::ffff:127.0.0.1';
  const real = local ? String(req.headers['x-real-ip'] || '').trim() : '';
  return real || peer;
}

const server = http.createServer((req, res) => {
  const reqOrigin = req.headers.origin;
  if (reqOrigin && ALLOWED_ORIGINS.includes(reqOrigin)) {
    res.setHeader("Access-Control-Allow-Origin", reqOrigin);
    res.setHeader("Vary", "Origin");
  }
  res.setHeader("Content-Type", "application/json");
  if (vault.handle(req, res)) return;
  if (calllink.handleHttp(req, res)) return;
  if (rates.handleHttp(req, res)) return;

  if (req.url.startsWith("/call-info")) {
    if (!httpRateOk('callinfo|' + httpClientIp(req), 30, 60 * 1000)) {
      res.writeHead(429);
      res.end(JSON.stringify({ error: 'rate_limited' }));
      return;
    }
    const callId  = new URL('http://x' + req.url).searchParams.get('call') || '';
    if (!/^call_\d+_[a-z0-9]{6}$/.test(callId)) {
      res.writeHead(404);
      res.end(JSON.stringify({ found: false }));
      return;
    }
    const pending = pendingCalls.get(callId);
    if (pending) {
      res.writeHead(200);
      res.end(JSON.stringify({ found: true, fromName: pending.fromName, from: pending.from, callId }));
    } else {
      res.writeHead(404);
      res.end(JSON.stringify({ found: false }));
    }
    return;
  }

  if (req.url === '/vapid-public-key') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ publicKey: vapidPublic }));
    return;
  }

  // ── WAKE ───────────────────────────────────────────────────
  // GET /wake?ocp=ocp:<64 hex>&token=<WAKE_TOKEN> — external trigger (e.g.
  // a carrier webhook) to push-wake a device's persistent SIP UA ahead of
  // an inbound PSTN call, so it's registered by the time the INVITE lands.
  if (req.url.startsWith('/wake')) {
    const u     = new URL(req.url, 'http://x');
    const token = u.searchParams.get('token') || '';
    const ocp   = u.searchParams.get('ocp')   || '';

    const expected   = process.env.WAKE_TOKEN || '';
    const tokenBuf    = Buffer.from(token);
    const expectedBuf = Buffer.from(expected);
    const tokenOk = !!expected &&
      tokenBuf.length === expectedBuf.length &&
      crypto.timingSafeEqual(tokenBuf, expectedBuf);

    if (!tokenOk) {
      res.writeHead(403);
      res.end(JSON.stringify({ error: 'forbidden' }));
      return;
    }

    if (!/^ocp:[0-9a-f]{64}$/.test(ocp)) {
      res.writeHead(400);
      res.end(JSON.stringify({ error: 'bad_ocp' }));
      return;
    }

    sendPushNotification(ocp, { type: 'incoming_call', ts: Date.now() }, { TTL: 30, urgency: 'high' })
      .then(delivered => {
        log(delivered > 0 ? '✓' : '!', 'wake', ocp.slice(0, 24) + '…', '| delivered:', delivered);
        res.writeHead(delivered > 0 ? 200 : 404);
        res.end(JSON.stringify({ delivered }));
      })
      .catch(e => {
        console.error('[WAKE] error:', e.message);
        res.writeHead(500);
        res.end(JSON.stringify({ error: 'internal' }));
      });
    return;
  }

  if (req.url.startsWith('/resolve/')) {
    if (!httpRateOk('resolve|' + httpClientIp(req), 60, 60 * 1000)) {
      res.writeHead(429);
      res.end(JSON.stringify({ error: 'rate_limited' }));
      return;
    }
    const raw  = decodeURIComponent(req.url.slice('/resolve/'.length)).trim();
    const norm = raw.replace(/^@/, '').toLowerCase();
    const entry = handles.get(norm);
    if (entry) {
      res.writeHead(200);
      res.end(JSON.stringify({ handle: norm, ocp: entry.ocp }));
    } else {
      res.writeHead(404);
      res.end(JSON.stringify({ error: 'not_found', handle: norm }));
    }
    return;
  }

  if (req.url === "/health") {
    res.writeHead(200);
    res.end(JSON.stringify({
      status:      "alive",
      registered:  ocpRegistry.size,
      activeCalls: callLog.size,
      uptime:      Math.floor(process.uptime()),
      version:     "1.0.0"
    }));

  } else {
    res.writeHead(404);
    res.end(JSON.stringify({ error: "not found" }));
  }
});

// ─────────────────────────────────────────────────────────────
//  WebSocket server
// ─────────────────────────────────────────────────────────────
const wss = new WebSocketServer({ server, maxPayload: 2 * 1024 * 1024 }); // 2 MB backstop — real limit enforced in handler

wss.on("connection", (ws, req) => {
  const ip = req.socket.remoteAddress;
  ws._ocpId = Math.random().toString(36).slice(2);
  ws._challenge = crypto.randomBytes(16).toString('hex');   // fresh per connection; signed by 'register'

  // Origin check: browsers always send Origin; native clients (Android, bridge) send none.
  // Missing Origin is allowed. A foreign Origin is refused under STRICT_SIG=1, logged otherwise.
  const wsOrigin = req.headers.origin;
  if (wsOrigin && !ALLOWED_ORIGINS.includes(wsOrigin)) {
    console.warn('[SIGWARN] origin', String(wsOrigin).slice(0, 60), STRICT_SIG ? 'refused' : 'allowed (log-only)');
    if (STRICT_SIG) { ws.close(1008, 'bad_origin'); return; }
  }
  log("→", "new connection from", ip);

  // send welcome
  send(ws, {
    type:      "connected",
    message:   "OpenCall Signal Server v1.0",
    time:      Date.now(),
    challenge: ws._challenge
  });

  ws.on('message', async (data, isBinary) => {
    // Binary frames are PTT audio: own per-speaker limiter, never parsed as JSON.
    if (isBinary) { pttAudio(ws, data); return; }
    // Per-socket limiter: 200 messages / 10 s, then close.
    const now = Date.now();
    if (!ws._rl || now - ws._rl.t > 10000) ws._rl = { t: now, n: 0 };
    if (++ws._rl.n > 200) {
      console.warn('[SIGWARN] rate limit — closing socket', String(ws._ocp || '').slice(0, 12));
      ws.close(1008, 'rate_limited');
      return;
    }
    try {
      const raw = data.toString();
      const msg = JSON.parse(raw);
      await handle(ws, msg);
    } catch(e) {
      console.error('[SERVER] ❌ Message handler crash:', e.message);
      console.error('[SERVER] Message was', data.length, 'bytes');   // size only, never content
      // NEVER rethrow — never kill socket
    }
  });

  ws.on('close', (code, reason) => {
    const meta = metadata.get(ws);

    pttReleaseAllFor(ws);
    dropGateway(ws);

    // Normal user disconnect
    // Reconnect race: when the same user re-registered on a new socket, this (old)
    // socket no longer owns the registry entries, and must not tear down the
    // calls that now belong to the new one. Cleanup only runs for entries that
    // still point at this socket.
    if (meta?.number) {
      const ownsNumber = registry.get(meta.number) === ws;
      const ownsOcp    = !!meta.ocpAddress && ocpRegistry.get(meta.ocpAddress) === ws;
      const myKeys = [ownsNumber ? meta.number : null, ownsOcp ? meta.ocpAddress : null].filter(Boolean);
      if (myKeys.length) {
        for (const [callId, call] of callLog) {
          if (myKeys.includes(call.from) || myKeys.includes(call.to)) {
            const otherKey = myKeys.includes(call.from) ? call.to : call.from;
            const otherWs = registry.get(otherKey) || ocpRegistry.get(otherKey);
            if (otherWs) send(otherWs, { type: "hangup", callId, reason: "disconnected" });
            if (call.relayWs) send(call.relayWs, { type: "relay_hangup", callId });
            callLog.delete(callId);
          }
        }
      }
      if (ownsNumber) registry.delete(meta.number);
      if (ownsOcp) ocpRegistry.delete(meta.ocpAddress);
      log("←", "unregistered", meta.number);
    }
    if (meta) {
      console.log('[SERVER] User disconnected:', meta.number);
      metadata.delete(ws);
    }
  });

  ws.on("error", (err) => log("!", "ws error:", err.message));
});

// ─────────────────────────────────────────────────────────────
//  Role resolver — identifies whether a ws is caller or relay
//  for a given pending call, using three fallback strategies so
//  a ws object reference change never silently drops a message.
// ─────────────────────────────────────────────────────────────
function getCallRole(ws, call) {
  if (!call) return null;
  // Fast path: direct reference match
  if (ws === call.callerWs) return 'caller';
  if (ws === call.relayWs)  return 'relay';
  // Fallback: match by: match by _ocpId assigned at connection time
  if (ws._ocpId && ws._ocpId === call.relayWsId)  return 'relay';
  if (ws._ocpId && ws._ocpId === call.callerWsId) return 'caller';
  return null;
}

// ─────────────────────────────────────────────────────────────
//  Message handler — every message type
// ─────────────────────────────────────────────────────────────
async function handle(ws, msg) {
  if (msg.type === 'ping') {
    try {
      ws.send(JSON.stringify({ type: 'pong', t: Date.now() }));
    } catch(e) {}
    return; // don't log, too frequent
  }

  if (msg.type === 'pong') {
    return; // ignore pong
  }

  if (await calllink.handleWs(ws, msg)) return;
  if (await freefirst.handleWs(ws, msg)) return;

  // Identity gate: a socket that has not proven an identity (and is not a
  // guest/relay/sim-bank socket) may only send the pre-registration types.
  if (!ws._proven && !isExemptSocket(ws) && !UNREGISTERED_OK.has(msg.type)) {
    sigWarnOnce(ws, msg.type, msg.from, 'message from an unproven socket');
    if (STRICT_SIG) return;
  }

  log("↓", msg.type);   // type only: message bodies are never logged

  // After a verified register, every message from this socket must carry a
  // signature made by the proven key. Log-only unless STRICT_SIG=1.
  if (ws._proven && !isExemptSocket(ws) && msg.type !== 'register') {
    if (!msg.signature) {
      sigWarnOnce(ws, msg.type, ws._ocp, 'unsigned message from a registered socket');
      if (STRICT_SIG) return;
    } else if (msg.from !== ws._ocp) {
      sigWarnOnce(ws, msg.type, ws._ocp, 'message "from" differs from the proven key');
      if (STRICT_SIG) return;
    }
  }

  const sigValid = await verifySignature(msg);
  if (!sigValid) {
    log('!', 'invalid signature from', msg.from);
    return;
  }

  if (msg.type === 'sdp_offer') {
    try {
      const call = pendingCalls.get(msg.callId);
      if (call) {
        // Relay path: forward A→B via pendingCalls
        const role = getCallRole(ws, call);
        console.log('[SDP_OFFER] role:', role, 'callId:', msg.callId?.slice(-6));
        if (role === 'caller') {
          if (call.relayWs?.readyState === 1) {
            call.relayWs.send(JSON.stringify(msg));
            console.log('[SDP_OFFER] ✅ A→B forwarded');
          } else {
            console.log('[SDP_OFFER] ❌ relayWs not open:', call.relayWs?.readyState);
          }
        } else if (role === 'relay') {
          if (call.callerWs?.readyState === 1) {
            call.callerWs.send(JSON.stringify(msg));
            console.log('[SDP_OFFER] ✅ B→A re-offer forwarded');
          } else {
            console.log('[SDP_OFFER] ❌ callerWs not open for B→A re-offer');
          }
        } else {
          console.log('[SDP_OFFER] unexpected role:', role, '— ignoring');
        }
      } else {
        // Direct path: route by phone number (registry) or OCP address (ocpRegistry)
        const senderMeta = metadata.get(ws);
        const from       = senderMeta?.ocpAddress || senderMeta?.number || null;
        const targetWs   = msg.to ? (registry.get(msg.to) || ocpRegistry.get(msg.to)) : null;
        if (targetWs?.readyState === 1) {
          targetWs.send(JSON.stringify({ type: 'sdp_offer', from, sdp: msg.sdp }));
          console.log('[SDP_OFFER] ✅ direct', from, '→', msg.to);
        } else {
          console.log('[SDP_OFFER] ❌ direct target not found/open, to:', msg.to, 'readyState:', targetWs?.readyState);
        }
      }
    } catch(e) { console.error('[SDP_OFFER]', e.message); }
    return;
  }

  if (msg.type === 'sdp_answer') {
    try {
      const call = pendingCalls.get(msg.callId);
      if (call) {
        // Relay path: forward B→A via pendingCalls
        const role = getCallRole(ws, call);
        console.log('[SDP_ANSWER] role:', role, 'callId:', msg.callId?.slice(-6));
        if (role === 'relay') {
          call.relayWs = ws;  // refresh reference on every message from relay
          if (call.callerWs?.readyState === 1) {
            call.callerWs.send(JSON.stringify(msg));
            console.log('[SDP_ANSWER] ✅ B→A forwarded');
          }
        } else if (role === 'caller') {
          if (call.relayWs?.readyState === 1) {
            call.relayWs.send(JSON.stringify(msg));
            console.log('[SDP_ANSWER] ✅ A→B re-answer forwarded');
          }
        } else {
          console.log('[SDP_ANSWER] unexpected role:', role, '— ignoring');
        }
      } else {
        // Direct path: route by phone number (registry) or OCP address (ocpRegistry)
        const senderMeta = metadata.get(ws);
        const from       = senderMeta?.ocpAddress || senderMeta?.number || null;
        const targetWs   = msg.to ? (registry.get(msg.to) || ocpRegistry.get(msg.to)) : null;
        if (targetWs?.readyState === 1) {
          targetWs.send(JSON.stringify({ type: 'sdp_answer', from, sdp: msg.sdp }));
          console.log('[SDP_ANSWER] ✅ direct', from, '→', msg.to);
        } else {
          console.log('[SDP_ANSWER] ❌ direct target not found/open, to:', msg.to, 'readyState:', targetWs?.readyState);
        }
      }
    } catch(e) { console.error('[SDP_ANSWER]', e.message); }
    return;
  }

  if (msg.type === 'ice') {
    try {
      const call = pendingCalls.get(msg.callId);
      if (call) {
        // Relay path: forward via pendingCalls
        const role = getCallRole(ws, call);
        if (role === 'caller') {
          if (call.relayWs?.readyState === 1) {
            call.relayWs.send(JSON.stringify(msg));
          } else {
            console.log('[ICE] ❌ relayWs not open, readyState:', call.relayWs?.readyState);
          }
        } else if (role === 'relay') {
          call.relayWs = ws;  // refresh reference on every message from relay
          call.iceState = 'exchanging';
          if (call.callerWs?.readyState === 1) {
            call.callerWs.send(JSON.stringify(msg));
          } else {
            console.log('[ICE] ❌ callerWs not open for B→A forward');
          }
        } else {
          console.log('[ICE] unknown role for ws, callId:', msg.callId?.slice(-6));
        }
      } else {
        // Direct path: route by phone number (registry) or OCP address (ocpRegistry)
        const senderMeta = metadata.get(ws);
        const from       = senderMeta?.ocpAddress || senderMeta?.number || null;
        const targetWs   = msg.to ? (registry.get(msg.to) || ocpRegistry.get(msg.to)) : null;
        if (targetWs?.readyState === 1) {
          targetWs.send(JSON.stringify({ type: 'ice', from, candidate: msg.candidate }));
        } else {
          console.log('[ICE] ❌ direct target not found/open, to:', msg.to, 'readyState:', targetWs?.readyState);
        }
      }
    } catch(e) { console.error('[ICE]', e.message); }
    return;
  }

  // ── AI NOTES relay ───────────────────────────────────────
  // Pure passthrough: relay consent (ai_notes) and transcript lines
  // (ai_note_line) between both parties on a call, by callId.
  // TODO: swap window.SpeechRecognition on the client for Whisper/Deepgram
  // for better accuracy and non-Chrome browser support.
  if (msg.type === 'ai_notes' || msg.type === 'ai_note_line' || msg.type === 'screen_share' || msg.type === 'video_toggle') {
    if (msg.type === 'ai_note_line') {
      // Transcript lines are shown to the other party: strings only, capped.
      if (typeof msg.text !== 'string' || (msg.speaker !== undefined && typeof msg.speaker !== 'string')) return;
      msg.text = msg.text.slice(0, 500);
      if (msg.speaker !== undefined) msg.speaker = msg.speaker.slice(0, 40);
    }
    const call = msg.callId ? pendingCalls.get(msg.callId) : null;
    if (call) {
      const role   = getCallRole(ws, call);
      const target = (role === 'caller') ? call.relayWs : call.callerWs;
      if (target?.readyState === 1) send(target, msg);
    } else if (msg.to) {
      // Direct OCP-to-OCP path: route by msg.to (same as sdp_offer)
      const targetWs = registry.get(msg.to) || ocpRegistry.get(msg.to);
      if (targetWs?.readyState === 1) send(targetWs, msg);
    }
    return;
  }

  switch (msg.type) {

    // ── REGISTER ─────────────────────────────────────────────
    // {type:"register", from:<ocp>, username, proof}. No phone number anywhere.
    // proof = Ed25519(account key) over "register:<ocp>:<challenge>" (the challenge
    // from the 'connected' message); "…:<username>" is accepted too.
    case "register": {
      const from = typeof msg.from === 'string' ? msg.from.toLowerCase() : '';
      if (!/^ocp:[0-9a-f]{64}$/.test(from)) {
        return send(ws, { type: "error", reason: "invalid_ocp" });
      }
      const uname = typeof msg.username === 'string' && USERNAME_RE.test(msg.username) ? msg.username : '';
      const name  = (uname || ocpToHandle.get(from) || ('ocp:' + from.slice(4, 12))).slice(0, 40);

      const base = 'register:' + from + ':' + ws._challenge;
      const proofOk = !!(msg.proof && ws._challenge &&
        (await verifyRawSig(from, base, msg.proof) ||
         (uname && await verifyRawSig(from, base + ':' + uname, msg.proof))));
      if (proofOk) {
        ws._proven = true;
        ws._ocp = from;
      } else if (STRICT_SIG) {
        send(ws, { type: 'error', reason: 'bad_proof' });
        ws.close(1008, 'bad_proof');
        return;
      } else {
        sigWarn('register', from, msg.proof ? 'invalid proof' : 'no proof');
      }

      // One live socket per account: a new login replaces the previous one.
      const prev = ocpRegistry.get(from);
      if (prev && prev !== ws) {
        if (prev._proven && !ws._proven) sigWarn('register', from, 'unproven register replacing a proven socket');
        send(prev, { type: "evicted", reason: "registered_on_another_device" });
        prev.close();
      }

      registry.set(from, ws);
      ocpRegistry.set(from, ws);
      // metadata.number stays as the routing key used by call/free-first code: it is the ocp now.
      metadata.set(ws, {
        number:       from,
        name,
        registeredAt: Date.now(),
        ocpAddress:   from,
        publicKeyJwk: msg.public_key || null
      });

      send(ws, { type: "registered", ocp: from, username: uname || ocpToHandle.get(from) || null, name });
      log("✓", "registered", from.slice(0, 16));

      // Calls that were waiting for this account to wake up
      for (const [wid, w] of [...wakeCalls]) {
        if (w.callee !== from) continue;
        dropWake(wid);
        send(ws, w.incoming);
        send(w.callerWs, { type: 'ringing', callId: wid, to: from, mode: 'direct' });
      }

      // Hand over what waited in the ocp-node mailbox (the client acks each message)
      drainMailbox(ws, from).catch(() => {});
      break;
    }


    // ── PUSH_SUBSCRIBE ────────────────────────────────────────
    // msg: { ocp: string, subscription: PushSubscriptionJSON | string }
    // One ocp address may have many subscriptions (multiple devices/browsers).
    case "push_subscribe": {
      // Only a socket whose key was proven by a verified register may manage push subscriptions.
      if (!ws._proven) {
        sigWarnOnce(ws, 'push_subscribe', msg.ocp, 'push_subscribe from a socket without a verified register');
        if (STRICT_SIG) { send(ws, { type: 'error', reason: 'not_proven' }); break; }
      }
      const ocp = ocpOf(ws, msg.ocp || metadata.get(ws)?.ocpAddress, 'push_subscribe');
      if (!ocp || !msg.subscription) break;

      let sub;
      try {
        sub = typeof msg.subscription === 'string'
          ? JSON.parse(msg.subscription) : msg.subscription;
      } catch { break; }

      if (!sub?.endpoint) break;

      const existing = pushSubscriptions.get(ocp) || [];
      // Deduplicate by endpoint URL so re-subscribes don't pile up
      if (!existing.some(s => s.endpoint === sub.endpoint)) {
        existing.push(sub);
        pushSubscriptions.set(ocp, existing);
        savePushSubs();
      }

      log('✓', 'push sub added for', ocp.slice(0, 24) + '…',
          '| devices now:', pushSubscriptions.get(ocp).length);
      send(ws, { type: 'push_subscribed' });
      break;
    }

    // ── PUSH_UNSUBSCRIBE ──────────────────────────────────────
    // msg: { ocp: string, endpoint?: string }
    // Omit endpoint to remove ALL subscriptions for this ocp.
    case "push_unsubscribe": {
      if (!ws._proven) {
        sigWarnOnce(ws, 'push_unsubscribe', msg.ocp, 'push_unsubscribe from a socket without a verified register');
        if (STRICT_SIG) { send(ws, { type: 'error', reason: 'not_proven' }); break; }
      }
      const ocp = ocpOf(ws, msg.ocp || metadata.get(ws)?.ocpAddress, 'push_unsubscribe');
      if (!ocp) break;

      if (msg.endpoint) {
        const subs     = pushSubscriptions.get(ocp) || [];
        const filtered = subs.filter(s => s.endpoint !== msg.endpoint);
        if (filtered.length) pushSubscriptions.set(ocp, filtered);
        else                 pushSubscriptions.delete(ocp);
        savePushSubs();
        log('✓', 'push sub removed (by endpoint) for', ocp.slice(0, 24) + '…');
      } else {
        pushSubscriptions.delete(ocp);
        savePushSubs();
        log('✓', 'all push subs removed for', ocp.slice(0, 24) + '…');
      }
      break;
    }

    // ── CALL ──────────────────────────────────────────────────
    // {type:"call", to:"ocp:<hex>" | "@username"}. Calls between accounts only;
    // PSTN goes over SIP from the client, never through this socket.
    case "call": {
      const callerMeta = metadata.get(ws);
      if (!callerMeta?.ocpAddress) {
        return send(ws, { type: "error", reason: "not_registered" });
      }
      const callerOcp = callerMeta.ocpAddress;
      const calleeOcp = await resolveTarget(msg.to);
      if (!calleeOcp) {
        return send(ws, { type: 'unavailable', to: String(msg.to || '').slice(0, 64), reason: 'unknown_user' });
      }
      if (calleeOcp === callerOcp) {
        return send(ws, { type: 'error', reason: 'self_call' });
      }

      const callId = makeCallId();
      const incoming = {
        type:     'incoming_call',
        callId,
        from:     callerOcp,
        fromName: callerMeta.name,
        fromOcp:  callerOcp,
        video:    msg.video || undefined
      };
      callLog.set(callId, { from: callerOcp, to: calleeOcp, startedAt: Date.now(), mode: 'direct' });

      const calleeWs = ocpRegistry.get(calleeOcp);
      if (calleeWs && calleeWs.readyState === 1) {
        send(calleeWs, incoming);
        send(ws, { type: 'ringing', callId, to: calleeOcp, mode: 'direct' });
      } else {
        // Callee offline: wake their devices and hold the call for a short while.
        const w = { callee: calleeOcp, incoming, callerWs: ws };
        w.timer = setTimeout(() => {
          if (!dropWake(callId)) return;
          callLog.delete(callId);
          send(ws, { type: 'unavailable', to: calleeOcp, callId, reason: 'no_answer' });
        }, WAKE_WAIT_MS);
        wakeCalls.set(callId, w);
        await Promise.all([
          sendPushNotification(calleeOcp, {
            type: 'incoming_call', callId, fromName: callerMeta.name, ts: Date.now()
          }),
          internalPush(calleeOcp, 'call', callId)      // native apps: data-only push via ocp-node
        ]);
        send(ws, { type: 'ringing', callId, to: calleeOcp, mode: 'wake' });
      }
      log('☎', `call ${callerOcp.slice(0, 16)} → ${calleeOcp.slice(0, 16)} (${callId})`);
      break;
    }


    // ── ANSWER ────────────────────────────────────────────────
    case "answer": {
      // Resolve callerWs via four sources in priority order:
      //   1. pendingCalls[callId].callerWs  — relay / answer-link paths store it here
      //   2. ocpRegistry[callLog[callId].from] — OCP-to-OCP path: callLog stores callerOcp
      //      but no callerWs, so we recover the socket via ocpRegistry
      //   3. registry[msg.from]              — legacy direct phone-number path
      //   4. ocpRegistry[msg.from]           — original OCP fallback (msg.from = callerOcp)
      const _pend = pendingCalls.get(msg.callId);
      const _log  = callLog.get(msg.callId);
      if (_log && !isCallParty(_log, ws)) {
        sigWarnOnce(ws, 'answer', ws._ocp || msg.from, 'not a party to this call');
        if (STRICT_SIG) return send(ws, { type: 'error', reason: 'not_party' });
      }
      const _candidates = [
        _pend?.callerWs,
        _log?.from ? ocpRegistry.get(_log.from) : null,
        _log?.from ? registry.get(_log.from) : null,
        // msg.from is client-supplied: only consulted in log-only mode
        ...(STRICT_SIG ? [] : [
          registry.get(msg.from),
          msg.from?.startsWith('ocp:') ? ocpRegistry.get(msg.from) : null
        ])
      ];
      const callerWs = _candidates.find(s => s?.readyState === 1) ?? null;

      if (!callerWs) return send(ws, { type: "error", reason: "caller_gone" });

      try { send(callerWs, { type: "answered",      callId: msg.callId }); } catch(e) {}
      try { send(ws,       { type: "call_connected", callId: msg.callId }); } catch(e) {}
      log("✓", "answered:", msg.callId);
      break;
    }

    // ── REJECT ────────────────────────────────────────────────
    case "reject": {
      // msg.from is the caller's key as named by the client; the server's own
      // call record is authoritative (and the only source when enforcing).
      const _rl = callLog.get(msg.callId);
      if (_rl && !isCallParty(_rl, ws)) {
        sigWarnOnce(ws, 'reject', ws._ocp || msg.from, 'not a party to this call');
        if (STRICT_SIG) return;
      }
      const callerWs = (STRICT_SIG ? null : (registry.get(msg.from)
                    || (msg.from?.startsWith('ocp:') ? ocpRegistry.get(msg.from) : null)))
                    || (_rl ? (ocpRegistry.get(_rl.from) || registry.get(_rl.from)) : null);
      if (callerWs) send(callerWs, { type: "rejected", callId: msg.callId });
      callLog.delete(msg.callId);
      log("✗", "rejected:", msg.callId);
      break;
    }

    // ── HANGUP ────────────────────────────────────────────────
    case "hangup": {
      const callId  = msg.callId;
      if (callId) dropWake(callId);
      const call    = callId ? callLog.get(callId) : null;
      const senderMeta = metadata.get(ws);
      const senderKey  = senderMeta?.ocpAddress || senderMeta?.number;
      if (call && !isExemptSocket(ws) && !isCallParty(call, ws)) {
        sigWarnOnce(ws, 'hangup', ws._ocp || senderKey, 'not a party to this call');
        if (STRICT_SIG) break;
      }

      // Find the peer's WebSocket — try explicit msg.with first, then callLog fallback
      let targetWs = null;
      if (msg.with) {
        targetWs = registry.get(msg.with) || ocpRegistry.get(msg.with);
      }
      if (!targetWs && call) {
        // callLog stores {from, to} — the other party is whoever isn't the sender
        const otherKey = (senderKey && call.from === senderKey) ? call.to : call.from;
        if (otherKey) targetWs = ocpRegistry.get(otherKey) || registry.get(otherKey);
      }

      if (targetWs) {
        send(targetWs, { type: "hangup", callId });
        log('📴', 'hangup forwarded →', (msg.with || '?').slice(0, 16), 'callId:', callId);
      } else {
        log('📴', 'hangup: no peer found for', (msg.with || senderKey || '?').slice(0, 16));
      }

      if (call?.relayWs) {
        send(call.relayWs, { type: "relay_hangup", callId });
      }

      if (callId) callLog.delete(callId);
      log("✗", "hangup done:", callId);
      break;
    }

    // ── JOIN_CALL ─────────────────────────────────────────────
    // Link callee opens answer page and joins via callId
    case 'join_call': {
      const pending = pendingCalls.get(msg.callId);
      if (!pending) {
        return send(ws, { type: 'error', reason: 'call_not_found' });
      }
      const callerWs = pending.callerWs;
      if (!callerWs || callerWs.readyState !== 1) {
        return send(ws, { type: 'error', reason: 'caller_gone' });
      }
      metadata.set(ws, {
        number:        'link:' + msg.callId,
        name:          'Guest',
        registeredAt:  Date.now(),
        ocpAddress:    null
      });
      registry.set('link:' + msg.callId, ws);
      // Wire the link callee as the relay endpoint so sdp_offer / sdp_answer / ice
      // are routed through pendingCalls instead of being dropped (relayWs was null).
      pending.relayWs   = ws;
      pending.relayWsId = ws._ocpId;
      send(ws, {
        type:     'incoming_call',
        callId:   msg.callId,
        from:     pending.from,
        fromName: pending.fromName,
        viaLink:  true
      });
      send(callerWs, {
        type:    'callee_joined',
        callId:  msg.callId,
        message: 'Other person opened your link'
      });
      if (pending?.keepaliveInterval) {
        clearInterval(pending.keepaliveInterval);
      }
      log('✓', 'link callee joined call:', msg.callId);
      break;
    }

    // ── CALL.HANGUP ───────────────────────────────────────────
    // Either A or B hangs up a relay call
    case 'call.hangup': {
      const call = pendingCalls.get(msg.callId);
      if (call) {
        if (ws === call.callerWs) {
          send(call.relayWs, { type: 'relay_hangup', callId: msg.callId });
          log('📴', 'call.hangup: caller→relay relay_hangup', msg.callId);
        } else if (ws === call.relayWs) {
          // Use 'hangup' (not 'call.hangup') so the client's case 'hangup' handles it
          send(call.callerWs, { type: 'hangup', callId: msg.callId });
          log('📴', 'call.hangup: relay→caller hangup', msg.callId);
        }
        pendingCalls.delete(msg.callId);
      }
      break;
    }

    // ── MSG ───────────────────────────────────────────────────
    case 'msg': {
      const senderMeta = metadata.get(ws);
      const fail = reason => send(ws, { type: 'msg_error', id: typeof msg.id === 'string' ? msg.id.slice(0, 40) : null, reason });
      if (!senderMeta?.ocpAddress) return fail('not_registered');
      const bad = validateMsg(msg);
      if (bad) return fail(bad);
      // Authored by the socket's own account, unless this socket is a gateway uploading unchanged mesh messages.
      if (msg.from !== senderMeta.ocpAddress && !ws._gateway) return fail('from_mismatch');
      if (!(await verifyMsgSig(msg))) return fail('bad_sig');
      if (msgInflight.has(msg.id)) return send(ws, { type: 'msg_dup', id: msg.id });
      if (msg.to.startsWith('grp:')) return fail('groups_unsupported');

      const how = await routeMsg(msg);
      if (!how) return fail('offline_unavailable');
      send(ws, { type: how === 'queued' ? 'msg_queued' : 'msg_sent', id: msg.id });
      log('💬', `msg ${msg.from.slice(0, 12)} → ${msg.to.slice(0, 12)} [${msg.kind}] ${how}`);
      break;
    }

    // ── MSG_ACK ───────────────────────────────────────────────
    // The recipient stored the message: drop it from the mailbox, tell the sender "delivered".
    case 'msg_ack': {
      const me = metadata.get(ws)?.ocpAddress;
      if (!me || typeof msg.id !== 'string' || !/^[0-9a-f]{32}$/.test(msg.id)) break;
      const entry = msgInflight.get(msg.id);
      const viaGateway = !!entry && ws._gateway && gatewayRoutes.get(entry.to) === ws;
      if (entry && entry.to !== me && !viaGateway) break;  // not addressed to this account
      gwPending.delete(msg.id);
      nodeInternal('POST', '/internal/mailbox/ack', { to: entry && viaGateway ? entry.to : me, ids: [msg.id] });
      if (entry) {
        msgInflight.delete(msg.id);
        const senderWs = ocpRegistry.get(entry.from);
        if (senderWs && senderWs.readyState === 1) send(senderWs, { type: 'receipt', id: msg.id, state: 'delivered' });
      }
      break;
    }


    // ── GATEWAY ───────────────────────────────────────────────
    case 'gw_hello':  { await gwReport(ws, msg, true);  break; }
    case 'gw_reach':  { await gwReport(ws, msg, false); break; }

    // mesh_frame {linkId, frame}: forwarded unmodified to the active gateway on the other side of a twin link.
    case 'mesh_frame': {
      if (!ws._gw) { sigWarnOnce(ws, 'mesh_frame', ws._ocp, 'mesh_frame from a socket that is not a gateway'); break; }
      const now = Date.now();
      if (!ws._gwRl || now - ws._gwRl.t > 10000) ws._gwRl = { t: now, n: 0 };
      if (++ws._gwRl.n > GW_FRAMES_PER_10S) break;                      // dropped, per-gateway limit
      if (typeof msg.linkId !== 'string' || !GW_ID_RE.test(msg.linkId)) break;
      if (typeof msg.frame !== 'string' || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(msg.frame)) break;
      if (Math.floor(msg.frame.length * 3 / 4) > GW_FRAME_MAX) break;
      const links = await twinLinksFor(ws._gw.groupId);
      const ends = links.get(msg.linkId);
      if (!ends || !ends.includes(ws._gw.groupId)) break;               // sender's group must belong to this link
      const otherGroup = ends[0] === ws._gw.groupId ? ends[1] : ends[0];
      const target = activeGateway(otherGroup, ws);
      if (target) send(target, { type: 'mesh_frame', linkId: msg.linkId, frame: msg.frame });
      break;
    }


    // ── PTT ───────────────────────────────────────────────────
    case 'ptt': { pttControl(ws, msg); break; }


    // ── DC_SIGNAL ─────────────────────────────────────────────
    // P2P data-channel signaling for large file transfers.
    // Routes by OCP address; server only relays, never inspects payload.
    case 'dc_signal': {
      const dcMeta = metadata.get(ws);
      if (!dcMeta?.ocpAddress) break;
      const dcTarget = ocpRegistry.get(msg.to);
      if (dcTarget?.readyState === 1) {
        send(dcTarget, { ...msg, from: dcMeta.ocpAddress, to: undefined });
      }
      break;
    }

    // ── CLAIM_HANDLE ──────────────────────────────────────────
    // Client signs "claim:<handle>:<ocp>" with its Ed25519 private key.
    // msg.from (added by wsSend) is the claimant's OCP address.
    case 'claim_handle': {
      const claimOcp = ocpOf(ws, msg.from, 'claim_handle');
      if (!claimOcp) { send(ws, { type: 'handle_error', reason: 'not_registered' }); break; }

      const rawHandle = (msg.handle || '').replace(/^@/, '');
      const norm      = rawHandle.toLowerCase();

      if (!/^[a-z0-9_]{3,20}$/.test(norm)) {
        send(ws, { type: 'handle_error', reason: 'invalid_format' });
        break;
      }

      const sigOk = await verifyHandleSig(claimOcp, norm, msg.sig || '');
      if (!sigOk) {
        send(ws, { type: 'handle_error', reason: 'bad_signature' });
        break;
      }

      const existing = handles.get(norm);
      if (existing) {
        if (existing.ocp === claimOcp) {
          // Same owner reclaiming — idempotent
          send(ws, { type: 'handle_claimed', handle: norm });
        } else {
          sigWarn('claim_handle', claimOcp, 'handle already owned by another key');
          send(ws, { type: 'handle_taken' });
        }
        break;
      }

      handles.set(norm, { ocp: claimOcp, sig: msg.sig, claimedAt: Date.now() });
      ocpToHandle.set(claimOcp, norm);
      saveHandles();
      send(ws, { type: 'handle_claimed', handle: norm });
      log('🏷', 'handle claimed:', '@' + norm, '→', claimOcp.slice(0, 20));
      break;
    }

    // ── RESOLVE_HANDLE ────────────────────────────────────────
    // Resolves both @handles and OCP-XXXX-XXXX numeric IDs.
    // On success the client uses the returned ocp address directly with the
    // existing chat_msg / call routing — no special server-side wiring needed.
    case 'resolve_handle': {
      const rawH = (msg.handle || '').replace(/^@/, '');
      const norm = rawH.toLowerCase();
      const entry = handles.get(norm);
      if (entry) {
        send(ws, { type: 'handle_resolved', handle: norm, ocp: entry.ocp });
      } else {
        send(ws, { type: 'handle_not_found', handle: norm });
      }
      break;
    }

    // ── CLAIM_NUMERIC_ID ──────────────────────────────────────
    // Auto-assigns an OCP-XXXX-XXXX id for this ocp address.
    // Idempotent: returns the same id on repeated calls.
    case 'claim_numeric_id': {
      const numOcp = ocpOf(ws, msg.from, 'claim_numeric_id');
      if (!numOcp) break;

      const alreadyHas = ocpToNumericId.get(numOcp);
      if (alreadyHas) {
        send(ws, { type: 'numeric_id_assigned', id: alreadyHas });
        break;
      }

      const normId    = generateNumericId();          // "ocp-3721-9046"
      const displayId = normId.slice(4).toUpperCase(); // "3721-9046"
      const fullId    = 'OCP-' + displayId;            // "OCP-3721-9046"

      handles.set(normId, { ocp: numOcp, sig: null, claimedAt: Date.now() });
      ocpToNumericId.set(numOcp, fullId);
      saveHandles();

      send(ws, { type: 'numeric_id_assigned', id: fullId });
      log('🔢', 'numeric id assigned:', fullId, '→', numOcp.slice(0, 20));
      break;
    }

    default:
      send(ws, { type: "error", reason: `unknown_type:${msg.type}` });
  }
}

// ─────────────────────────────────────────────────────────────
//  Stale relay call cleanup — remove entries older than 5 minutes
// ─────────────────────────────────────────────────────────────
setInterval(() => {
  const now = Date.now();
  for (const [callId, call] of pendingCalls.entries()) {
    if (now - call.ts > 5 * 60 * 1000) {
      pendingCalls.delete(callId);
      console.log('[RELAY] Cleaned up stale call:', callId);
    }
  }
}, 60000);

// ─────────────────────────────────────────────────────────────
//  Keep all WebSocket connections alive on Render free tier
// ─────────────────────────────────────────────────────────────
setInterval(() => {
  const allClients = [...metadata.keys()];
  for (const client of allClients) {
    try {
      if (client.readyState === 1) {
        client.ping(); // WebSocket protocol ping
      }
    } catch(e) {}
  }
}, 15000); // every 15 seconds

// ─────────────────────────────────────────────────────────────
//  Start
// ─────────────────────────────────────────────────────────────
loadHandles();
loadPushSubs();
server.listen(PORT, () => {
  console.log(`
  ╔══════════════════════════════════════════════╗
  ║         OpenCall Signal Server v1.0          ║
  ║                                              ║
  ║  WebSocket : ws://localhost:${PORT}              ║
  ║  Health    : http://localhost:${PORT}/health     ║
  ║                                              ║
  ║  No Twilio. No SIP. No carrier.              ║
  ║  You own this network.                       ║
  ╚══════════════════════════════════════════════╝
  `);
});