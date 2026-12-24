/* /support form: no server endpoint yet, so it opens the visitor's email app with the message filled in.
   Set data-to on the form to the support address once it exists. */
(function () {
  'use strict';
  var f = document.getElementById('support-form'), st = document.getElementById('sf-status');
  if (!f) return;
  f.addEventListener('submit', function (e) {
    e.preventDefault();
    var email = f.email.value.trim(), msg = f.message.value.trim();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) { st.textContent = 'Please enter a valid email address.'; f.email.focus(); return; }
    if (msg.length < 10) { st.textContent = 'Please tell us a little more (at least 10 characters).'; f.message.focus(); return; }
    var to = f.getAttribute('data-to') || '';
    if (!to) { st.textContent = 'Support email is not set up yet. Please try again later.'; return; }
    location.href = 'mailto:' + encodeURIComponent(to) + '?subject=' + encodeURIComponent('OpenCall support') + '&body=' + encodeURIComponent(msg + '\n\nReply to: ' + email);
    st.textContent = 'Thanks. Your email app should open with your message. Press send there to finish.';
  });
})();
