# Cookies and storage (L14 Step 0)

Checked in `pwa/` and `server/server.js` (no `document.cookie`, no `Set-Cookie`).

**First party (opencall.space):** no cookies. `localStorage` keys: `claimed`, `install-hint-dismissed`, `push-hint-dismissed`,
`ocp_autorenew`, `ocp_backed_up`, `ocp_contacts`, `ocp_enroll_dismissed`, `ocp_handle`, `ocp_numeric_id`, `ocp_pending_order`,
`ocp_sms_threads`, `ocp_threads`, `ocp_vault_enrolled`, `ocp_vault_username`, `server_url`, `user_name`, `user_number`.
`sessionStorage`: `ocp_flash` (one-shot message after sign-in). All are strictly necessary for the app to work; none is for tracking.
The identity key is stored by the app on the device (never sent to the server).

**PayPal:** `https://www.paypal.com/sdk/js` is loaded only after the user opens checkout (`ocp-billing.js loadPaypalSdk`).
It may set PayPal cookies. A one-line notice is shown in the checkout panel.

**Google:** `https://accounts.google.com/gsi/client` is loaded only when the user taps a Google sign-in/restore button
(`ocp-vault.js loadGsi`). It may set Google cookies. A one-line notice is shown with the sign-in status.

**Before consent:** no non-essential cookie is set on page load, so no cookie banner is shown.
**Analytics:** none by default (see `pwa/ocp-analytics.js`, flag `OCP_ANALYTICS=false`).
