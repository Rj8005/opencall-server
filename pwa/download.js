/* Fills /download from /app/version.json. Nothing is shown as downloadable until a url is published. */
(function () {
  'use strict';
  var link = document.getElementById('dl-link'), ver = document.getElementById('dl-version'),
      sha = document.getElementById('dl-sha'), st = document.getElementById('dl-status');
  fetch('/app/version.json', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (v) {
    if (v && v.versionName) ver.textContent = v.versionName + ' (code ' + v.versionCode + ')';
    if (v && /^https:\/\//.test(v.url || '')) {
      link.href = v.url; link.textContent = 'Download the APK'; link.removeAttribute('aria-disabled');
      if (v.sha256) sha.textContent = v.sha256;
      st.textContent = '';
    } else {
      st.textContent = 'The Android app is not published yet. Please check back soon.';
    }
  }).catch(function () { st.textContent = 'Could not check the latest version. Please try again later.'; });
})();
