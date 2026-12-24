/* OpenCall UX helpers: pure functions, no DOM. Browser global OcpUx, Node module.exports. */
(function (root) {
  'use strict';

  // ── L2: emergency numbers ────────────────────────────────
  var EMERGENCY = ['112', '911', '999', '100', '101', '102', '108'];
  var EMERGENCY_MSG = "OpenCall can't place emergency calls. Use your phone's dialer.";

  // True when the dialled text is exactly an emergency number (spaces, dashes, brackets and a leading + ignored).
  function isEmergencyNumber(input) {
    var s = String(input == null ? '' : input).replace(/^\s*tel:/i, '').replace(/[\s\-().]/g, '');
    if (s.charAt(0) === '+') s = s.slice(1);
    return EMERGENCY.indexOf(s) !== -1;
  }

  // ── L2/L9: one mapping from a failure to a human message ─
  // Canadian area codes: +1 numbers in these keep the generic message; other +1 rejections are "US".
  var CA_NPA = ['204','226','236','249','250','263','289','306','343','354','365','367','368','382','403','416','418','428','431','437','438','450','468','474','506','514','519','548','579','581','584','587','604','613','639','647','672','683','705','709','742','778','780','782','807','819','825','867','873','902','905'];

  function isUsNumber(n) {
    var d = String(n || '').replace(/\D/g, '');
    if (d.charAt(0) !== '1' || d.length !== 11) return false;
    return CA_NPA.indexOf(d.slice(1, 4)) === -1;
  }

  var MSG = {
    us: "Calling the US isn't available yet.",
    notFound: "That number can't be reached. Check it and try again.",
    unavailable: 'The person is not available right now. Try again later.',
    busy: 'The line is busy. Try again in a moment.',
    cancelled: 'Call ended.',
    service: 'The calling service is busy. Try again in a moment.',
    declined: 'The call was declined.',
    mic: 'Microphone access is blocked. Allow the microphone in your browser settings and try again.',
    network: 'You seem to be offline. Check your connection and try again.',
    balance: 'Not enough balance for this call. Add credit and try again.',
    dir: 'Directory unreachable. Check your connection and try again.',
    unknown: 'Something went wrong. Please try again.'
  };

  // err: { sip: <status code>, cause: <JsSIP cause string>, name: <DOMException name>, code: <string>, message },
  // ctx: { number } (the dialled E.164 number, when there is one).
  function humanError(err, ctx) {
    err = err || {};
    ctx = ctx || {};
    var sip = Number(err.sip || err.status_code || 0);
    var name = String(err.name || '');
    var code = String(err.code || err.reason || '');
    var cause = String(err.cause || '');
    var text = String(err.message || '');
    if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || code === 'mic_denied') return MSG.mic;
    if (name === 'NotFoundError' && /audio|device|microphone/i.test(text + code)) return MSG.mic;
    if (code === 'offline' || code === 'network' || /network|offline|Failed to fetch|Connection Error/i.test(text + cause)) return MSG.network;
    if (code === 'insufficient_balance' || code === 'no_balance' || sip === 402 || /insufficient|balance/i.test(text + code)) return MSG.balance;
    if (code === 'dir_unreachable') return MSG.dir;
    var rejected = sip === 403 || sip === 404 || sip === 488 || sip === 603 || (!sip && /Rejected|Not Found/i.test(cause));
    if (rejected && isUsNumber(ctx.number)) return MSG.us;
    if (!sip) {
      if (/Not Found/i.test(cause)) sip = 404;
      else if (/Unavailable/i.test(cause)) sip = 480;
      else if (/Busy/i.test(cause)) sip = 486;
      else if (/Canceled|Cancelled/i.test(cause)) sip = 487;
      else if (/Rejected/i.test(cause)) sip = 603;
    }
    switch (sip) {
      case 404: return MSG.notFound;
      case 480: return MSG.unavailable;
      case 486: return MSG.busy;
      case 487: return MSG.cancelled;
      case 503: return MSG.service;
      case 603: return MSG.declined;
    }
    return MSG.unknown;
  }

  // ── L12: validators and escaping ─────────────────────────
  // Strict E.164: a plus sign, then 8 to 15 digits, nothing else.
  function isE164(s) { return /^\+[0-9]{8,15}$/.test(String(s == null ? '' : s)); }
  // A pasted number may carry spaces, dashes, dots or brackets; handles and codes (no leading +) are left alone.
  function cleanDial(s) {
    var t = String(s == null ? '' : s).trim();
    return t.charAt(0) === '+' ? t.replace(/[\s\-().]/g, '') : t;
  }
  // Same rule as the sign-up form: 3 to 20 of a-z 0-9 _.
  function usernameProblem(name) {
    return /^[a-z0-9_]{3,20}$/.test(String(name == null ? '' : name)) ? '' : '3\u201320 characters: letters, numbers, underscore.';
  }
  // Same rule as the sign-up form: 10+ characters, not a common password, not the username.
  function passwordProblem(pw, username, common) {
    pw = String(pw == null ? '' : pw);
    if (pw.length < 10) return 'Use at least 10 characters.';
    var low = pw.toLowerCase();
    if (common && common.has && common.has(low)) return 'That password is too common. Pick something less guessable.';
    if (username && low === String(username).toLowerCase()) return 'Your password cannot be your username.';
    return '';
  }
  function escapeHtml(s) {
    return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  var api = {
    isE164: isE164, cleanDial: cleanDial, usernameProblem: usernameProblem, passwordProblem: passwordProblem, escapeHtml: escapeHtml,
    EMERGENCY: EMERGENCY, EMERGENCY_MSG: EMERGENCY_MSG, isEmergencyNumber: isEmergencyNumber,
    isUsNumber: isUsNumber, humanError: humanError, MSG: MSG
  };
  root.OcpUx = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
