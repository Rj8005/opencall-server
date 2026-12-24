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

  var api = {
    EMERGENCY: EMERGENCY, EMERGENCY_MSG: EMERGENCY_MSG, isEmergencyNumber: isEmergencyNumber,
    isUsNumber: isUsNumber, humanError: humanError, MSG: MSG
  };
  root.OcpUx = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof self !== 'undefined' ? self : globalThis);
