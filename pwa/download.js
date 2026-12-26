/* Fills /download from /app/version.json. Nothing is shown as downloadable until it says available. */
(function () {
  'use strict';
  function $(id) { return document.getElementById(id); }
  var st = $('dl-status');
  fetch('/app/version.json', { cache: 'no-store' }).then(function (r) { return r.json(); }).then(function (v) {
    if (v && v.minAndroid) { $('dl-min-v').textContent = v.minAndroid; $('dl-min').hidden = false; }
    var url = String((v && v.url) || '');
    if (!v || v.available !== true || url.indexOf('https://github.com/Rj8005/') !== 0) {
      st.textContent = 'Coming soon. The Android app is not published yet.';
      return;
    }
    var mb = v.sizeBytes > 0 ? ', ' + (v.sizeBytes / 1048576).toFixed(1) + ' MB' : '';
    if (v.versionName) { $('dl-version').textContent = v.versionName + ' (code ' + v.versionCode + ')' + mb; $('dl-version-row').hidden = false; }
    if (v.sha256) { $('dl-sha').textContent = v.sha256; $('dl-sha-row').hidden = false; }
    $('dl-link').href = url;
    $('dl-link').hidden = false;
    st.textContent = '';
  }).catch(function () { st.textContent = 'Could not check the latest version. Please try again later.'; });
})();
